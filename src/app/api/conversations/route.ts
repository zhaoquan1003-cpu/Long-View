import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getAvailableModels } from "@/lib/config";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { chronologicalPage, historyMessage, historyPageSize } from "./history";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const [conversations, activeGeneration] = await prisma.$transaction([
    prisma.conversation.findMany({
      where: { userId: user.id },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      select: {
        id: true, title: true, model: true, createdAt: true, updatedAt: true,
        messages: { select: historyMessage, orderBy: { sequence: "desc" }, take: historyPageSize + 1 },
      },
    }),
    prisma.generation.findFirst({
      where: { userId: user.id, status: { in: ["RUNNING", "QUEUED"] } },
      select: { id: true, conversationId: true, assistantId: true, status: true, model: true },
    }),
  ], { isolationLevel: "RepeatableRead" });
  return NextResponse.json({
    conversations: conversations.map(({ messages, ...conversation }) => ({ ...conversation, ...chronologicalPage(messages) })),
    activeGeneration,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const body = await readJson(request);
  const models = await getAvailableModels();
  if (!models.length) return jsonError("当前没有可用模型，请联系管理员。", 503);
  const preferred = process.env.DEFAULT_MODEL ?? "auto";
  const model = body?.model ?? (models.includes(preferred) ? preferred : models[0]);
  if (typeof model !== "string" || !models.includes(model)) return jsonError("所选模型当前不可用。", 422);
  const conversation = await prisma.conversation.create({ data: { userId: user.id, model },
    select: { id: true, title: true, model: true, createdAt: true, updatedAt: true },
  });
  return NextResponse.json({ conversation: { ...conversation, messages: [], hasOlderMessages: false } }, { status: 201 });
}
