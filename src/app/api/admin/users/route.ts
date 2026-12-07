import { NextResponse } from "next/server";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { getDailyLimit } from "@/lib/config";
import { jsonError } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { shanghaiDateKey } from "@/lib/time";

export async function GET(request: Request) {
  const admin = await getCurrentUser();
  if (!admin || !isAdmin(admin.role)) return jsonError("需要管理员权限。", 403);
  const query = new URL(request.url).searchParams.get("q")?.trim().slice(0, 120) ?? "";
  const dateKey = shanghaiDateKey();
  const [defaultLimit, users] = await Promise.all([
    getDailyLimit(),
    prisma.user.findMany({
      where: query ? { email: { contains: query, mode: "insensitive" } } : {},
      orderBy: { createdAt: "desc" },
      take: 500,
      select: {
        id: true,
        email: true,
        role: true,
        createdAt: true,
        dailyMessageLimit: true,
        usage: { where: { dateKey }, select: { count: true } },
        generations: { where: { status: { in: ["QUEUED", "RUNNING"] } }, take: 1, select: { status: true } },
      },
    }),
  ]);
  return NextResponse.json({
    users: users.map(({ usage, generations, ...user }) => ({
      ...user,
      used: usage[0]?.count ?? 0,
      effectiveDailyLimit: user.dailyMessageLimit ?? defaultLimit,
      activeStatus: generations[0]?.status ?? null,
    })),
    defaultDailyLimit: defaultLimit,
    dateKey,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
