import { NextResponse } from "next/server";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) return jsonError("需要管理员权限。", 403);
  const generations = await prisma.generation.findMany({
    where: { status: { in: ["QUEUED", "RUNNING"] } },
    orderBy: { queueSequence: "asc" },
    select: { id: true, status: true, model: true, queuedAt: true, startedAt: true, cancelRequestedAt: true, user: { select: { email: true } } },
  });
  return NextResponse.json({ generations });
}
