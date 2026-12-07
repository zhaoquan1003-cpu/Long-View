import argon2 from "argon2";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { createSession, sessionCookie } from "@/lib/auth";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { credentialsSchema } from "@/lib/validation";

export async function POST(request: Request) {
  const parsed = credentialsSchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("邮箱格式无效，密码长度需为 10–128 位。", 422);
  const { email, password } = parsed.data;
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  try {
    const isAdmin = !!process.env.ADMIN_EMAIL && email === process.env.ADMIN_EMAIL.trim().toLowerCase();
    const user = await prisma.user.create({
      data: { email, passwordHash, role: isAdmin ? "ADMIN" : "USER" },
    });
    const session = await createSession(user.id);
    const response = NextResponse.json({ user: { id: user.id, email: user.email, role: user.role } }, { status: 201 });
    response.cookies.set(sessionCookie(session.token, session.expiresAt));
    return response;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return jsonError("该邮箱已注册。", 409);
    return jsonError("暂时无法创建账号，请稍后重试。", 503);
  }
}
