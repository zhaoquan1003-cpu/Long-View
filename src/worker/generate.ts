import { DelayedError, type Job } from "bullmq";
import { buildStockCompactRequest, renderStockReport, type StockAnalysisContext } from "@/lib/analysis";
import {
  createAnnualSummaryPrompt,
  createFinancialReportAnalysisPlan,
  replaceReportPassPlaceholders,
  type FinancialReportAnalysisPlan,
} from "@/lib/financial-report-analysis";
import type { FinancialReportContext } from "@/lib/financial-report-types";
import { getDailyLimit } from "@/lib/config";
import { lockGeneration } from "@/lib/generations";
import { BUFFETT_SYSTEM_PROMPT } from "@/lib/prompt";
import { prisma } from "@/lib/prisma";
import { clearTemporaryFinancialReports } from "@/lib/temporary-report-documents";
import { GLOBAL_CONCURRENCY, type GenerationJob } from "@/lib/queue";
import { queueTtlMilliseconds, shanghaiDateKey } from "@/lib/time";
import { CompletionError, readCompletion } from "./completion";
import { buildCompletionRequest, type ConversationTurn } from "./provider";

const timeoutSeconds = Number(process.env.MODEL_TIMEOUT_SECONDS ?? 300);
const requestTimeout = Number.isFinite(timeoutSeconds) && timeoutSeconds > 0 ? timeoutSeconds * 1000 : 300_000;
const financialReportTimeoutSeconds = Number(process.env.FINANCIAL_REPORT_TIMEOUT_SECONDS ?? 1200);
const financialReportRequestTimeout = Number.isFinite(financialReportTimeoutSeconds) && financialReportTimeoutSeconds > 0
  ? financialReportTimeoutSeconds * 1000
  : 1_200_000;
const continuationPrompt = "你上一条回答因连接中断没有写完。请紧接着已有内容的最后一个字继续，补完剩余部分。只输出续写内容，不要重复已经写过的文字，也不要重新开头。";
const maximumContinuations = 2;
const interrupted = "生成任务中断，请重新发送。";
const timedOut = "模型回复超时，请稍后重试。";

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
    return { kind: "start", input, model: job.model, assistantId: job.assistantId, conversationId: job.conversationId, conversationKind: job.conversation.kind, analysis: job.conversation.analysis } as const;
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

