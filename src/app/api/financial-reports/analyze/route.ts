import { randomBytes, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { AnnualReportError, extractAnnualReportPdf, listAnnualReports, MAX_ANNUAL_REPORT_BYTES } from "@/lib/annual-reports";
import { validateUploadedAnnualReport } from "@/lib/annual-report-upload";
import { loadCachedAnnualReport } from "@/lib/annual-report-cache";
import { getCurrentUser } from "@/lib/auth";
import { getAvailableModels } from "@/lib/config";
import { submitGeneration } from "@/lib/generations";
import { jsonError } from "@/lib/http";
import { prismaAnnualReportCache } from "@/lib/prisma-annual-report-cache";
import { prisma } from "@/lib/prisma";
import { fetchStockSnapshot } from "@/lib/stocks";
import type { FinancialSectorType } from "@/lib/financial-report-analysis";
import type { FinancialReportContext } from "@/lib/financial-report-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const stockSchema = z.object({
  market: z.literal("A"),
  code: z.string().regex(/^\d{6}$/),
  name: z.string().trim().min(1).max(80),
  tencentSymbol: z.string().regex(/^(sh|sz|bj)\d{6}$/),
  exchange: z.string().trim().max(20).optional(),
});

const reportSchema = z.array(z.object({
  year: z.number().int().min(1900).max(2100),
  announcementId: z.string().trim().min(1).max(20).optional(),
  announcementDate: z.string().trim().max(20).optional().default(""),
  title: z.string().trim().min(1).max(200),
  sourceUrl: z.string().trim().max(1000).optional(),
  source: z.enum(["official", "upload"]).default("official"),
  uploadIndex: z.number().int().min(0).max(2).optional(),
})).min(1).max(3);

const sectorSchema = z.enum(["general", "bank", "insurance", "securities", "other-financial"]);

class ReportInputError extends Error {
  constructor(message: string) { super(message); this.name = "ReportInputError"; }
}

