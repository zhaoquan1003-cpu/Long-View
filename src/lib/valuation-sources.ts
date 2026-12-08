import {
  createValuationHistory,
  sampleMonthEndObservations,
  sampleRawMonthlyClose,
  unavailableValuation,
  valuationWindow,
  type DatedSharePoint,
  type HistoricalFinancialRecord,
  type MonthlyPrice,
  type ObservedValuation,
  type ValuationChartData,
  type ValuationInputs,
} from "./valuation";

export type ValuationStock = {
  market: "A" | "HK" | "US";
  code: string;
  name: string;
  tencentSymbol: string;
};

export type EastmoneyObservedRow = {
  TRADE_DATE?: unknown;
  CLOSE_PRICE?: unknown;
  PE_TTM?: unknown;
  PB_MRQ?: unknown;
};

export type TencentMonthlyRow = Array<string | number>;

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 64;
const REQUEST_TIMEOUT_MS = 12_000;
const EASTMONEY_PAGE_SIZE = 1000;
const MAX_OBSERVED_PAGES = 24;
const FINANCIAL_PAGE_SIZE = 500;
const MAX_FINANCIAL_PAGES = 64;
const SHARES_URL = "https://vip.stock.finance.sina.com.cn/corp/go.php/vCI_StockStructureHistory/stockid";
const EASTMONEY_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get";

type CacheEntry = { expiresAt: number; promise: Promise<ValuationChartData> };
const chartCache = new Map<string, CacheEntry>();

// Bound process-wide upstream concurrency, including requests made for different stocks.
let activeRequests = 0;
const requestWaiters: Array<() => void> = [];

async function withRequestSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeRequests >= 4) {
    // The released slot is reserved for this waiter; newcomers cannot jump the queue.
    await new Promise<void>((resolve) => requestWaiters.push(resolve));
  } else {
    activeRequests += 1;
  }
  try {
    return await work();
  } finally {
    const next = requestWaiters.shift();
    if (next) next();
    else activeRequests -= 1;
  }
}

function finite(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || value === "-") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function dateOnly(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = value.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function decodeHtmlAttribute(value: string): string {
  return value.replace(/&(?:amp|quot|apos|lt|gt);|&#(?:x[\da-f]+|\d+);/gi, (entity) => {
    const named: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">" };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const code = entity.toLowerCase().startsWith("&#x")
      ? Number.parseInt(entity.slice(3, -1), 16)
      : Number.parseInt(entity.slice(2, -1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
  });
}

function readAttribute(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = tag.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(["'])(.*?)\\1`, "i"));
  return match ? decodeHtmlAttribute(match[2]) : null;
}

export function parseSinaTotalShares(html: string): DatedSharePoint[] {
  const points = new Map<string, number>();
  for (const match of html.matchAll(/<set\b[^>]*>/gi)) {
    const tag = match[0];
    const date = dateOnly(readAttribute(tag, "hoverText"));
    const wanShares = finite(readAttribute(tag, "value"));
    if (!date || wanShares === null || wanShares <= 0) continue;
    const shares = wanShares * 10_000;
    if (!Number.isFinite(shares) || shares <= 0) continue;
    // Sina repeats chart nodes in PARAM and EMBED sections; keep one snapshot per date.
    points.set(date, shares);
  }
  return [...points].sort(([left], [right]) => left.localeCompare(right)).map(([date, shares]) => ({ date, shares }));
}

function validateStock(stock: ValuationStock): void {
  if (stock.market === "A") {
    if (!/^\d{6}$/.test(stock.code) || !/^(?:sh|sz|bj)\d{6}$/.test(stock.tencentSymbol)
      || stock.tencentSymbol.slice(2) !== stock.code) {
      throw new Error("股票市场或代码无效。");
    }
    return;
  }
  if (stock.market === "HK") {
    const padded = stock.code.replace(/^0+/, "").padStart(5, "0");
    if (!/^\d{1,5}$/.test(stock.code) || stock.tencentSymbol !== `hk${padded}`) throw new Error("股票市场或代码无效。");
    return;
  }
  if (stock.market === "US") {
    if (!/^[A-Za-z][A-Za-z0-9.-]{0,14}$/.test(stock.code)
      || stock.tencentSymbol.toLowerCase() !== `us${stock.code.toLowerCase()}`) throw new Error("股票市场或代码无效。");
    return;
  }
  throw new Error("股票市场或代码无效。");
}

export function isValidValuationStock(stock: ValuationStock): boolean {
  try {
    validateStock(stock);
    return true;
  } catch {
    return false;
  }
}

async function upstream(url: URL, referer: string): Promise<Response> {
  return withRequestSlot(() => fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: referer },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: "error",
    cache: "no-store",
  }));
}