async function executeFinancialReport(
  context: FinancialReportContext,
  conversationId: string,
  model: string,
  signal: AbortSignal,
  save: (text: string) => Promise<void>,
) {
  const temporaryTokens = context.reports.flatMap((report) => report.temporaryToken ? [report.temporaryToken] : []);
  try {
    if (temporaryTokens.length) {
      const ownedDocuments = await prisma.temporaryReportDocument.findMany({
        where: { token: { in: temporaryTokens }, ownerId: context.userId, conversationId, expiresAt: { gt: new Date() } },
        select: { token: true },
      });
      if (ownedDocuments.length !== temporaryTokens.length) throw new Error("上传年报的临时材料已过期或不属于当前分析记录，请重新提交 PDF。");
    }
    const reports = await Promise.all(context.reports.map(async (report) => {
      if (report.temporaryToken) {
        const temporary = await prisma.temporaryReportDocument.findFirst({
          where: { token: report.temporaryToken, ownerId: context.userId, conversationId, expiresAt: { gt: new Date() } },
          select: { pages: true, pageCount: true, textPageCount: true, textCoverage: true },
        });
        if (!temporary) throw new Error(`${report.year} 年上传年报的临时文本已过期，请重新上传。`);
        const pages = Array.isArray(temporary.pages) ? temporary.pages.flatMap((value) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return [];
          const page = value as Record<string, unknown>;
          return Number.isInteger(page.pageNumber) && typeof page.text === "string"
            ? [{ page: Number(page.pageNumber), text: page.text }]
            : [];
        }) : [];
        return { year: report.year, title: report.title, announcementDate: report.announcementDate, sourceUrl: report.sourceUrl, pages, pageCount: temporary.pageCount, textPageCount: temporary.textPageCount, textCoverage: temporary.textCoverage };
      }
      if (!report.announcementId) throw new Error(`${report.year} 年年报缺少公告编号。`);
      const cached = await prisma.annualReportDocument.findUnique({ where: { id: report.announcementId }, select: { pages: true, status: true, pageCount: true, textPageCount: true, textCoverage: true } });
      if (!cached || cached.status !== "READY" || !Array.isArray(cached.pages)) throw new Error(`${report.year} 年官方年报缓存不可用，请重新提交分析或上传 PDF。`);
      const pages = cached.pages.flatMap((value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return [];
        const page = value as Record<string, unknown>;
        return Number.isInteger(page.pageNumber) && typeof page.text === "string"
          ? [{ page: Number(page.pageNumber), text: page.text }]
          : [];
      });
      return { year: report.year, title: report.title, announcementDate: report.announcementDate, sourceUrl: report.sourceUrl, pages, pageCount: cached.pageCount, textPageCount: cached.textPageCount, textCoverage: cached.textCoverage };
    }));

    const plan = createFinancialReportAnalysisPlan(reports, context.sectorType);
    const yearCoverage = new Map(reports.map((report) => [report.year, {
      pageCount: report.pageCount ?? report.pages.length,
      textPageCount: report.textPageCount ?? report.pages.filter((page) => page.text.trim()).length,
      textCoverage: report.textCoverage ?? 1,
    }]));
    const stockLines = [
      `公司：${context.stockSnapshot.stock.name}（${context.stockCode}）`,
      `行情时间：${context.stockSnapshot.quote.quoteTime || context.stockSnapshot.fetchedAt}`,
      `现价：${context.stockSnapshot.quote.price} ${context.stockSnapshot.quote.currency}`,
      `PE：${context.stockSnapshot.quote.pe ?? "未获取"}`, `PB：${context.stockSnapshot.quote.pb ?? "未获取"}`,
      `总市值：${context.stockSnapshot.quote.marketCap ?? "未获取"} ${context.stockSnapshot.quote.marketCapUnit}`,
      `行情与财务数据来源：${context.stockSnapshot.sources.join("、")}`,
    ];
    const fundamentals = context.stockSnapshot.fundamentals;
    if (fundamentals) {
      stockLines.push(`结构化财务数据来源：${fundamentals.source}，币种 ${fundamentals.currency}`);
      if (fundamentals.latest) {
        const row = fundamentals.latest;
        stockLines.push(`最新期间 ${row.period}：营收 ${row.revenue ?? "未获取"}，归母净利 ${row.netProfit ?? "未获取"}，ROE ${row.roe ?? "未获取"}%，毛利率 ${row.grossMargin ?? "未获取"}%，资产负债率 ${row.debtRatio ?? "未获取"}%，每股经营现金流 ${row.ocfPerShare ?? "未获取"}`);
      }
      for (const row of fundamentals.annual) stockLines.push(`${row.period}（${row.date ?? "报告日期未获取"}）：营收 ${row.revenue ?? "未获取"}，归母净利 ${row.netProfit ?? "未获取"}，ROE ${row.roe ?? "未获取"}%，毛利率 ${row.grossMargin ?? "未获取"}%，资产负债率 ${row.debtRatio ?? "未获取"}%`);
    } else {
      stockLines.push("结构化财务数据：未获取，数字以本次上传或缓存的原始年报为准。");
    }

    const annualAnalyses: string[] = [];
    let currentYear = 0;
    let currentYearAnalyses: string[] = [];
    const summarizeYear = async () => {
      if (!currentYear || !currentYearAnalyses.length) return;
      const request = buildCompletionRequest({
        apiMode: process.env.OPENAI_API_MODE,
        baseUrl: process.env.OPENAI_BASE_URL,
        model,
        instructions: createAnnualSummaryPrompt(),
        input: [{ role: "user", content: currentYearAnalyses.join("\n\n") }],
      });
      const response = await fetch(request.url, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify(request.body),
      });
      let summary = "";
      for await (const text of readCompletion(response, request.mode)) {
        summary += text;
        if (summary.length > 16_000) throw new Error(`${currentYear} 年报的整理结果超过长度限制。`);
      }
      annualAnalyses.push(`\n### ${currentYear} 年度综合摘录\n${summary}`);
      currentYearAnalyses = [];
    };
    for (const pass of plan.annualPasses) {
      if (signal.aborted) throw new Error("财报分析任务已停止。");
      if (currentYear && currentYear !== pass.year) await summarizeYear();
      currentYear = pass.year;
      if (pass.index === 1) {
        const coverage = yearCoverage.get(pass.year);
        if (coverage && coverage.textCoverage < 0.95) {
          throw new Error(`${pass.year} 年报文字覆盖率仅 ${Math.round(coverage.textCoverage * 100)}%，低于 95%，请上传更完整的文字版 PDF。`);
        }
      }
      const request = buildCompletionRequest({
        apiMode: process.env.OPENAI_API_MODE,
        baseUrl: process.env.OPENAI_BASE_URL,
        model,
        instructions: pass.prompt,
        input: [{ role: "user", content: pass.userContent }],
      });
      const response = await fetch(request.url, {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify(request.body),
      });
      let answer = "";
      for await (const text of readCompletion(response, request.mode)) {
        answer += text;
        if (answer.length > 48_000) throw new Error("单段年报阅读结果超过长度限制。");
      }
      currentYearAnalyses.push(`\n### ${pass.year} 年度正文分块 ${pass.index}/${pass.count}\n涉及 PDF 页码：${pass.pageNumbers.join(", ") || "未获取"}\n${answer}`);
    }
    await summarizeYear();

    const finalContent = replaceReportPassPlaceholders(plan.finalPass, {
      stockContext: stockLines.join("\n"),
      annualAnalyses: annualAnalyses.join("\n\n"),
    });
    const finalRequest = buildCompletionRequest({
      apiMode: process.env.OPENAI_API_MODE,
      baseUrl: process.env.OPENAI_BASE_URL,
      model,
      instructions: plan.finalPass.prompt,
      input: [{ role: "user", content: finalContent }],
    });
    const finalResponse = await fetch(finalRequest.url, {
      method: "POST", redirect: "error", signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify(finalRequest.body),
    });
    let finalAnswer = "";
    for await (const text of readCompletion(finalResponse, finalRequest.mode)) {
      finalAnswer += text;
      if (finalAnswer.length > 256_000) throw new Error("最终财报分析超过长度限制。");
      await save(finalAnswer);
    }
    return finalAnswer;
  } finally {
    if (temporaryTokens.length) await clearTemporaryFinancialReports(conversationId, context.userId).catch(() => {});
  }
}

