import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { submitGeneration } from "@/lib/generations";
import { jsonError, readJson } from "@/lib/http";
import { messageSchema } from "@/lib/validation";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const parsed = messageSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("消息内容、模型或请求标识无效。", 422);
  const { id: conversationId } = await params;
  try {
    const result = await submitGeneration({ ...parsed.data, conversationId, userId: user.id });
    return NextResponse.json(result.payload, { status: result.code });
  } catch {
    return jsonError("暂时无法提交，请用同一条消息重试。", 503);
  }
}
