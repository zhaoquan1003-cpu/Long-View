// Shared, dependency-free valuation contract. This module is safe to import in the browser.
export type MonthlyPrice = { date: string; close: number };
export type DatedSharePoint = { date: string; shares: number };
export type HistoricalFinancialRecord = {
  reportDate: string;
  noticeDate: string;
  updateDate: string | null;
  periodType: string;
  basicEps: number | null;
  bps: number | null;
  cumulativeProfit: number | null;
};
export type ObservedValuation = {
  date: string; close: number; pe: number | null; pb: number | null;
};
export type ValuationInputs = {
  prices: MonthlyPrice[];
  shares: DatedSharePoint[];
  financials: HistoricalFinancialRecord[];
  observed: ObservedValuation[];
  sources: string[];
  warnings?: string[];
};
export type ReferencePrices = {
  mean: number; lower1: number | null; upper1: number;
  lower2: number | null; upper2: number;
};
export type MonthlyValuationPoint = {
  date: string; close: number; pe: number | null; pb: number | null;
  peReference: ReferencePrices | null; pbReference: ReferencePrices | null;
  peEstimated: boolean; pbEstimated: boolean;
};
export type ValuationCoverage = { start: string; end: string; months: number };
export type MultipleSummary = {
  mean: number; standardDeviation: number;
  lower1: number | null; upper1: number; lower2: number | null; upper2: number;
  current: number | null; currentDate: string | null; percentile: number | null;
  count: number; observedCount: number; estimatedCount: number;
  coverage: ValuationCoverage;
};
export type ValuationStock = { market: "A" | "HK" | "US"; code: string; name: string };
export type ValuationChartData = ValuationStock & {
  available: boolean; windowYears: 20;
  requestedCoverage: { start: string; end: string }; asOf: string;
  priceCoverage: ValuationCoverage | null;
  peCoverage: ValuationCoverage | null; pbCoverage: ValuationCoverage | null;
  points: MonthlyValuationPoint[]; pe: MultipleSummary | null; pb: MultipleSummary | null;
  sources: string[]; warnings: string[]; caveat: string;
};
export type EastmoneyValuationRow = {
  TRADE_DATE?: unknown; CLOSE_PRICE?: unknown; PE_TTM?: unknown; PB_MRQ?: unknown;
};
export type TencentMonthlyRow = Array<string | number>;