export async function retireStaleRequests() {
  const finishedAt = new Date();
  const ordinaryTimeout = new Date(finishedAt.getTime() - requestTimeout - 15_000);
  const financialTimeout = new Date(finishedAt.getTime() - financialReportRequestTimeout - 15_000);
  await prisma.$transaction([
    prisma.generation.updateMany({ where: { status: "RUNNING", conversation: { kind: { not: "financial-report" } }, startedAt: { lt: ordinaryTimeout }, cancelRequestedAt: { not: null } }, data: { status: "CANCELLED", finishedAt } }),
    prisma.generation.updateMany({ where: { status: "RUNNING", conversation: { kind: { not: "financial-report" } }, startedAt: { lt: ordinaryTimeout }, cancelRequestedAt: null }, data: { status: "FAILED", error: timedOut, finishedAt } }),
    prisma.generation.updateMany({ where: { status: "RUNNING", conversation: { kind: "financial-report" }, startedAt: { lt: financialTimeout }, cancelRequestedAt: { not: null } }, data: { status: "CANCELLED", finishedAt } }),
    prisma.generation.updateMany({ where: { status: "RUNNING", conversation: { kind: "financial-report" }, startedAt: { lt: financialTimeout }, cancelRequestedAt: null }, data: { status: "FAILED", error: timedOut, finishedAt } }),
  ]);
}

