import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export const MAX_ANNUAL_REPORT_BYTES = 20 * 1024 * 1024;
export const MAX_ANNUAL_REPORT_PAGES = 600;
export const MAX_ANNUAL_REPORT_TEXT_CHARACTERS = 3_000_000;

const CNINFO_STOCK_DIRECTORY_URL = "https://www.cninfo.com.cn/new/data/szse_stock.json";
const CNINFO_ANNOUNCEMENTS_URL = "https://www.cninfo.com.cn/new/hisAnnouncement/query";
const CNINFO_FILE_ORIGIN = "https://static.cninfo.com.cn";

export type AnnualReport = {
  stockCode: string;
  companyName: string;
  year: number;
  announcementId: string;
  announcementDate: string;
  title: string;
  sourceUrl: string;
  fileName: string;
};

export type AnnualReportPage = {
  pageNumber: number;
  text: string;
};

export type ParsedAnnualReport = {
  pageCount: number;
  textPageCount: number;
  textCoverage: number;
  characterCount: number;
  pages: AnnualReportPage[];
  fullText: string;
};

export type AnnualReportFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type AnnualReportErrorCode =
  | "INVALID_CODE"
  | "SOURCE_UNAVAILABLE"
  | "INVALID_REPORT_URL"
  | "DOWNLOAD_FAILED"
  | "FILE_TOO_LARGE"
  | "INVALID_PDF"
  | "ENCRYPTED_PDF"
  | "SCANNED_PDF"
  | "TOO_MANY_PAGES"
  | "TEXT_TOO_LARGE";

export class AnnualReportError extends Error {
  readonly code: AnnualReportErrorCode;

  constructor(code: AnnualReportErrorCode, message: string) {
    super(message);
    this.name = "AnnualReportError";
    this.code = code;
  }
}

type CninfoStock = {
  code?: unknown;
  orgId?: unknown;
  zwjc?: unknown;
  category?: unknown;
};

type CninfoAnnouncement = {
  secCode?: unknown;
  secName?: unknown;
  orgId?: unknown;
  announcementId?: unknown;
  announcementTitle?: unknown;
  announcementTime?: unknown;
  adjunctUrl?: unknown;
  adjunctType?: unknown;
};

type StockDirectory = { stockList?: CninfoStock[] };
type AnnouncementResponse = { announcements?: CninfoAnnouncement[] | null };

function fetchWithTimeout(fetcher: AnnualReportFetch, input: RequestInfo | URL, init: RequestInit = {}) {
  return fetcher(input, { ...init, signal: init.signal ?? AbortSignal.timeout(15_000) });
}

function requireAshareCode(code: string) {
  if (!/^\d{6}$/.test(code)) {
    throw new AnnualReportError("INVALID_CODE", "请输入六位 A 股代码。");
  }
}

