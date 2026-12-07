import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAnalysisFramework, type StockAnalysisContext } from "@/lib/analysis";
import { getCurrentUser } from "@/lib/auth";
import { getAvailableModels } from "@/lib/config";
import { submitGeneration } from "@/lib/generations";
import { jsonError, readJson } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { fetchStockSnapshot, type Market, type StockRef } from "@/lib/stocks";

const bodySchema = z.object({
  stock: z.object({
    market: z.enum(["A", "HK", "US"]),
    code: z.string().trim().min(1).max(20),
    name: z.string().trim().min(1).max(80),
    tencentSymbol: z.string().trim().regex(/^(sh|sz|bj|hk|us)[A-Za-z0-9.]+$/),
    exchange: z.string().trim().max(20).optional(),
  }),
  frameworkId: z.enum(["buffett", "four-masters", "duan", "quality"]),
  model: z.string().trim().min(1).max(100),
  extraNotes: z.string().trim().max(4000).optional(),
});

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return jsonError("股票、框架或模型参数无效。", 422);
  const models = await getAvailableModels();
  if (!models.includes(parsed.data.model)) return jsonError("所选模型当前不可用。", 422);
  const framework = getAnalysisFramework(parsed.data.frameworkId);
  const stock: StockRef = { ...parsed.data.stock, market: parsed.data.stock.market as Market };
  let snapshot;
  try {
    snapshot = await fetchStockSnapshot(stock);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法获取该股票的行情数据。", 502);
  }
  const title = `股票分析 · ${snapshot.stock.name}（${snapshot.stock.code}）`;
  const context: StockAnalysisContext = {
    version: 1,
    frameworkId: framework.id,
    snapshot,
    extraNotes: parsed.data.extraNotes,
    createdAt: new Date().toISOString(),
  };
  const conversation = await prisma.conversation.create({
    data: {
      userId: user.id,
      model: parsed.data.model,
      title,
      kind: "stock",
      analysis: context as unknown as Prisma.InputJsonValue,
    },
    select: { id: true, title: true, model: true, createdAt: true, updatedAt: true },
  });
  try {
    const result = await submitGeneration({
      userId: user.id,
      conversationId: conversation.id,
      content: `请用「${framework.name}」分析 ${snapshot.stock.name}（${snapshot.stock.code}）。`,
      model: parsed.data.model,
      idempotencyKey: randomUUID(),
    });
    if (result.code !== 200 && result.code !== 202) {
      await prisma.conversation.delete({ where: { id: conversation.id } }).catch(() => {});
      return NextResponse.json(result.payload, { status: result.code });
    }
    return NextResponse.json({
      ...result.payload,
      conversation,
      snapshot,
      framework: { id: framework.id, name: framework.name, dimensions: framework.dimensions },
    }, { status: result.code });
  } catch {
    await prisma.conversation.delete({ where: { id: conversation.id } }).catch(() => {});
    return jsonError("暂时无法提交分析任务，请稍后重试。", 503);
  }
}
