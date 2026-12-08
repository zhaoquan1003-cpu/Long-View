import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearValuationHistoryCacheForTests,
  fetchValuationHistory,
  isValidValuationStock,
  parseSinaTotalShares,
} from "../src/lib/valuation-sources";
import { sampleMonthEndObservations } from "../src/lib/valuation";

const stock = { market: "A" as const, code: "000651", name: "格力电器", tencentSymbol: "sz000651" };
const now = new Date("2026-12-08T04:00:00.000Z");

afterEach(() => {
  clearValuationHistoryCacheForTests();
  vi.unstubAllGlobals();
});

describe("valuation source adapters", () => {
  it("maps Sina total-share history from 万股, deduplicates duplicate chart nodes and sorts", () => {
    const html = `<set value='560140.5741' hoverText='2026-06-30'/>
      <set hoverText="2007-03-29" value="8054.1000"/>
      <set value="560140.5741" hoverText="2026-06-30"/>`;
    expect(parseSinaTotalShares(html)).toEqual([
      { date: "2007-03-29", shares: 80_541_000 },
      { date: "2026-06-30", shares: 5_601_405_741 },
    ]);
  });

  it("validates market identifiers against the code and never accepts an external URL", () => {
    expect(isValidValuationStock(stock)).toBe(true);
    expect(isValidValuationStock({ ...stock, tencentSymbol: "sz000002" })).toBe(false);
    expect(isValidValuationStock({ market: "A", code: "000651&x=1", name: "x", tencentSymbol: "sz000651" })).toBe(false);
    expect(isValidValuationStock({ market: "HK", code: "00700", name: "腾讯", tencentSymbol: "hk00700" })).toBe(true);
    expect(isValidValuationStock({ market: "US", code: "BRK.B", name: "Berkshire", tencentSymbol: "usBRK.B" })).toBe(true);
  });

  it("preserves negative source multiples as authoritative gaps instead of rebuilding them", async () => {
    const rawRows = [
      { TRADE_DATE: "2026-12-07", CLOSE_PRICE: 37, PE_TTM: -1, PB_MRQ: 3 },
    ];
    expect(sampleMonthEndObservations(rawRows)).toEqual([{ date: "2026-12-07", close: 37, pe: -1, pb: 3 }]);

    const mockedFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.hostname === "web.ifzq.gtimg.cn") return Response.json({ code: 0, data: { sz000651: { month: [
        ["2026-12-07", "36", "37", "38", "35", "10"],
      ] } } });
      if (url.hostname === "vip.stock.finance.sina.com.cn") {
        return new Response(`<set value='8054.1' hoverText='2007-03-29'/>`);
      }
      const reportName = url.searchParams.get("reportName");
      if (reportName === "RPT_LICO_FN_CPD") return Response.json({ success: true, result: { count: 1, pages: 1, data: [
        { REPORTDATE: "2026-09-30", NOTICE_DATE: "2026-10-30", UPDATE_DATE: null, QDATE: "2026Q3", BASIC_EPS: "1.25", BPS: "12.50", PARENT_NETPROFIT: "1000000000" },
      ] } });
      return Response.json({ success: true, result: { count: 1, pages: 1, data: rawRows } });
    });
    vi.stubGlobal("fetch", mockedFetch);
    const result = await fetchValuationHistory(stock, now);
    expect(result.points.at(-1)).toMatchObject({ pe: null, pb: 3, peEstimated: false, pbEstimated: false });
  });

  it("reads CLOSE (tuple index 2), paginates through the latest observed date and deduplicates concurrent cache misses", async () => {
    const requested: URL[] = [];
    const mockedFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      requested.push(url);
      if (url.hostname === "web.ifzq.gtimg.cn") {
        return Response.json({ code: 0, data: { sz000651: { month: [
          ["2006-12-29", "11.30", "11.87", "12.50", "10.21", "100"],
          ["2026-12-07", "36.00", "37.00", "38.00", "35.00", "200"],
        ] } } });
      }
      if (url.hostname === "vip.stock.finance.sina.com.cn") {
        return new Response(`<set value='8054.1' hoverText='2007-03-29'/>`, { headers: { "Content-Type": "text/html; charset=gbk" } });
      }
      const reportName = url.searchParams.get("reportName");
      const page = Number(url.searchParams.get("pageNumber"));
      if (reportName === "RPT_LICO_FN_CPD") {
        return Response.json({ success: true, result: { count: 1, pages: 1, data: [{
          REPORTDATE: "2026-09-30", NOTICE_DATE: "2026-10-30", UPDATE_DATE: null,
          QDATE: "2026Q3", BASIC_EPS: "1.25", BPS: "12.50", PARENT_NETPROFIT: "1000000000",
        }] } });
      }
      if (reportName === "RPT_VALUEANALYSIS_DET") {
        if (page === 1) return Response.json({ success: true, result: { count: 1001, pages: 2, data: Array.from({ length: 1000 }, () => ({
          TRADE_DATE: "2020-01-02", CLOSE_PRICE: 30, PE_TTM: 12, PB_MRQ: 2,
        })) } });
        return Response.json({ success: true, result: { count: 1001, pages: 2, data: [
          { TRADE_DATE: "2026-12-07", CLOSE_PRICE: 37, PE_TTM: -1, PB_MRQ: 3 },
        ] } });
      }
      throw new Error(`Unexpected source: ${url.hostname}`);
    });
    vi.stubGlobal("fetch", mockedFetch);

    const [first, second] = await Promise.all([
      fetchValuationHistory(stock, now),
      fetchValuationHistory(stock, now),
    ]);

    expect(first).toEqual(second);
    expect(first.points[0]).toMatchObject({ date: "2006-12-29", close: 11.87 });
    expect(first.points.at(-1)).toMatchObject({ date: "2026-12-07", close: 37, pe: null, pb: 3, peEstimated: false });
    expect(first.sources).toContain("东方财富历史估值");
    expect(requested.filter((url) => url.searchParams.get("reportName") === "RPT_VALUEANALYSIS_DET")).toHaveLength(2);
    expect(mockedFetch).toHaveBeenCalledTimes(5);
  });

  it("returns unavailable for supported syntax in HK/US without making source requests", async () => {
    const mockedFetch = vi.fn();
    vi.stubGlobal("fetch", mockedFetch);
    const result = await fetchValuationHistory({ market: "HK", code: "00700", name: "腾讯", tencentSymbol: "hk00700" }, now);
    expect(result.available).toBe(false);
    expect(result.warnings).toContain("20年PE/PB估值历史暂不支持港股和美股。");
    expect(mockedFetch).not.toHaveBeenCalled();
  });
});
