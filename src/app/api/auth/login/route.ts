import argon2 from "argon2";
import { NextResponse } from "next/server";
import { createSession, sessionCookie } from "@/lib/auth";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { credentialsSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const parsed = credentialsSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("请检查邮箱和密码格式。", 422);
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  if (!user || !(await argon2.verify(user.passwordHash, parsed.data.password))) return jsonError("邮箱或密码不正确。", 401);
  const session = await createSession(user.id);
  const response = NextResponse.json({ user: { id: user.id, email: user.email, role: user.role } });
  response.cookies.set(sessionCookie(session.token, session.expiresAt));
  return response;
}
