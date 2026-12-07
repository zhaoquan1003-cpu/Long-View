import { NextResponse } from "next/server";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { requestCancellation } from "@/lib/generations";
import { jsonError } from "@/lib/http";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return jsonError("需要管理员权限。", 403);
  const status = await requestCancellation((await params).id, { userId: user.id, admin: true });
  return status ? NextResponse.json({ status }) : jsonError("任务不存在。", 404);
}