async function fetchRawMonthlyPrices(stock: ValuationStock, start: string, end: string): Promise<MonthlyPrice[]> {
  const param = `${stock.tencentSymbol},month,${start},${end},640,raw`;
  const url = new URL("https://web.ifzq.gtimg.cn/appstock/app/fqkline/get");
  url.searchParams.set("param", param);
  const response = await upstream(url, "https://gu.qq.com/");
  if (!response.ok) throw new Error(`腾讯月线 HTTP ${response.status}`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object") throw new Error("腾讯月线响应格式无效");
  const root = payload as { code?: unknown; data?: Record<string, { month?: TencentMonthlyRow[] }> };
  if (root.code !== 0 || !root.data || !Array.isArray(root.data[stock.tencentSymbol]?.month)) {
    throw new Error("腾讯未返回原始月线数据");
  }
  const prices = sampleRawMonthlyClose(root.data[stock.tencentSymbol]!.month!, start, end);
  if (!prices.length) throw new Error("腾讯原始月线在请求区间无记录");
  return prices;
}

async function fetchShareHistory(code: string): Promise<DatedSharePoint[]> {
  const url = new URL(`${SHARES_URL}/${encodeURIComponent(code)}/stocktype/TotalStock.phtml`);
  const response = await upstream(url, "https://money.finance.sina.com.cn/corp/");
  if (!response.ok) throw new Error(`新浪股本 HTTP ${response.status}`);
  const html = new TextDecoder("gbk").decode(await response.arrayBuffer());
  const points = parseSinaTotalShares(html);
  if (!points.length) throw new Error("新浪未返回可用总股本记录");
  return points;
}

type EastmoneyPage<T> = { success?: unknown; result?: { data?: T[] | null; pages?: unknown; count?: unknown } | null };

function eastmoneyParams(reportName: string, columns: string, code: string, pageNumber: number, pageSize: number) {
  return new URL(EASTMONEY_URL + `?${new URLSearchParams({
    reportName,
    columns,
    filter: `(SECURITY_CODE="${code}")`,
    pageNumber: String(pageNumber),
    pageSize: String(pageSize),
    sortTypes: "1",
    sortColumns: reportName === "RPT_VALUEANALYSIS_DET" ? "TRADE_DATE" : "REPORTDATE",
    source: "HSF10",
    client: "PC",
  }).toString()}`);
}

async function eastmoneyPage<T>(reportName: string, columns: string, code: string, page: number, size: number): Promise<EastmoneyPage<T>> {
  const response = await upstream(eastmoneyParams(reportName, columns, code, page, size), "https://emweb.securities.eastmoney.com/");
  if (!response.ok) throw new Error(`东方财富 ${reportName} HTTP ${response.status}`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object") throw new Error(`东方财富 ${reportName} 响应格式无效`);
  const result = payload as EastmoneyPage<T>;
  if (result.success !== true || !result.result || !Array.isArray(result.result.data)) {
    throw new Error(`东方财富 ${reportName} 未返回有效数据`);
  }
  return result;
}

function positiveInteger(value: unknown): number | null {
  const parsed = finite(value);
  return parsed !== null && Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function fetchAllEastmoneyRows<T>(reportName: string, columns: string, code: string, pageSize: number, maxPages: number): Promise<T[]> {
  const first = await eastmoneyPage<T>(reportName, columns, code, 1, pageSize);
  const firstRows = first.result!.data!;
  const count = positiveInteger(first.result!.count);
  const advertisedPages = positiveInteger(first.result!.pages);
  const pages = advertisedPages ?? (count === null ? (firstRows.length < pageSize ? 1 : null) : Math.ceil(count / pageSize));
  if (pages === null) throw new Error(`东方财富 ${reportName} 未提供完整分页信息`);
  if (pages > maxPages) throw new Error(`东方财富 ${reportName} 历史记录超过安全读取上限`);
  const rows = [...firstRows];
  for (let page = 2; page <= pages; page += 1) {
    const next = await eastmoneyPage<T>(reportName, columns, code, page, pageSize);
    rows.push(...next.result!.data!);
  }
  if (count !== null && rows.length < count) throw new Error(`东方财富 ${reportName} 分页数据不完整`);
  return rows;
}

function mapFinancialRows(rows: Array<Record<string, unknown>>): HistoricalFinancialRecord[] {
  const byKey = new Map<string, HistoricalFinancialRecord>();
  for (const row of rows) {
    const reportDate = dateOnly(row.REPORTDATE);
    const noticeDate = dateOnly(row.NOTICE_DATE);
    if (!reportDate || !noticeDate) continue;
    const updateDate = dateOnly(row.UPDATE_DATE);
    const periodType = typeof row.QDATE === "string" ? row.QDATE.trim().slice(0, 16) : "";
    const record: HistoricalFinancialRecord = {
      reportDate,
      noticeDate,
      updateDate,
      periodType,
      basicEps: finite(row.BASIC_EPS),
      bps: finite(row.BPS),
      cumulativeProfit: finite(row.PARENT_NETPROFIT),
    };
    // Preserve distinct restatements by their update date; pure valuation selects only facts known then.
    const key = `${reportDate}|${noticeDate}|${updateDate ?? ""}`;
    byKey.set(key, record);
  }
  return [...byKey.values()].sort((left, right) => left.reportDate.localeCompare(right.reportDate)
    || left.noticeDate.localeCompare(right.noticeDate)
    || (left.updateDate ?? "").localeCompare(right.updateDate ?? ""));
}

async function fetchFinancials(code: string): Promise<HistoricalFinancialRecord[]> {
  const rows = await fetchAllEastmoneyRows<Record<string, unknown>>(
    "RPT_LICO_FN_CPD",
    "REPORTDATE,NOTICE_DATE,UPDATE_DATE,QDATE,BASIC_EPS,BPS,PARENT_NETPROFIT",
    code,
    FINANCIAL_PAGE_SIZE,
    MAX_FINANCIAL_PAGES,
  );
  const records = mapFinancialRows(rows);
  if (!records.length) throw new Error("东方财富未返回可用财务记录");
  return records;
}

async function fetchObserved(code: string): Promise<ObservedValuation[]> {
  const rows = await fetchAllEastmoneyRows<EastmoneyObservedRow>(
    "RPT_VALUEANALYSIS_DET",
    "TRADE_DATE,CLOSE_PRICE,PE_TTM,PB_MRQ",
    code,
    EASTMONEY_PAGE_SIZE,
    MAX_OBSERVED_PAGES,
  );
  const observations = sampleMonthEndObservations(rows);
  if (!observations.length) throw new Error("东方财富未返回可用历史估值记录");
  return observations;
}

function toInputs(prices: MonthlyPrice[], shares: DatedSharePoint[], financials: HistoricalFinancialRecord[], observed: ObservedValuation[], warnings: string[]): ValuationInputs {
  return { prices, shares, financials, observed, sources: [
    ...(prices.length ? ["腾讯原始月线"] : []),
    ...(shares.length ? ["新浪总股本历史"] : []),
    ...(financials.length ? ["东方财富历史财务"] : []),
    ...(observed.length ? ["东方财富历史估值"] : []),
  ], warnings };
}

async function fetchUncached(stock: ValuationStock, now: Date): Promise<ValuationChartData> {
  const { start, end } = valuationWindow(now);
  const outcomes = await Promise.allSettled([
    fetchRawMonthlyPrices(stock, start, end),
    fetchShareHistory(stock.code),
    fetchFinancials(stock.code),
    fetchObserved(stock.code),
  ]);
  const labels = ["腾讯20年月线", "新浪总股本历史", "东方财富历史财务", "东方财富日估值"];
  const warnings: string[] = [];
  for (let index = 0; index < outcomes.length; index += 1) {
    const outcome = outcomes[index];
    if (outcome.status === "rejected") {
      // Error messages are intentionally reduced to source labels; upstream HTML/URLs are not returned to clients.
      warnings.push(`${labels[index]}暂时不可用，相关指标覆盖可能不完整。`);
    }
  }

  const prices = outcomes[0].status === "fulfilled" ? outcomes[0].value : [];
  const shares = outcomes[1].status === "fulfilled" ? outcomes[1].value : [];
  const financials = outcomes[2].status === "fulfilled" ? outcomes[2].value : [];
  const observed = outcomes[3].status === "fulfilled" ? outcomes[3].value : [];
  const effectivePrices = prices.length ? prices : observed.map(({ date, close }) => ({ date, close }));

  if (outcomes.every((outcome) => outcome.status === "rejected")) {
    return unavailableValuation(stock, "公开历史数据源暂时都无法提供数据，请稍后重试。", now);
  }
  if (!prices.length) {
    warnings.push(effectivePrices.length
      ? "腾讯月线不可用，图表价格由可获得的月末估值源补齐，历史覆盖从该来源最早日期开始。"
      : "腾讯月线未提供请求区间内的月末收盘价，且未获得其他月末收盘价，暂时无法绘制历史估值图。");
  }
  if (!shares.length) warnings.push("总股本历史不可用，拆股/增发调整后的每股估值可能不完整。");
  if (!financials.length) warnings.push("历史财务披露不可用，PE/PB 仅使用可观测估值序列。");
  if (!observed.length) warnings.push("历史日估值不可用，图表仅使用可计算的历史财务估值。");

  return createValuationHistory(stock, toInputs(effectivePrices, shares, financials, observed, warnings), now);
}

export async function fetchValuationHistory(stock: ValuationStock, now = new Date()): Promise<ValuationChartData> {
  validateStock(stock);
  if (stock.market !== "A") {
    return unavailableValuation(stock, "20年PE/PB估值历史暂不支持港股和美股。", now);
  }
  const { start, end } = valuationWindow(now);
  const key = `${stock.market}|${stock.code}|${stock.tencentSymbol}|${stock.name}|${start}|${end}`;
  const nowMs = Date.now();
  for (const [cacheKey, entry] of chartCache) if (entry.expiresAt <= nowMs) chartCache.delete(cacheKey);
  const existing = chartCache.get(key);
  if (existing) {
    chartCache.delete(key);
    chartCache.set(key, existing);
    return existing.promise;
  }

  const promise = fetchUncached(stock, now);
  chartCache.set(key, { expiresAt: nowMs + CACHE_TTL_MS, promise });
  while (chartCache.size > CACHE_MAX_ENTRIES) {
    const oldestKey = chartCache.keys().next().value;
    if (!oldestKey) break;
    chartCache.delete(oldestKey);
  }
  try {
    const result = await promise;
    // Do not cache retryable total failures for the full success TTL.
    if (!result.available && result.sources.length === 0) chartCache.delete(key);
    return result;
  } catch (error) {
    chartCache.delete(key);
    throw error;
  }
}

export function clearValuationHistoryCacheForTests() {
  chartCache.clear();
}