export async function generate(job: Job<GenerationJob>, token: string | undefined, shutdown: AbortSignal) {
  const id = job.data.generationId;
  const admission = await admit(id);
  if (admission.kind === "wait") {
    await job.moveToDelayed(Date.now() + 150, token);
    throw new DelayedError();
  }
  if (admission.kind !== "start") {
    const skipped = await prisma.generation.findUnique({
      where: { id },
      select: { status: true, userId: true, conversation: { select: { id: true, kind: true } } },
    });
    if (skipped?.conversation.kind === "financial-report" && skipped.status !== "QUEUED" && skipped.status !== "RUNNING") {
      await clearTemporaryFinancialReports(skipped.conversation.id, skipped.userId).catch(() => {});
    }
    return;
  }
  const controller = new AbortController();
  const { model, assistantId, input, conversationId, conversationKind, analysis } = admission;
  const timeout = AbortSignal.timeout(conversationKind === "financial-report" ? financialReportRequestTimeout : requestTimeout);
  const signal = AbortSignal.any([controller.signal, timeout, shutdown]);
  const finisher = setTimeout(() => {
    void prisma.conversation.findFirst({
      where: { id: conversationId, kind: "financial-report" },
      select: { analysis: true },
    }).then(async (conversation) => {
      if (!conversation?.analysis || typeof conversation.analysis !== "object" || Array.isArray(conversation.analysis)) return;
      const context = conversation.analysis as unknown as FinancialReportContext;
      if (context.userId && context.reports?.some((report) => !!report.temporaryToken)) {
        await clearTemporaryFinancialReports(conversationId, context.userId);
      }
    }).catch(() => {});
  }, financialReportRequestTimeout + 5_000);
  finisher.unref();
  let answer = "";
  let error: string | null = null;
  let stockReportContext: StockAnalysisContext | null = null;
  let financialReportContext: FinancialReportContext | null = null;
  let stockFirstMessage = false;
  let financialReportFirstMessage = false;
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
    if (conversationKind === "financial-report" && analysis && typeof analysis === "object" && !Array.isArray(analysis)) {
      const raw = analysis as unknown as FinancialReportContext;
      if (raw.reports?.some((report) => !!report.temporaryToken)) financialReportContext = raw;
    }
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
    if (conversationKind === "financial-report" && analysis) {
      financialReportContext = analysis as unknown as FinancialReportContext;
      financialReportFirstMessage = !input.some((turn) => turn.role === "assistant");
      if (financialReportFirstMessage) {
        answer = await executeFinancialReport(financialReportContext, conversationId, model, signal, async (text) => {
          answer = text;
          await prisma.message.updateMany({ where: { id: assistantId, assistantGeneration: { status: "RUNNING" } }, data: { content: text } });
        });
      }
    }
    let turns = modelInput;
    for (let attempt = 0; !financialReportFirstMessage && attempt <= maximumContinuations; attempt++) {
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
    if (financialReportContext?.reports.some((report) => !!report.temporaryToken)) {
      await clearTemporaryFinancialReports(conversationId, financialReportContext.userId).catch(() => {});
    }
    error = timeout.aborted ? timedOut
      : caught instanceof CompletionError ? caught.message
        : financialReportFirstMessage && caught instanceof Error ? caught.message
          : "模型连接中断，请稍后重试。";
  } finally {
    clearTimeout(finisher);
    clearInterval(stopPoll);
    controller.abort();
  }
  if (stockFirstMessage && stockReportContext) {
    answer = renderStockReport(stockReportContext, answer);
  }
  await finalize(id, assistantId, answer, error);
}
