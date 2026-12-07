import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { jsonError } from "@/lib/http";
import { searchStocks } from "@/lib/stocks";

export async function GET(request: Request) {
  if (!(await getCurrentUser())) return jsonError("请先登录。", 401);
  const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  if (!query) return NextResponse.json({ results: [] });
  try {
    const results = await searchStocks(query);
    return NextResponse.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return jsonError("股票搜索暂时不可用，请稍后再试。", 503);
  }
}
