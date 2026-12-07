import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { fetchStockSnapshot, type Market, type StockRef } from "@/lib/stocks";

const markets: Market[] = ["A", "HK", "US"];

export async function GET(request: Request) {
  if (!(await getCurrentUser())) return jsonError("请先登录。", 401);
  const params = new URL(request.url).searchParams;
  const market = params.get("market") as Market | null;
  const code = params.get("code")?.trim() ?? "";
  const name = params.get("name")?.trim() ?? "";
  const tencentSymbol = params.get("symbol")?.trim() ?? "";
  if (!market || !markets.includes(market) || !code || !/^(sh|sz|bj|hk|us)[A-Za-z0-9.]+$/.test(tencentSymbol)) {
    return jsonError("股票参数无效。", 422);
  }
  const stock: StockRef = { market, code, name: name || code, tencentSymbol, exchange: params.get("exchange") ?? undefined };
  try {
    const snapshot = await fetchStockSnapshot(stock);
    return NextResponse.json({ snapshot }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "行情获取失败，请稍后再试。", 502);
  }
}
