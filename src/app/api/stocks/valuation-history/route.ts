import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { unavailableValuation } from "@/lib/valuation";
import { fetchValuationHistory, isValidValuationStock, type ValuationStock } from "@/lib/valuation-sources";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

function error(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: PRIVATE_HEADERS });
}

function inferredSymbol(market: ValuationStock["market"], code: string): string {
  if (market === "HK") return `hk${code.padStart(5, "0")}`;
  if (market === "US") return `us${code}`;
  const prefix = /^(?:4|8|92)/.test(code) ? "bj" : /^(?:6|9)/.test(code) ? "sh" : "sz";
  return `${prefix}${code}`;
}

export async function GET(request: Request) {
  if (!(await getCurrentUser())) return error("请先登录。", 401);
  const params = new URL(request.url).searchParams;
  const market = params.get("market");
  const code = params.get("code")?.trim() ?? "";
  const name = params.get("name")?.trim() || code;
  const symbol = params.get("symbol")?.trim();
  if ((market !== "A" && market !== "HK" && market !== "US") || code.length > 16 || name.length > 80
    || (symbol !== undefined && symbol.length > 18) || /[\u0000-\u001f\u007f]/.test(name)) {
    return error("股票市场或代码无效。", 422);
  }
  const stock: ValuationStock = { market, code, name, tencentSymbol: symbol ?? inferredSymbol(market, code) };
  if (!isValidValuationStock(stock)) return error("股票市场、代码或行情标识不一致。", 422);

  try {
    const chart = await fetchValuationHistory(stock);
    // Unsupported markets and stocks with no historical coverage are legitimate empty results.
    // An A-share request whose public sources all failed can be retried by the client.
    const temporaryFailure = stock.market === "A" && !chart.available && chart.sources.length === 0;
    return NextResponse.json(chart, { status: temporaryFailure ? 503 : 200, headers: PRIVATE_HEADERS });
  } catch {
    return NextResponse.json(unavailableValuation(stock, "历史估值暂时不可用，请稍后重试。"), {
      status: 503,
      headers: PRIVATE_HEADERS,
    });
  }
}
