export type Market = "A" | "HK" | "US";

export type StockRef = {
  market: Market;
  code: string;
  name: string;
  exchange?: string;
  tencentSymbol: string;
};

export type Quote = {
  market: Market;
  code: string;
  name: string;
  currency: string;
  price: number;
  prevClose: number | null;
  change: number | null;
  changePercent: number | null;
  high: number | null;
  low: number | null;
  high52: number | null;
  low52: number | null;
  marketCap: number | null;
  marketCapUnit: string;
  pe: number | null;
  pb: number | null;
  turnover: number | null;
  quoteTime: string;
  source: string;
};

export type FinancialRow = {
  period: string;
  date?: string;
  revenue: number | null;
  revenueYoY?: number | null;
  netProfit: number | null;
  netProfitYoY?: number | null;
  roe?: number | null;
  grossMargin?: number | null;
  netMargin?: number | null;
  debtRatio?: number | null;
  eps?: number | null;
  bps?: number | null;
  ocfPerShare?: number | null;
  roic?: number | null;
};

export type Fundamentals = {
  source: string;
  currency: string;
  latest: FinancialRow | null;
  annual: FinancialRow[];
  series?: {
    periods: string[];
    revenue: number[];
    grossProfit?: number[];
    operatingIncome?: number[];
    netIncome: number[];
    eps?: number[];
  };
};

export type StockSnapshot = {
  stock: StockRef;
  quote: Quote;
  fundamentals: Fundamentals | null;
  fetchedAt: string;
  sources: string[];
};

export function formatQuoteTime(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 14) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)} ${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}`;
  }
  return value;
}

const eastmoneyToken = "D43BF722C8E33BDC906FB84D85E326E8";

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function numberOrNull(value: unknown) {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value ?? "").replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeEastmoney(item: Record<string, unknown>): StockRef | null {
  const classify = text(item.Classify);
  const code = text(item.Code);
  const name = text(item.Name);
  if (!code || !name) return null;
  const quoteId = text(item.QuoteID);
  let market: Market;
  let tencentSymbol: string;
  if (classify === "AStock") {
    market = "A";
    const prefix = quoteId.split(".")[0];
    tencentSymbol = `${prefix === "1" ? "sh" : prefix === "2" ? "bj" : "sz"}${code}`;
  } else if (classify === "HK") {
    market = "HK";
    tencentSymbol = `hk${code.padStart(5, "0")}`;
  } else if (classify === "UsStock") {
    market = "US";
    tencentSymbol = `us${code}`;
  } else {
    return null;
  }
  return { market, code, name, exchange: text(item.SecurityTypeName) || undefined, tencentSymbol };
}

export async function searchStocks(query: string): Promise<StockRef[]> {
  const keyword = query.trim();
  if (!keyword) return [];
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(keyword)}&type=14&token=${eastmoneyToken}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`股票搜索失败（HTTP ${response.status}）`);
  const payload = (await response.json()) as {
    QuotationCodeTable?: { Data?: Array<Record<string, unknown>> };
  };
  const rows = payload.QuotationCodeTable?.Data ?? [];
  const results: StockRef[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const item = normalizeEastmoney(row);
    if (!item) continue;
    const key = `${item.market}:${item.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(item);
    if (results.length >= 8) break;
  }
  if (results.length) return results;

  const fallback = await fetch(
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(keyword)}&quotesCount=8&newsCount=0`,
    { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(8000) },
  ).catch(() => null);
  if (!fallback?.ok) return [];
  const yahoo = (await fallback.json()) as { quotes?: Array<Record<string, unknown>> };
  for (const row of yahoo.quotes ?? []) {
    if (text(row.quoteType) !== "EQUITY") continue;
    const symbol = text(row.symbol);
    const name = text(row.shortname) || text(row.longname) || symbol;
    if (!symbol) continue;
    if (symbol.toUpperCase().endsWith(".HK")) {
      const code = symbol.slice(0, -3).padStart(5, "0");
      results.push({ market: "HK", code, name, tencentSymbol: `hk${code}`, exchange: "港股" });
    } else if (!symbol.includes(".")) {
      results.push({ market: "US", code: symbol, name, tencentSymbol: `us${symbol}`, exchange: "美股" });
    }
    if (results.length >= 8) break;
  }
  return results;
}

function parseTencentQuote(stock: StockRef, payload: string): Quote | null {
  const match = payload.match(/="([^"]*)"/);
  if (!match) return null;
  const fields = match[1].split("~");
  if (fields.length < 35) return null;
  const kind = fields[0] === "100" ? "HK" : fields[0] === "200" ? "US" : "A";
  const price = numberOrNull(fields[3]);
  if (!price) return null;
  const currency = kind === "HK" ? "HKD" : kind === "US" ? "USD" : "CNY";
  const marketCap = numberOrNull(fields[45]);
  const high52 = kind === "A" ? numberOrNull(fields[47]) : numberOrNull(fields[48]);
  const low52 = kind === "A" ? numberOrNull(fields[48]) : numberOrNull(fields[49]);
  const pb = kind === "A" ? numberOrNull(fields[46]) : kind === "HK" ? numberOrNull(fields[43]) : numberOrNull(fields[51]);
  return {
    market: kind,
    code: stock.code,
    name: fields[1] || stock.name,
    currency,
    price,
    prevClose: numberOrNull(fields[4]),
    change: numberOrNull(fields[31]),
    changePercent: numberOrNull(fields[32]),
    high: numberOrNull(fields[33]),
    low: numberOrNull(fields[34]),
    high52,
    low52,
    marketCap,
    marketCapUnit: `亿${currency === "CNY" ? "元" : currency === "HKD" ? "港元" : "美元"}`,
    pe: numberOrNull(fields[39]),
    pb,
    turnover: numberOrNull(fields[38]),
    quoteTime: fields[30] || "",
    source: "腾讯行情",
  };
}

export async function fetchQuote(stock: StockRef): Promise<Quote> {
  const response = await fetch(`https://qt.gtimg.cn/q=${encodeURIComponent(stock.tencentSymbol)}`, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: "https://gu.qq.com/" },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`行情获取失败（HTTP ${response.status}）`);
  const bytes = await response.arrayBuffer();
  const payload = new TextDecoder("gbk").decode(bytes);
  const quote = parseTencentQuote(stock, payload);
  if (!quote) throw new Error("未找到该股票的行情数据");
  return quote;
}

