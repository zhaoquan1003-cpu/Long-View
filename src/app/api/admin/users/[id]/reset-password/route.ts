import argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getCurrentUser();
  if (!admin || !isAdmin(admin.role)) return jsonError("需要管理员权限。", 403);
  const { id } = await params;
  const temporaryPassword = `Lv-${randomBytes(12).toString("base64url")}`;
  const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, email: true, role: true } });
    if (!user) return null;
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    await tx.session.deleteMany({ where: { userId: user.id } });
    await tx.adminAudit.create({ data: { actorId: admin.id, action: "RESET_USER_PASSWORD", targetId: user.id } });
    return user;
  });
  if (!result) return jsonError("用户不存在。", 404);
  return NextResponse.json({
    id: result.id,
    email: result.email,
    temporaryPassword,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