function jsonField<T>(form: FormData, field: string, schema: z.ZodType<T>) {
  const raw = form.get(field);
  if (typeof raw !== "string") return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function isUpload(value: FormDataEntryValue | undefined): value is File {
  return value !== undefined && typeof value !== "string";
}

function reportError(error: unknown) {
  if (error instanceof AnnualReportError) return error.message;
  return error instanceof Error ? error.message : "年报无法读取，请上传文字版 PDF。";
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError("请上传年报 PDF，并填写分析参数。", 422);
  }

  const stock = jsonField(form, "stock", stockSchema);
  const reports = jsonField(form, "reports", reportSchema);
  const sector = sectorSchema.safeParse(form.get("sectorType"));
  const model = typeof form.get("model") === "string" ? String(form.get("model")).trim() : "";
  if (!stock || !reports || !sector.success || !model) return jsonError("股票、年报、行业口径或模型参数无效。", 422);
  if (new Set(reports.map((item) => item.year)).size !== reports.length) return jsonError("同一年度只能分析一份年报。", 422);

  const models = await getAvailableModels();
  if (!models.includes(model)) return jsonError("所选模型当前不可用。", 422);

  const uploadEntries = form.getAll("files[]");
  if (uploadEntries.length > 3 || uploadEntries.some((file) => !isUpload(file))) return jsonError("最多上传三份 PDF 年报。", 422);
  const uploads = uploadEntries.filter(isUpload);
  const uploadReports = reports.filter((item) => item.source === "upload");
  if (uploadReports.length !== uploads.length) return jsonError("上传 PDF 数量与选择的年报年度不一致。", 422);
  const orderedUploads = [...uploadReports].sort((left, right) => (left.uploadIndex ?? -1) - (right.uploadIndex ?? -1));
  if (orderedUploads.some((item, index) => item.uploadIndex !== index)) return jsonError("上传 PDF 与年报年度对应关系无效，请重新选择文件。", 422);
  if (uploadReports.some((item) => item.announcementId !== undefined) || reports.some((item) => item.source === "official" && !item.announcementId)) {
    return jsonError("年报来源与公告编号无效。", 422);
  }
  if (reports.some((item) => item.source === "official" && !item.sourceUrl?.startsWith("https://static.cninfo.com.cn/"))) {
    return jsonError("所选官方年报来源无效。", 422);
  }
  if (uploads.some((file) => file.size <= 0 || file.size > MAX_ANNUAL_REPORT_BYTES || (!file.type.includes("pdf") && !file.name.toLowerCase().endsWith(".pdf")))) {
    return jsonError("每份年报必须是 PDF，文件大小需大于 0 且不超过 20 MB。", 422);
  }

  const uploadBuffers: Uint8Array[] = [];
  let totalUploadBytes = 0;
  try {
    for (const file of uploads) {
      totalUploadBytes += file.size;
      if (totalUploadBytes > 60 * 1024 * 1024) return jsonError("上传年报总大小超过 60 MB。", 413);
      uploadBuffers.push(new Uint8Array(await file.arrayBuffer()));
    }
  } catch {
    return jsonError("上传文件读取失败，请重新选择年报 PDF。", 422);
  }

  const temporaryTokens: string[] = [];
  let createdConversationId: string | undefined;
  try {
    const officialReports = reports.filter((item) => item.source === "official");
    const listed = officialReports.length ? await listAnnualReports(stock.code) : [];
    const selectedOfficial = officialReports.map((selected) => {
      const verified = listed.find((item) => item.announcementId === selected.announcementId && item.year === selected.year);
      if (!verified) throw new ReportInputError(`${selected.year} 年所选年报不是该公司的可验证官方年报。`);
      return verified;
    });

    const snapshot = await fetchStockSnapshot({ ...stock, market: "A" });
    const reportDocuments: FinancialReportContext["reports"] = [];
    for (const selected of reports) {
      if (selected.source === "official") {
        const official = selectedOfficial.find((item) => item.announcementId === selected.announcementId);
        if (!official) throw new ReportInputError(`${selected.year} 年官方年报不存在。`);
        const document = await loadCachedAnnualReport(official, prismaAnnualReportCache);
        if (document.pages.length === 0) throw new Error(`${selected.year} 年官方年报没有可读取文字。请上传文字版 PDF。`);
        reportDocuments.push({
          year: document.year,
          title: official.fileName,
          announcementDate: document.announcementDate,
          sourceUrl: document.sourceUrl,
          source: "official",
          announcementId: official.announcementId,
        });
        continue;
      }

      const uploadIndex = selected.uploadIndex;
      const file = uploadIndex === undefined ? undefined : uploads[uploadIndex];
      const bytes = uploadIndex === undefined ? undefined : uploadBuffers[uploadIndex];
      if (!file || !bytes) throw new ReportInputError("上传文件与年度选择不一致。");
      const extracted = await extractAnnualReportPdf(bytes);
      if (extracted.textCoverage < 0.95) {
        throw new ReportInputError(`上传的 ${selected.year} 年报文字覆盖率仅 ${Math.round(extracted.textCoverage * 100)}%，低于 95%，请使用完整的文字版 PDF。`);
      }
      try {
        validateUploadedAnnualReport(extracted.pages, { stockCode: stock.code, companyName: stock.name, year: selected.year });
      } catch (error) {
        throw new ReportInputError(reportError(error));
      }
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + 30 * 60_000);
      await prisma.temporaryReportDocument.create({ data: {
        token,
        ownerId: user.id,
        pages: extracted.pages as unknown as Prisma.InputJsonValue,
        pageCount: extracted.pageCount,
        textPageCount: extracted.textPageCount,
        textCoverage: extracted.textCoverage,
        expiresAt,
      } });
      temporaryTokens.push(token);
      reportDocuments.push({
        year: selected.year,
        title: `${selected.year} 年年度报告（用户上传）`,
        announcementDate: selected.announcementDate,
        sourceUrl: "用户上传 PDF（原文不保留）",
        source: "upload",
        temporaryToken: token,
      });
    }

    const context: FinancialReportContext = {
      version: 1,
      userId: user.id,
      stockCode: stock.code,
      stockName: snapshot.stock.name,
      stockSnapshot: snapshot,
      sectorType: sector.data as FinancialSectorType,
      reports: reportDocuments,
      createdAt: new Date().toISOString(),
    };
    const conversation = await prisma.conversation.create({
      data: {
        userId: user.id,
        model,
        title: `财报排雷 · ${snapshot.stock.name}（${stock.code}）`,
        kind: "financial-report",
        analysis: context as unknown as Prisma.InputJsonValue,
      },
      select: { id: true, title: true, model: true, createdAt: true, updatedAt: true },
    });
    createdConversationId = conversation.id;
    if (temporaryTokens.length) {
      await prisma.temporaryReportDocument.updateMany({
        where: { token: { in: temporaryTokens }, ownerId: user.id },
        data: { conversationId: conversation.id },
      });
    }
    const result = await submitGeneration({
      userId: user.id,
      conversationId: conversation.id,
      content: `请按 ${sector.data} 口径阅读 ${reportDocuments.map((item) => item.year).join("、")} 年 ${snapshot.stock.name} 年报并进行证据化排雷。`,
      model,
      idempotencyKey: randomUUID(),
    });
    if (result.code !== 200 && result.code !== 202) {
      await prisma.conversation.delete({ where: { id: conversation.id } }).catch(() => {});
      await prisma.temporaryReportDocument.deleteMany({ where: { token: { in: temporaryTokens }, ownerId: user.id } }).catch(() => {});
      return NextResponse.json(result.payload, { status: result.code });
    }
    return NextResponse.json({ ...result.payload, conversation, snapshot }, { status: result.code });
  } catch (error) {
    if (createdConversationId) await prisma.conversation.delete({ where: { id: createdConversationId } }).catch(() => {});
    if (temporaryTokens.length) await prisma.temporaryReportDocument.deleteMany({ where: { token: { in: temporaryTokens }, ownerId: user.id } }).catch(() => {});
    const status = error instanceof ReportInputError
      ? 422
      : error instanceof AnnualReportError && !["SOURCE_UNAVAILABLE", "DOWNLOAD_FAILED"].includes(error.code) ? 422
        : 503;
    return jsonError(reportError(error), status);
  }
}
