import { NextResponse } from "next/server";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const quotaSchema = z.object({ dailyMessageLimit: z.number().int().min(0).max(1000).nullable() });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await getCurrentUser();
  if (!admin || !isAdmin(admin.role)) return jsonError("需要管理员权限。", 403);
  const parsed = quotaSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("额度必须是 0–1000 的整数，或留空使用默认额度。", 422);
  const { id } = await params;
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id }, select: { id: true, dailyMessageLimit: true } });
    if (!user) return null;
    const updated = await tx.user.update({
      where: { id: user.id },
      data: { dailyMessageLimit: parsed.data.dailyMessageLimit },
      select: { id: true, email: true, dailyMessageLimit: true },
    });
    await tx.adminAudit.create({
      data: {
        actorId: admin.id,
        action: "UPDATE_USER_QUOTA",
        targetId: user.id,
        detail: { before: user.dailyMessageLimit, after: parsed.data.dailyMessageLimit },
      },
    });
    return updated;
  });
  return result ? NextResponse.json(result) : jsonError("用户不存在。", 404);
}