function cleanNumber(value: unknown) {
  return numberOrNull(value);
}

async function fetchEastmoneyFundamentals(stock: StockRef): Promise<Fundamentals | null> {
  if (stock.market !== "A") return null;
  const exchange = stock.tencentSymbol.startsWith("sh") ? "SH" : stock.tencentSymbol.startsWith("bj") ? "BJ" : "SZ";
  const url = `https://emweb.securities.eastmoney.com/PC_HSF10/NewFinanceAnalysis/ZYZBAjaxNew?type=0&code=${exchange}${stock.code}`;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0", Referer: "https://emweb.securities.eastmoney.com/" },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;
  const payload = (await response.json()) as { data?: Array<Record<string, unknown>> };
  const rows = payload.data ?? [];
  if (!rows.length) return null;
  const mapRow = (row: Record<string, unknown>): FinancialRow => ({
    period: text(row.REPORT_DATE_NAME),
    date: text(row.REPORT_DATE).slice(0, 10),
    revenue: cleanNumber(row.TOTALOPERATEREVE),
    revenueYoY: cleanNumber(row.TOTALOPERATEREVETZ),
    netProfit: cleanNumber(row.PARENTNETPROFIT),
    netProfitYoY: cleanNumber(row.PARENTNETPROFITTZ),
    roe: cleanNumber(row.ROEJQ),
    grossMargin: cleanNumber(row.XSMLL),
    netMargin: cleanNumber(row.XSJLL),
    debtRatio: cleanNumber(row.ZCFZL),
    eps: cleanNumber(row.EPSJB),
    bps: cleanNumber(row.BPS),
    ocfPerShare: cleanNumber(row.MGJYXJJE),
    roic: cleanNumber(row.ROIC),
  });
  const mapped = rows.map(mapRow);
  const annual = mapped.filter((row) => row.period.includes("年报")).slice(0, 5);
  return { source: "东方财富", currency: "CNY", latest: mapped[0] ?? null, annual };
}

