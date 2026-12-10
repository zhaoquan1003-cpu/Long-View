import {
  AnnualReportError,
  downloadAnnualReport,
  extractAnnualReportPdf,
  type AnnualReport,
  type AnnualReportPage,
} from "@/lib/annual-reports";

export type CachedAnnualReport = {
  id: string;
  stockCode: string;
  companyName: string;
  year: number;
  announcementDate: string;
  title: string;
  sourceUrl: string;
  pages: AnnualReportPage[];
  pageCount: number;
  textPageCount: number;
  textCoverage: number;
  status: string;
  error: string | null;
  updatedAt: Date;
};

export type AnnualReportCacheStore = {
  find(announcementId: string): Promise<CachedAnnualReport | null>;
  claim(report: AnnualReport, staleBefore: Date): Promise<boolean>;
  complete(report: AnnualReport, pages: AnnualReportPage[], coverage: { pageCount: number; textPageCount: number; textCoverage: number }): Promise<void>;
  fail(announcementId: string, message: string): Promise<void>;
  release(announcementId: string): Promise<void>;
};

export class AnnualReportCacheSourceError extends Error {
  constructor(message: string) { super(message); this.name = "AnnualReportCacheSourceError"; }
}

function reportFromCache(cached: CachedAnnualReport, report: AnnualReport) {
  return {
    year: report.year,
    title: report.title,
    announcementDate: report.announcementDate,
    sourceUrl: report.sourceUrl,
    pageCount: cached.pageCount,
    textPageCount: cached.textPageCount,
    textCoverage: cached.textCoverage,
    pages: cached.pages.map((page) => ({ page: page.pageNumber, text: page.text })),
  };
}

function nowByDefault() {
  return new Date();
}

async function waitForCachedReport(
  report: AnnualReport,
  store: AnnualReportCacheStore,
  attempts: number,
  waitMs: number,
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const cached = await store.find(report.announcementId);
    if (cached?.status === "READY") return reportFromCache(cached, report);
    if (cached?.status === "FAILED") {
      throw new Error(cached.error || "该年度报告此前解析失败，请上传文字版 PDF 替代。");
    }
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new Error("另一项任务正在获取这份年报，等待超时，请稍后重试。");
}

export async function loadCachedAnnualReport(
  report: AnnualReport,
  store: AnnualReportCacheStore,
  options: {
    now?: () => Date;
    download?: (report: AnnualReport) => Promise<Uint8Array>;
    extract?: (bytes: Uint8Array) => Promise<{ pages: AnnualReportPage[]; pageCount?: number; textPageCount?: number; textCoverage?: number }>;
    attempts?: number;
    waitMs?: number;
  } = {},
) {
  const existing = await store.find(report.announcementId);
  if (existing?.status === "READY") return reportFromCache(existing, report);
  if (existing?.status === "FAILED") {
    throw new Error(existing.error || "该年度报告此前解析失败，请上传文字版 PDF 替代。");
  }

  const now = options.now ?? nowByDefault;
  const staleBefore = new Date(now().getTime() - 5 * 60_000);
  const claimed = await store.claim(report, staleBefore);
  if (!claimed) return waitForCachedReport(report, store, options.attempts ?? 120, options.waitMs ?? 500);

  try {
    let bytes: Uint8Array;
    try {
      bytes = await (options.download ?? ((item) => downloadAnnualReport(item)))(report);
    } catch (error) {
      const message = error instanceof Error ? error.message : "年报下载失败。";
      if (error instanceof AnnualReportError && (error.code === "SOURCE_UNAVAILABLE" || error.code === "DOWNLOAD_FAILED")) {
        throw new AnnualReportCacheSourceError(message);
      }
      throw error;
    }
    const extracted = await (options.extract ?? ((value) => extractAnnualReportPdf(value)))(bytes);
    const textCoverage = extracted.textCoverage ?? (extracted.pages.length
      ? extracted.pages.filter((page) => page.text.trim()).length / extracted.pages.length
      : 0);
    if (textCoverage < 0.95) {
      throw new Error(`年报文字页覆盖率仅 ${Math.round(textCoverage * 100)}%，低于 95%，请上传完整的文字版 PDF。`);
    }
    await store.complete(report, extracted.pages, {
      pageCount: extracted.pageCount ?? extracted.pages.length,
      textPageCount: extracted.textPageCount ?? extracted.pages.filter((page) => page.text.trim()).length,
      textCoverage,
    });
    const cached = await store.find(report.announcementId);
    if (!cached || cached.status !== "READY") throw new Error("年报解析结果未能写入共享缓存。");
    return reportFromCache(cached, report);
  } catch (error) {
    const message = error instanceof Error ? error.message : "年报获取或解析失败。";
    if (error instanceof AnnualReportCacheSourceError || (error instanceof AnnualReportError && (error.code === "SOURCE_UNAVAILABLE" || error.code === "DOWNLOAD_FAILED"))) {
      await store.release(report.announcementId).catch(() => {});
    } else await store.fail(report.announcementId, message).catch(() => {});
    throw error;
  }
}
