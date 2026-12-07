import { prisma } from "../src/lib/prisma";

async function main() {
  const defaults = (process.env.AVAILABLE_MODELS ?? "auto,gpt-6-2,gpt-6")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);

  if ((await prisma.modelOption.count()) === 0) {
    const models = new Set([process.env.DEFAULT_MODEL || "auto", ...defaults]);
    await prisma.modelOption.createMany({ data: [...models].map((modelId) => ({ modelId })), skipDuplicates: true });
  }

  await prisma.appSetting.upsert({
    where: { key: "dailyMessageLimit" },
    update: {},
    create: { key: "dailyMessageLimit", value: process.env.DAILY_MESSAGE_LIMIT ?? "20" },
  });
}

main().finally(() => prisma.$disconnect());