function htmlToText(html: string) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function extractSeries(textValue: string, label: string, growthLabel = `${label} Growth`) {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escape(label)}\\s+${escape(growthLabel)}\\s+((?:[\\d,]+(?:\\.\\d+)?\\s+){5}[\\d,]+(?:\\.\\d+)?)`);
  const match = textValue.match(pattern);
  if (!match) return null;
  const values = match[1].trim().split(/\s+/).map((value) => Number.parseFloat(value.replace(/,/g, "")));
  return values.length === 6 && values.every(Number.isFinite) ? values : null;
}

async function fetchStockAnalysisFundamentals(stock: StockRef): Promise<Fundamentals | null> {
  if (stock.market === "A") return null;
  const token = (stock.market === "HK" ? stock.code.replace(/^0+/, "").padStart(4, "0") : stock.code).toLowerCase();
  const base = stock.market === "HK" ? `https://stockanalysis.com/quote/hkg/${token}` : `https://stockanalysis.com/stocks/${token}`;
  const request = (url: string) => fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36" },
    signal: AbortSignal.timeout(12000),
  });
  const financialsResponse = await request(`${base}/financials/`);
  if (!financialsResponse.ok) return null;
  const financialsText = htmlToText(await financialsResponse.text());
  const periodsMatch = financialsText.match(/Fiscal Year (TTM(?: FY \d{4}){5})/);
  if (!periodsMatch) return null;
  const periods = periodsMatch[1].replace(/FY\s+/g, "").split(" ");
  const revenue = extractSeries(financialsText, "Revenue");
  const grossProfit = extractSeries(financialsText, "Gross Profit");
  const operatingIncome = extractSeries(financialsText, "Operating Income");
  const netIncome = extractSeries(financialsText, "Net Income");
  const eps = extractSeries(financialsText, "Earnings Per Share", "EPS Growth");
  if (!revenue || !netIncome) return null;
  const currencyMatch = financialsText.match(/Annual Indicators ([A-Z]{3})/);
  const currency = currencyMatch?.[1] ?? (stock.market === "HK" ? "CNY" : "USD");
  const scale = (values: number[] | null) => values?.map((value) => value * 1e6) ?? null;
  const scaledRevenue = scale(revenue) as number[];
  const scaledGross = scale(grossProfit);
  const scaledOperating = scale(operatingIncome);
  const scaledNet = scale(netIncome) as number[];
  const ttmGrossMargin = scaledGross && scaledRevenue[0] ? (scaledGross[0] / scaledRevenue[0]) * 100 : null;
  const ttmNetMargin = scaledNet[0] && scaledRevenue[0] ? (scaledNet[0] / scaledRevenue[0]) * 100 : null;
  const growthMatch = financialsText.match(/Revenue Growth\s+(-?[\d.]+)%/);
  const latest: FinancialRow = {
    period: "TTM",
    revenue: scaledRevenue[0],
    revenueYoY: growthMatch ? Number.parseFloat(growthMatch[1]) : null,
    netProfit: scaledNet[0],
    grossMargin: ttmGrossMargin,
    netMargin: ttmNetMargin,
    eps: eps?.[0] ?? null,
  };
  const annual: FinancialRow[] = periods.slice(1).map((period, index) => ({
    period,
    revenue: scaledRevenue[index + 1] ?? null,
    netProfit: scaledNet[index + 1] ?? null,
    grossMargin: scaledGross?.[index + 1] && scaledRevenue[index + 1] ? (scaledGross[index + 1] / scaledRevenue[index + 1]) * 100 : null,
    netMargin: scaledNet[index + 1] && scaledRevenue[index + 1] ? (scaledNet[index + 1] / scaledRevenue[index + 1]) * 100 : null,
    eps: eps?.[index + 1] ?? null,
  }));
  return {
    source: "StockAnalysis",
    currency,
    latest,
    annual,
    series: {
      periods,
      revenue: scaledRevenue,
      grossProfit: scaledGross ?? undefined,
      operatingIncome: scaledOperating ?? undefined,
      netIncome: scaledNet,
      eps: eps ?? undefined,
    },
  };
}

export async function fetchStockSnapshot(stock: StockRef): Promise<StockSnapshot> {
  const quote = await fetchQuote(stock);
  let fundamentals: Fundamentals | null = null;
  try {
    fundamentals = stock.market === "A" ? await fetchEastmoneyFundamentals(stock) : await fetchStockAnalysisFundamentals(stock);
  } catch {
    fundamentals = null;
  }
  const sources = ["腾讯行情", ...(fundamentals ? [fundamentals.source] : [])];
  return { stock: { ...stock, name: quote.name || stock.name }, quote, fundamentals, fetchedAt: new Date().toISOString(), sources };
}
