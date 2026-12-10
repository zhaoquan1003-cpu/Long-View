import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { titleSchema } from "@/lib/validation";
import { chronologicalPage, historyMessage, historyPageSize } from "../history";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const { id } = await params;
  const before = new URL(request.url).searchParams.get("before");
  const conversation = await prisma.conversation.findFirst({ where: { id, userId: user.id }, select: { id: true } });
  if (!conversation) return jsonError("对话不存在。", 404);
  const anchor = before && await prisma.message.findFirst({ where: { id: before, conversationId: id }, select: { sequence: true } });
  if (before && !anchor) return jsonError("找不到这条消息，请刷新历史。", 404);
  const rows = await prisma.message.findMany({
    where: { conversationId: id, ...(anchor && { sequence: { lt: anchor.sequence } }) },
    orderBy: { sequence: "desc" }, take: historyPageSize + 1, select: historyMessage,
  });
  return NextResponse.json(chronologicalPage(rows), { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const { id } = await params;
  const parsed = titleSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("标题长度需为 1–80 个字符。", 422);
  const result = await prisma.conversation.updateMany({ where: { id, userId: user.id }, data: { title: parsed.data.title } });
  if (!result.count) return jsonError("对话不存在。", 404);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const { id } = await params;
  const result = await prisma.$transaction(async (tx) => {
    const owned = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Conversation" WHERE "id" = ${id} AND "userId" = ${user.id} FOR UPDATE`;
    if (!owned.length) return "missing";
    const active = await tx.generation.findFirst({ where: { conversationId: id, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true } });
    if (active) return "active";
    await tx.temporaryReportDocument.deleteMany({ where: { conversationId: id, ownerId: user.id } });
    await tx.conversation.delete({ where: { id } });
    return "deleted";
  });
  if (result === "missing") return jsonError("对话不存在。", 404);
  if (result === "active") return jsonError("请先停止当前任务，等回复结束后再删除对话。", 409);
  return NextResponse.json({ ok: true });
}
