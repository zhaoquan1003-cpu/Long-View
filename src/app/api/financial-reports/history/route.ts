import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const conversations = await prisma.conversation.findMany({
    where: { userId: user.id, kind: "financial-report" },
    orderBy: { updatedAt: "desc" },
    take: 12,
    select: { id: true, title: true, createdAt: true, updatedAt: true },
  });
  return NextResponse.json({ conversations }, { headers: { "Cache-Control": "private, no-store" } });
}
