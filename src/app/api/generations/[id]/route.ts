import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { readGeneration, requestCancellation } from "@/lib/generations";
import { jsonError } from "@/lib/http";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const state = await readGeneration((await params).id, user.id);
  return state ? NextResponse.json(state, { headers: { "Cache-Control": "private, no-store" } }) : jsonError("任务不存在。", 404);
}

export async function DELETE(_request: Request, { params }: RouteContext) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const status = await requestCancellation((await params).id, { userId: user.id, admin: false });
  return status ? NextResponse.json({ status }) : jsonError("任务不存在。", 404);
}
