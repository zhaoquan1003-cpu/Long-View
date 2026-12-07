import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDailyLimit, shanghaiDateKey } from "@/lib/config";
import { jsonError } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const [usage, limit] = await Promise.all([
    prisma.dailyUsage.findUnique({ where: { userId_dateKey: { userId: user.id, dateKey: shanghaiDateKey() } } }),
    getDailyLimit(prisma, user.id),
  ]);
  return NextResponse.json({ used: usage?.count ?? 0, limit, date: shanghaiDateKey() });
}
