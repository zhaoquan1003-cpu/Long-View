import { DelayedError, type Job } from "bullmq";
import { buildStockCompactRequest, renderStockReport, type StockAnalysisContext } from "@/lib/analysis";
import { getDailyLimit } from "@/lib/config";
import { lockGeneration } from "@/lib/generations";
import { BUFFETT_SYSTEM_PROMPT } from "@/lib/prompt";
import { prisma } from "@/lib/prisma";
import { GLOBAL_CONCURRENCY, type GenerationJob } from "@/lib/queue";
import { queueTtlMilliseconds, shanghaiDateKey } from "@/lib/time";
import { CompletionError, readCompletion } from "./completion";
import { buildCompletionRequest, type ConversationTurn } from "./provider";

const timeoutSeconds = Number(process.env.MODEL_TIMEOUT_SECONDS ?? 300);
const requestTimeout = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds * 1000 : 300_000;
const continuationPrompt = "你上一条回答因连接中断没有写完。请紧接着已有内容的最后一个字继续，补完剩余部分。只输出续写内容，不要重复已经写过的文字，也不要重新开头。";
const maximumContinuations = 2;
const interrupted = "生成任务中断，请重新发送。";

async function admit(id: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(42012, 3)`;
    const row = await lockGeneration(tx, id);
    if (!row || row.status !== "QUEUED") return { kind: "skip" } as const;
    const job = await tx.generation.findUniqueOrThrow({ where: { id }, select: {
      model: true, userId: true, conversationId: true, assistantId: true, queueSequence: true, queuedAt: true, userMessage: { select: { sequence: true } },
      conversation: { select: { kind: true, analysis: true } },
    } });
    const now = new Date();
    if (now.getTime() - job.queuedAt.getTime() >= queueTtlMilliseconds()) {
      await tx.generation.update({ where: { id }, data: { status: "EXPIRED", finishedAt: now, error: "排队已超时，请重新发送。" } });
      return { kind: "skip" } as const;
    }
    const earlier = await tx.generation.findFirst({ where: { status: "QUEUED", queueSequence: { lt: job.queueSequence } }, select: { id: true } });
    if (earlier || await tx.generation.count({ where: { status: "RUNNING" } }) >= GLOBAL_CONCURRENCY) return { kind: "wait" } as const;

    const modelOption = await tx.modelOption.findUnique({ where: { modelId: job.model }, select: { enabled: true } });
    if (!modelOption?.enabled || !process.env.OPENAI_API_KEY) {
      const error = modelOption?.enabled ? "模型服务尚未配置。" : "所选模型已停用，请重新选择。";
      await tx.generation.update({ where: { id }, data: { status: "FAILED", finishedAt: now, error } });
      return { kind: "skip" } as const;
    }
    const key = { userId: job.userId, dateKey: shanghaiDateKey(now) };
    const usage = await tx.dailyUsage.findUnique({ where: { userId_dateKey: key }, select: { count: true } });
    if ((usage?.count ?? 0) >= await getDailyLimit(tx, job.userId)) {
      await tx.generation.update({ where: { id }, data: { status: "QUOTA_EXCEEDED", finishedAt: now, error: "今日消息额度已用完。" } });
      return { kind: "skip" } as const;
    }
    const history = await tx.message.findMany({ where: { conversationId: job.conversationId, sequence: { lte: job.userMessage.sequence }, content: { not: "" } }, orderBy: { sequence: "desc" }, take: 20, select: { role: true, content: true } });
    const input = history.reverse().map((message): ConversationTurn => ({ role: message.role === "USER" ? "user" : "assistant", content: message.content }));
    await tx.dailyUsage.upsert({ where: { userId_dateKey: key }, create: { ...key, count: 1 }, update: { count: { increment: 1 } } });
    await tx.generation.update({ where: { id }, data: { status: "RUNNING", startedAt: now } });
    return { kind: "start", input, model: job.model, assistantId: job.assistantId, conversationKind: job.conversation.kind, analysis: job.conversation.analysis } as const;
  });
}

async function finalize(id: string, assistantId: string, answer: string, error: string | null) {
  await prisma.$transaction(async (tx) => {
    const row = await lockGeneration(tx, id);
    if (row?.status !== "RUNNING") return;
    const status = row.cancelRequestedAt ? "CANCELLED" : error ? "FAILED" : "COMPLETED";
    await tx.message.update({ where: { id: assistantId }, data: { content: answer } });
    await tx.generation.update({ where: { id }, data: { status, finishedAt: new Date(), error: status === "FAILED" ? error : null } });
  });
}

export async function retireStaleRequests() {
  const where = { status: "RUNNING" as const, startedAt: { lt: new Date(Date.now() - requestTimeout - 15_000) } };
  const finishedAt = new Date();
  await prisma.$transaction([
    prisma.generation.updateMany({ where: { ...where, cancelRequestedAt: { not: null } }, data: { status: "CANCELLED", finishedAt } }),
    prisma.generation.updateMany({ where: { ...where, cancelRequestedAt: null }, data: { status: "FAILED", error: interrupted, finishedAt } }),
  ]);
}

export async function generate(job: Job<GenerationJob>, token: string | undefined, shutdown: AbortSignal) {
  const id = job.data.generationId;
  const admission = await admit(id);
  if (admission.kind === "wait") {
    await job.moveToDelayed(Date.now() + 150, token);
    throw new DelayedError();
  }
  if (admission.kind !== "start") return;
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(requestTimeout);
  const signal = AbortSignal.any([controller.signal, timeout, shutdown]);
  const { model, assistantId, input, conversationKind, analysis } = admission;
  let answer = "";
  let error: string | null = null;
  let stockReportContext: StockAnalysisContext | null = null;
  let stockFirstMessage = false;
  let checking = false;
  const stopPoll = setInterval(async () => {
    if (checking || signal.aborted) return;
    checking = true;
    try {
      const state = await prisma.generation.findUnique({ where: { id }, select: { status: true, cancelRequestedAt: true } });
      if (!state || state.status !== "RUNNING" || state.cancelRequestedAt) controller.abort();
    } catch { controller.abort(); }
    finally { checking = false; }
  }, 200);
  try {
    let instructions = BUFFETT_SYSTEM_PROMPT;
    let modelInput = input;
    if (conversationKind === "stock" && analysis) {
      stockReportContext = analysis as unknown as StockAnalysisContext;
      stockFirstMessage = !input.some((turn) => turn.role === "assistant");
      if (stockFirstMessage) {
        const request = buildStockCompactRequest(stockReportContext);
        instructions = request.system;
        modelInput = [{ role: "user", content: request.userContent }];
      }
    }
    let turns = modelInput;
    for (let attempt = 0; attempt <= maximumContinuations; attempt++) {
      const request = buildCompletionRequest({ apiMode: process.env.OPENAI_API_MODE, baseUrl: process.env.OPENAI_BASE_URL, model, instructions, input: turns });
      const response = await fetch(request.url, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify(request.body),
      });
      let lastSaved = 0;
      try {
        for await (const text of readCompletion(response, request.mode)) {
          answer += text;
          if (answer.length > 256_000) throw new CompletionError("回复超过长度限制，已保留生成的文字。");
          if (!stockFirstMessage && Date.now() - lastSaved >= 120) {
            await prisma.message.updateMany({ where: { id: assistantId, assistantGeneration: { status: "RUNNING" } }, data: { content: answer } });
            lastSaved = Date.now();
          }
        }
        break;
      } catch (caught) {
        if (caught instanceof CompletionError && caught.retryable && answer.trim() && attempt < maximumContinuations && !signal.aborted) {
          turns = [...modelInput, { role: "assistant", content: answer }, { role: "user", content: continuationPrompt }];
          continue;
        }
        throw caught;
      }
    }
  } catch (caught) {
    error = timeout.aborted ? "模型回复超时，请稍后重试。" : caught instanceof CompletionError ? caught.message : "模型连接中断，请稍后重试。";
  } finally {
    clearInterval(stopPoll);
    controller.abort();
  }
  if (stockFirstMessage && stockReportContext) {
    answer = renderStockReport(stockReportContext, answer);
  }
  await finalize(id, assistantId, answer, error);
}