function asString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function announcementNoticeDate(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return new Date(value + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function reportFromAnnouncement(item: CninfoAnnouncement, stockCode: string): AnnualReport | null {
  const announcementId = asString(item.announcementId);
  const title = asString(item.announcementTitle);
  const filePath = asString(item.adjunctUrl);
  const fileName = filePath.split("/").at(-1) ?? "";
  if (asString(item.secCode) !== stockCode || !/^\d{6,12}$/.test(announcementId)) return null;
  if (!/^\d{6,12}\.PDF$/i.test(fileName) || asString(item.adjunctType).toUpperCase() !== "PDF") return null;
  if (!filePath.startsWith("finalpage/") || filePath.includes("..") || filePath.includes("\\")) return null;
  if (fileName.slice(0, -4) !== announcementId || /摘要|英文|英文版|abstract|english/i.test(title)) return null;

  const yearMatch = title.match(/\b(20\d{2})年(?:年度报告|年报)/);
  if (!yearMatch) return null;
  const dateValue = typeof item.announcementTime === "number" && Number.isFinite(item.announcementTime)
    ? new Date(item.announcementTime + 8 * 60 * 60 * 1000)
    : null;
  const announcementDate = dateValue && Number.isFinite(dateValue.valueOf()) ? dateValue.toISOString().slice(0, 10) : "";

  return {
    stockCode,
    companyName: asString(item.secName),
    year: Number(yearMatch[1]),
    announcementId,
    announcementDate,
    title,
    sourceUrl: `${CNINFO_FILE_ORIGIN}/${filePath}`,
    fileName: `${stockCode}-${yearMatch[1]}-annual-report.pdf`,
  };
}

function exchangeParams(stock: CninfoStock, stockCode: string) {
  const orgId = asString(stock.orgId);
  if (orgId.startsWith("gssh")) return { column: "sse", plate: "sh", stock: `${stockCode},${orgId}` };
  if (orgId.startsWith("gssz")) return { column: "szse", plate: "sz", stock: `${stockCode},${orgId}` };
  if (orgId.startsWith("gfbj") || orgId.startsWith("nssc") || /^\d+$/.test(orgId)) return { column: "bjse", plate: "bj", stock: `${stockCode},${orgId}` };
  throw new Error("Unknown CNINFO exchange");
}

async function findStock(fetcher: AnnualReportFetch, stockCode: string) {
  const response = await fetchWithTimeout(fetcher, CNINFO_STOCK_DIRECTORY_URL, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    redirect: "error",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = (await response.json()) as StockDirectory;
  if (!Array.isArray(payload.stockList)) throw new Error("Invalid stock directory response");
  return payload.stockList.find((item) => asString(item.code) === stockCode && asString(item.category) === "A股") ?? null;
}

/** Returns up to three latest full Chinese A-share annual reports from CNINFO. */
export async function listAnnualReports(
  stockCode: string,
  fetcher: AnnualReportFetch = fetch,
  now = new Date(),
): Promise<AnnualReport[]> {
  requireAshareCode(stockCode);
  try {
    const stock = await findStock(fetcher, stockCode);
    if (!stock) return [];
    const exchange = exchangeParams(stock, stockCode);
    const currentYear = now.getUTCFullYear();
    const params = new URLSearchParams({
      pageNum: "1",
      pageSize: "100",
      column: exchange.column,
      tabName: "fulltext",
      plate: exchange.plate,
      stock: exchange.stock,
      searchkey: "",
      secid: "",
      category: "category_ndbg_szsh",
      trade: "",
      seDate: `${currentYear - 9}-01-01~${currentYear}-12-31`,
      isHLtitle: "true",
    });
    const response = await fetchWithTimeout(fetcher, CNINFO_ANNOUNCEMENTS_URL, {
      method: "POST",
      headers: {
        "User-Agent": "Mozilla/5.0",
        Accept: "application/json, text/plain, */*",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Referer: "https://www.cninfo.com.cn/",
      },
      body: params.toString(),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = (await response.json()) as AnnouncementResponse;
    const reports = (payload.announcements ?? [])
      .map((item) => reportFromAnnouncement(item, stockCode))
      .filter((report): report is AnnualReport => report !== null)
      .sort((left, right) => right.year - left.year || right.announcementDate.localeCompare(left.announcementDate));

    const years = new Set<number>();
    return reports.filter((report) => {
      if (years.has(report.year)) return false;
      years.add(report.year);
      return true;
    }).slice(0, 3);
  } catch (error) {
    if (error instanceof AnnualReportError) throw error;
    throw new AnnualReportError("SOURCE_UNAVAILABLE", "巨潮资讯的年报目录暂时不可用，请稍后重试或上传年报 PDF。");
  }
}

function isAllowedCninfoPdfUrl(report: AnnualReport) {
  let source: URL;
  try {
    source = new URL(report.sourceUrl);
  } catch {
    return false;
  }
  const authority = source.href.slice(source.href.indexOf("//") + 2).split("/")[0];
  if (source.origin !== CNINFO_FILE_ORIGIN || authority.includes("@") || source.search || source.hash) return false;
  const pathMatch = source.pathname.match(/^\/finalpage\/\d{4}-\d{2}-\d{2}\/(\d{6,12})\.PDF$/i);
  return pathMatch?.[1] === report.announcementId && /^\d{6}$/.test(report.stockCode);
}

function assertPdfHeader(bytes: Uint8Array) {
  const header = new TextDecoder("ascii").decode(bytes.subarray(0, 5));
  if (header !== "%PDF-") {
    throw new AnnualReportError("INVALID_PDF", "下载结果不是有效的 PDF 文件，请上传年报 PDF。");
  }
}

function declaresPdfEncryption(bytes: Uint8Array) {
  const header = new TextDecoder("latin1").decode(bytes);
  return /\/Encrypt\s*(?:\d+\s+\d+\s+R|<<)/.test(header);
}

/** Downloads only a previously validated CNINFO static-file URL. */
export async function downloadAnnualReport(
  report: AnnualReport,
  fetcher: AnnualReportFetch = fetch,
): Promise<Uint8Array> {
  if (!isAllowedCninfoPdfUrl(report)) {
    throw new AnnualReportError("INVALID_REPORT_URL", "年报来源地址无效。");
  }

  let response: Response;
  try {
    response = await fetchWithTimeout(fetcher, report.sourceUrl, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/pdf" },
      redirect: "error",
    });
  } catch {
    throw new AnnualReportError("DOWNLOAD_FAILED", "从巨潮资讯下载年报失败，请稍后重试或上传 PDF。");
  }
  if (!response.ok) throw new AnnualReportError("DOWNLOAD_FAILED", `年报下载失败（HTTP ${response.status}）。`);
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_ANNUAL_REPORT_BYTES) {
    throw new AnnualReportError("FILE_TOO_LARGE", "年报 PDF 超过 20 MB 限制。");
  }

  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch {
    throw new AnnualReportError("DOWNLOAD_FAILED", "年报文件读取失败，请稍后重试或上传 PDF。");
  }
  if (bytes.byteLength > MAX_ANNUAL_REPORT_BYTES) {
    throw new AnnualReportError("FILE_TOO_LARGE", "年报 PDF 超过 20 MB 限制。");
  }
  assertPdfHeader(bytes);
  return bytes;
}

/** Extracts PDF text page-by-page and rejects encrypted or scan-only documents. */
export async function extractAnnualReportPdf(
  pdfBytes: Uint8Array,
  options: { maxPages?: number } = {},
): Promise<ParsedAnnualReport> {
  if (pdfBytes.byteLength > MAX_ANNUAL_REPORT_BYTES) {
    throw new AnnualReportError("FILE_TOO_LARGE", "年报 PDF 超过 20 MB 限制。");
  }
  assertPdfHeader(pdfBytes);
  if (declaresPdfEncryption(pdfBytes)) {
    throw new AnnualReportError("ENCRYPTED_PDF", "PDF 已加密，无法读取，请上传可打开的文字版年报。");
  }
  const maximumPages = Math.max(1, Math.min(MAX_ANNUAL_REPORT_PAGES, Math.trunc(options.maxPages ?? MAX_ANNUAL_REPORT_PAGES)));

  let document;
  try {
    const loading = getDocument({ data: new Uint8Array(pdfBytes), useSystemFonts: true, stopAtErrors: true });
    document = await loading.promise;
  } catch (error) {
    if (error instanceof Error && /PasswordException|password|encrypted/i.test(error.name + error.message)) {
      throw new AnnualReportError("ENCRYPTED_PDF", "PDF 已加密，无法读取，请上传可打开的文字版年报。");
    }
    throw new AnnualReportError("INVALID_PDF", "PDF 文件损坏或格式不受支持，请上传可打开的年报 PDF。");
  }

  try {
    if (document.numPages > maximumPages) {
      throw new AnnualReportError("TOO_MANY_PAGES", `年报超过 ${maximumPages} 页的解析上限。`);
    }
    const pages: AnnualReportPage[] = [];
    let characterCount = 0;
    let nonEmptyPages = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => "str" in item && typeof item.str === "string" ? item.str : "")
        .filter(Boolean)
        .join(" ")
        .replace(/[\t\u00a0]+/g, " ")
        .replace(/ {2,}/g, " ")
        .trim();
      characterCount += text.length;
      if (characterCount > MAX_ANNUAL_REPORT_TEXT_CHARACTERS) {
        throw new AnnualReportError("TEXT_TOO_LARGE", "年报提取文本超过 300 万字上限。");
      }
      if (text.length >= 12) nonEmptyPages += 1;
      pages.push({ pageNumber, text });
      page.cleanup();
    }

    if (characterCount < 250 || nonEmptyPages < Math.min(3, document.numPages)) {
      throw new AnnualReportError("SCANNED_PDF", "这份 PDF 没有足够的可提取文字，可能是扫描版。请上传文字版年报 PDF。");
    }

    return {
      pageCount: document.numPages,
      textPageCount: nonEmptyPages,
      textCoverage: nonEmptyPages / document.numPages,
      characterCount,
      pages,
      fullText: pages.map((page) => `【PDF 第 ${page.pageNumber} 页】\n${page.text}`).join("\n\n"),
    };
  } finally {
    await document.destroy();
  }
}