function finite(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function positive(value: unknown): number | null {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
}

function cleanDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const date = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

/** Includes the first month and the current partial month, cut off at today's Shanghai date. */
export function valuationWindow(now = new Date()): { start: string; end: string } {
  const end = new Date(now.valueOf() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { start: `${Number(end.slice(0, 4)) - 20}${end.slice(4, 8)}01`, end };
}

export function sampleRawMonthlyClose(rows: TencentMonthlyRow[], start: string, end: string): MonthlyPrice[] {
  const months = new Map<string, MonthlyPrice>();
  for (const row of rows) {
    const date = cleanDate(row[0]);
    // Tencent raw rows: date, OPEN, CLOSE, HIGH, LOW, VOLUME.
    const close = positive(row[2]);
    if (!date || close === null || date < start || date > end) continue;
    const month = date.slice(0, 7);
    if (!months.has(month) || date >= months.get(month)!.date) months.set(month, { date, close });
  }
  return [...months.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Keep the final trading date, including a null/negative multiple on that date. */
export function sampleMonthEndObservations(rows: EastmoneyValuationRow[]): ObservedValuation[] {
  const months = new Map<string, ObservedValuation>();
  for (const row of rows) {
    const date = cleanDate(row.TRADE_DATE);
    const close = positive(row.CLOSE_PRICE);
    if (!date || close === null) continue;
    const month = date.slice(0, 7);
    if (!months.has(month) || date >= months.get(month)!.date) {
      // Retain invalid vendor values here; the month remains authoritative and
      // createValuationHistory turns non-positive multiples into explicit gaps.
      months.set(month, { date, close, pe: finite(row.PE_TTM), pb: finite(row.PB_MRQ) });
    }
  }
  return [...months.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function normalizeShares(events: DatedSharePoint[]): DatedSharePoint[] {
  const dates = new Map<string, number>();
  for (const event of events) {
    const date = cleanDate(event.date);
    const shares = positive(event.shares);
    if (date && shares !== null) dates.set(date, shares);
  }
  return [...dates].map(([date, shares]) => ({ date, shares })).sort((a, b) => a.date.localeCompare(b.date));
}

function sharesAt(events: DatedSharePoint[], date: string): number | null {
  let result: number | null = null;
  for (const event of events) {
    if (event.date > date) break;
    result = event.shares;
  }
  return result;
}

export function sharesAsOfMonthly(prices: MonthlyPrice[], events: DatedSharePoint[]) {
  const sorted = normalizeShares(events);
  return prices.map(({ date }) => ({ date, shares: sharesAt(sorted, date) }));
}

function availableReports(records: HistoricalFinancialRecord[], date: string): HistoricalFinancialRecord[] {
  const byPeriod = new Map<string, HistoricalFinancialRecord>();
  for (const record of records) {
    const reportDate = cleanDate(record.reportDate);
    const notice = cleanDate(record.noticeDate);
    const revision = record.updateDate === null ? notice : cleanDate(record.updateDate);
    // A vendor may expose revised historical figures. Never knowingly backdate them.
    if (!reportDate || !notice || !revision || reportDate > date || notice > date || revision > date) continue;
    const previous = byPeriod.get(reportDate);
    if (!previous || (record.updateDate ?? record.noticeDate) >= (previous.updateDate ?? previous.noticeDate)) {
      byPeriod.set(reportDate, record);
    }
  }
  return [...byPeriod.values()].sort((a, b) => a.reportDate.localeCompare(b.reportDate));
}

/** TTM = current YTD + prior FY - prior same-period YTD, including Q1. */
function trailingProfit(available: HistoricalFinancialRecord[]): number | null {
  const latest = available.at(-1);
  if (!latest || finite(latest.cumulativeProfit) === null) return null;
  const current = latest.cumulativeProfit!;
  if (latest.reportDate.endsWith("12-31")) return finite(current);
  if (!["03-31", "06-30", "09-30"].includes(latest.reportDate.slice(5))) return null;
  const priorYear = Number(latest.reportDate.slice(0, 4)) - 1;
  const annual = available.find((record) => record.reportDate === `${priorYear}-12-31`);
  const comparable = available.find((record) => record.reportDate === `${priorYear}${latest.reportDate.slice(4)}`);
  const annualProfit = finite(annual?.cumulativeProfit);
  const comparableProfit = finite(comparable?.cumulativeProfit);
  if (annualProfit === null || comparableProfit === null) return null;
  return finite(current + annualProfit - comparableProfit);
}

export function trailingEpsAsOf(records: HistoricalFinancialRecord[], date: string, shares: number | null): number | null {
  if (positive(shares) === null) return null;
  const profit = trailingProfit(availableReports(records, date));
  return profit !== null ? positive(profit / shares!) : null;
}

function bookValue(available: HistoricalFinancialRecord[], date: string, events: DatedSharePoint[]): number | null {
  const latest = available.at(-1);
  const bps = positive(latest?.bps);
  if (!latest || bps === null) return null;
  const reportShares = sharesAt(events, latest.reportDate);
  const currentShares = sharesAt(events, date);
  if (reportShares === null || currentShares === null) return null;
  // BPS is parent-attributable; total consolidated equity includes minorities.
  return positive(bps * reportShares / currentShares);
}

export function bookValuePerShareAsOf(records: HistoricalFinancialRecord[], date: string, events: DatedSharePoint[]): number | null {
  return bookValue(availableReports(records, date), date, normalizeShares(events));
}

function coverage(dates: string[]): ValuationCoverage | null {
  return dates.length ? { start: dates[0], end: dates[dates.length - 1], months: dates.length } : null;
}

/** Midrank empirical percentile: ties share a rank; a constant series is 50%. */
export function valuationPercentile(values: number[], current: number): number {
  if (values.length <= 1) return 50;
  const below = values.filter((value) => value < current).length;
  const equal = values.filter((value) => value === current).length;
  return Math.max(0, Math.min(100, (below + (equal - 1) / 2) / (values.length - 1) * 100));
}

export function summarizeValuation(points: MonthlyValuationPoint[], metric: "pe" | "pb"): MultipleSummary | null {
  const valid = points.filter((point) => positive(point[metric]) !== null);
  // A single valid month cannot establish a historical channel.
  if (valid.length < 2) return null;
  const values = valid.map((point) => point[metric]!);
  const mean = values.reduce((sum, value) => sum + value / values.length, 0);
  const standardDeviation = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2 / values.length, 0));
  if (!Number.isFinite(mean) || !Number.isFinite(standardDeviation)) return null;
  const currentPoint = points.at(-1);
  const current = positive(currentPoint?.[metric]);
  const estimatedKey = metric === "pe" ? "peEstimated" : "pbEstimated";
  const estimatedCount = valid.filter((point) => point[estimatedKey]).length;
  return {
    mean, standardDeviation,
    lower1: positive(mean - standardDeviation), upper1: mean + standardDeviation,
    lower2: positive(mean - 2 * standardDeviation), upper2: mean + 2 * standardDeviation,
    current, currentDate: currentPoint?.date ?? null,
    percentile: current === null ? null : valuationPercentile(values, current),
    count: values.length, observedCount: values.length - estimatedCount, estimatedCount,
    coverage: coverage(valid.map((point) => point.date))!,
  };
}

function referencePrices(summary: MultipleSummary | null, close: number, multiple: number | null): ReferencePrices | null {
  if (!summary || multiple === null) return null;
  const perShare = close / multiple;
  if (positive(perShare) === null) return null;
  return {
    mean: summary.mean * perShare,
    lower1: summary.lower1 === null ? null : summary.lower1 * perShare,
    upper1: summary.upper1 * perShare,
    lower2: summary.lower2 === null ? null : summary.lower2 * perShare,
    upper2: summary.upper2 * perShare,
  };
}

const CAVEAT = "使用未复权月末收盘价，当前月截至数据日期。PE 为 TTM，PB 为 MRQ；优先采用同日供应商历史估值，较早月份按已披露累计归母净利润、每股净资产及当时总股本重建。TTM=本期累计+上年全年−上年同期；PB 按报告期股本换算归母净资产。财报仅在公告日与已知更新日均到达后使用，但供应商可能追溯修订，重建结果并非严格的历史版本回测数据。亏损、非正净资产及缺失数据留空，停牌月份保留断档。各图以所选全历史有效月度倍数的总体均值 ±1σ/±2σ 换算参考价格，非滚动技术布林线；非正倍数下轨不绘制。历史分位仅表示相对位置，不代表买卖建议。";

export function unavailableValuation(stock: ValuationStock, reason: string, now = new Date()): ValuationChartData {
  return {
    ...stock, available: false, windowYears: 20, requestedCoverage: valuationWindow(now), asOf: now.toISOString(),
    priceCoverage: null, peCoverage: null, pbCoverage: null, points: [], pe: null, pb: null,
    sources: [], warnings: [reason], caveat: CAVEAT,
  };
}

export function createValuationHistory(stock: ValuationStock, inputs: ValuationInputs, now = new Date()): ValuationChartData {
  const window = valuationWindow(now);
  const monthly = new Map<string, MonthlyPrice>();
  for (const point of inputs.prices) {
    const date = cleanDate(point.date);
    const close = positive(point.close);
    if (!date || close === null || date < window.start || date > window.end) continue;
    const month = date.slice(0, 7);
    if (!monthly.has(month) || date >= monthly.get(month)!.date) monthly.set(month, { date, close });
  }
  const observed = new Map<string, ObservedValuation>();
  for (const point of inputs.observed) {
    const date = cleanDate(point.date);
    const close = positive(point.close);
    if (!date || close === null || date < window.start || date > window.end) continue;
    const month = date.slice(0, 7);
    if (!observed.has(month) || date >= observed.get(month)!.date) {
      observed.set(month, { date, close, pe: positive(point.pe), pb: positive(point.pb) });
    }
  }
  // Price, PE and PB from an observation must share the same trading date and price basis.
  for (const [month, point] of observed) monthly.set(month, { date: point.date, close: point.close });
  const events = normalizeShares(inputs.shares);
  const points: MonthlyValuationPoint[] = [...monthly.values()].sort((a, b) => a.date.localeCompare(b.date)).map((point) => {
    const vendor = observed.get(point.date.slice(0, 7));
    const available = vendor ? [] : availableReports(inputs.financials, point.date);
    const profit = vendor ? null : trailingProfit(available);
    const shares = sharesAt(events, point.date);
    const eps = profit !== null && shares !== null ? positive(profit / shares) : null;
    const bps = vendor ? null : bookValue(available, point.date, events);
    // A vendor's null is authoritative; never resurrect a prior profitable period.
    const pe = vendor ? vendor.pe : eps === null ? null : positive(point.close / eps);
    const pb = vendor ? vendor.pb : bps === null ? null : positive(point.close / bps);
    return {
      ...point, pe, pb, peReference: null, pbReference: null,
      peEstimated: !vendor && pe !== null, pbEstimated: !vendor && pb !== null,
    };
  });
  const pe = summarizeValuation(points, "pe");
  const pb = summarizeValuation(points, "pb");
  for (const point of points) {
    point.peReference = referencePrices(pe, point.close, point.pe);
    point.pbReference = referencePrices(pb, point.close, point.pb);
  }
  const warnings = [...new Set(inputs.warnings ?? [])];
  if (points.some((point) => point.peEstimated || point.pbEstimated)) warnings.push("部分月份为财报与历史股本重建估值；供应商直接观测与重建样本数已分别列出。");
  if (points.some((point) => point.pe === null || point.pb === null)) warnings.push("部分月份因亏损、非正净资产或可验证财报/股本不足而留空，不补造估值。");
  if (!pe && !pb) warnings.push("有效估值月份不足，暂不能计算历史通道。");
  return {
    ...stock, available: pe !== null || pb !== null, windowYears: 20, requestedCoverage: window, asOf: now.toISOString(),
    priceCoverage: coverage(points.map((point) => point.date)),
    peCoverage: coverage(points.filter((point) => point.pe !== null).map((point) => point.date)),
    pbCoverage: coverage(points.filter((point) => point.pb !== null).map((point) => point.date)),
    points, pe, pb, sources: [...new Set(inputs.sources)], warnings: [...new Set(warnings)], caveat: CAVEAT,
  };
}
