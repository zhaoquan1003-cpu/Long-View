import { NextResponse } from "next/server";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const settingsSchema = z.object({
  models: z.array(z.string().trim().min(1).max(100)).min(1).max(40),
  dailyMessageLimit: z.number().int().min(0).max(1000),
});

export async function GET() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return jsonError("需要管理员权限。", 403);
  const [models, limit] = await Promise.all([
    prisma.modelOption.findMany({ orderBy: { modelId: "asc" } }),
    prisma.appSetting.findUnique({ where: { key: "dailyMessageLimit" } }),
  ]);
  return NextResponse.json({ models, dailyMessageLimit: Number(limit?.value ?? process.env.DAILY_MESSAGE_LIMIT ?? 20) });
}

export async function PUT(request: Request) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return jsonError("需要管理员权限。", 403);
  const parsed = settingsSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("模型列表或每日额度格式无效。", 422);
  const modelIds = [...new Set(parsed.data.models)];
  if (modelIds.length !== parsed.data.models.length) return jsonError("模型列表不能重复。", 422);
  if (!modelIds.includes(process.env.DEFAULT_MODEL ?? "auto")) return jsonError("可用模型中必须包含默认模型。", 422);
  await prisma.$transaction(async (tx) => {
    await tx.modelOption.updateMany({ data: { enabled: false } });
    for (const modelId of modelIds) {
      await tx.modelOption.upsert({ where: { modelId }, update: { enabled: true }, create: { modelId, enabled: true } });
    }
    await tx.appSetting.upsert({
      where: { key: "dailyMessageLimit" },
      update: { value: String(parsed.data.dailyMessageLimit) },
      create: { key: "dailyMessageLimit", value: String(parsed.data.dailyMessageLimit) },
    });
    await tx.adminAudit.create({
      data: {
        actorId: user.id,
        action: "UPDATE_SETTINGS",
        detail: { models: modelIds, dailyMessageLimit: parsed.data.dailyMessageLimit },
      },
    });
  });
  return NextResponse.json({ ok: true });
}
