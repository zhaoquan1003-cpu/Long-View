import argon2 from "argon2";
import { randomBytes } from "node:crypto";
import { prisma } from "../src/lib/prisma";

const email = process.argv[2]?.trim().toLowerCase();
if (!email || !email.includes("@")) {
  console.error("用法：npm run reset-password -- 用户邮箱");
  process.exit(1);
}

async function main() {
  const temporaryPassword = `Tmp-${randomBytes(12).toString("base64url")}`;
  const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });
  try {
    const user = await prisma.$transaction(async (tx) => {
      const found = await tx.user.findUnique({ where: { email }, select: { id: true, email: true, role: true } });
      if (!found) return null;
      await tx.user.update({ where: { id: found.id }, data: { passwordHash } });
      await tx.session.deleteMany({ where: { userId: found.id } });
      return found;
    });
    if (!user) {
      console.error("没有找到这个邮箱对应的账号。");
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify({ email: user.email, role: user.role, temporaryPassword }));
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main();
