import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";

export { queueTtlMilliseconds, shanghaiDateKey } from "@/lib/time";

export async function getAvailableModels(db: Pick<Prisma.TransactionClient, "modelOption"> = prisma) {
  const rows = await db.modelOption.findMany({ where: { enabled: true }, orderBy: { modelId: "asc" }, select: { modelId: true } });
  return rows.map((row) => row.modelId);
}

export async function getDailyLimit(db: Pick<Prisma.TransactionClient, "appSetting" | "user"> = prisma, userId?: string) {
  if (userId) {
    const user = await db.user.findUnique({ where: { id: userId }, select: { dailyMessageLimit: true } });
    if (user?.dailyMessageLimit !== null && user?.dailyMessageLimit !== undefined) return user.dailyMessageLimit;
  }
  const setting = await db.appSetting.findUnique({ where: { key: "dailyMessageLimit" } });
  const limit = Number(setting?.value ?? process.env.DAILY_MESSAGE_LIMIT ?? 20);
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : 20;
}

