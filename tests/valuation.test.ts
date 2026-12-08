import { describe, expect, it } from "vitest";
import {
  bookValuePerShareAsOf,
  createValuationHistory,
  sampleMonthEndObservations,
  sampleRawMonthlyClose,
  sharesAsOfMonthly,
  summarizeValuation,
  trailingEpsAsOf,
  valuationPercentile,
  valuationWindow,
  type HistoricalFinancialRecord,
  type MonthlyValuationPoint,
} from "../src/lib/valuation";

const available = (reportDate: string, cumulativeProfit: number | null, bps: number | null = 10, extras: Partial<HistoricalFinancialRecord> = {}): HistoricalFinancialRecord => ({
  reportDate, noticeDate: `${Number(reportDate.slice(0, 4)) + (reportDate.endsWith("12-31") ? 1 : 0)}-${reportDate.endsWith("12-31") ? "04-01" : reportDate.slice(5, 10)}`, updateDate: null,
  periodType: "quarter", basicEps: null, bps, cumulativeProfit, ...extras,
});

const nullPoint = (date: string, close: number, pe: number | null, pb: number | null): MonthlyValuationPoint => ({
  date, close, pe, pb, peReference: null, pbReference: null, peEstimated: false, pbEstimated: false,
});

describe("valuation data and math", () => {
  it("defines a stable 20-year inclusive Shanghai-date window", () => {
    expect(valuationWindow(new Date("2026-12-07T18:30:00.000Z"))).toEqual({ start: "2006-12-01", end: "2026-12-08" });
  });

  it("samples Tencent raw CLOSE (tuple field 2), bounded by date, at each month's last available row", () => {
    expect(sampleRawMonthlyClose([
      ["2006-11-30", 8, 9, 10, 7, 1],
      ["2006-12-01", 11, 12, 13, 10, 1],
      ["2006-12-29", 14, 15, 16, 13, 1],
      ["2007-01-31", 19, 20, 21, 18, 1],
      ["2007-02-28", 21, -8, 22, 20, 1],
    ], "2006-12-01", "2007-01-31")).toEqual([
      { date: "2006-12-29", close: 15 }, { date: "2007-01-31", close: 20 },
    ]);
  });

  it("keeps the last observed month-end even when the provider marks PE/PB unavailable", () => {
    expect(sampleMonthEndObservations([
      { TRADE_DATE: "2018-01-30", CLOSE_PRICE: "52", PE_TTM: "18", PB_MRQ: "4" },
      { TRADE_DATE: "2018-01-31", CLOSE_PRICE: "55.94", PE_TTM: "-1", PB_MRQ: null },
    ])).toEqual([{ date: "2018-01-31", close: 55.94, pe: -1, pb: null }]);
  });

  it("treats negative vendor valuations as authoritative gaps rather than rebuilding them", () => {
    const result = createValuationHistory({ market: "A", code: "000651", name: "格力电器" }, {
      prices: [{ date: "2024-01-31", close: 10 }, { date: "2024-02-29", close: 12 }],
      shares: [{ date: "2020-01-01", shares: 10 }],
      financials: [
        available("2022-12-31", 70), available("2023-03-31", 15, 10, { noticeDate: "2023-04-30" }),
        available("2023-12-31", 100),
      ],
      observed: [
        { date: "2024-01-31", close: 10, pe: -2, pb: 2 },
        { date: "2024-02-29", close: 12, pe: 12, pb: 2 },
      ], sources: ["test"],
    }, new Date("2026-12-08T00:00:00.000Z"));
    expect(result.points.map((point) => point.pe)).toEqual([null, 12]);
    expect(result.points[0].peEstimated).toBe(false);
  });

  it("carries only effective shares forward; future share events do not leak backwards", () => {
    expect(sharesAsOfMonthly([
      { date: "2024-06-30", close: 1 }, { date: "2024-07-31", close: 1 },
    ], [
      { date: "2024-07-01", shares: 20 }, { date: "2024-06-15", shares: 10 },
    ])).toEqual([{ date: "2024-06-30", shares: 10 }, { date: "2024-07-31", shares: 20 }]);
  });

  it("computes TTM from current YTD plus prior full year less prior YTD, including Q1", () => {
    const records = [
      available("2022-03-31", 10, 8), available("2022-12-31", 70, 9),
      available("2023-03-31", 15, 10), available("2023-12-31", 100, 11),
      available("2024-03-31", 30, 12),
    ];
    expect(trailingEpsAsOf(records, "2024-05-01", 10)).toBe(11.5); // (30+100-15)/10
  });

  it("uses only disclosed and known revisions, and never hides the latest loss", () => {
    const records = [
      available("2022-12-31", 70), available("2023-12-31", 100),
      available("2022-09-30", 60), available("2023-09-30", 80),
      available("2024-09-30", -50, 10, { noticeDate: "2024-10-30" }),
      available("2024-06-30", 40, 10, { noticeDate: "2024-08-30", updateDate: "2025-02-01" }),
    ];
    expect(trailingEpsAsOf(records, "2024-09-15", 10)).toBe(10); // Only the Q1 report is public yet; the later restatement is not known.
    expect(trailingEpsAsOf(records, "2024-10-31", 10)).toBeNull(); // Q3 TTM is -30.
  });

  it("reconciles BPS with dated split-adjusted shares and refuses unknown history", () => {
    const reports = [available("2024-03-31", 20, 12, { noticeDate: "2024-04-30" })];
    const shares = [{ date: "2023-01-01", shares: 10 }, { date: "2024-07-01", shares: 20 }];
    expect(bookValuePerShareAsOf(reports, "2024-06-30", shares)).toBe(12);
    expect(bookValuePerShareAsOf(reports, "2024-08-31", shares)).toBe(6);
    expect(bookValuePerShareAsOf(reports, "2022-01-01", shares)).toBeNull();
  });

  it("uses vendor month-end gaps as authoritative, reconstructs earlier quarters, and exposes price channels", () => {
    const financials = [
      available("2022-12-31", 70, 9), available("2023-03-31", 20, 10, { noticeDate: "2023-04-30" }),
      available("2023-06-30", 50, 10, { noticeDate: "2023-08-30" }),
      available("2023-09-30", 80, 10, { noticeDate: "2023-10-30" }),
      available("2023-12-31", 100, 10, { noticeDate: "2024-03-30" }),
      available("2024-03-31", 30, 12, { noticeDate: "2024-04-30" }),
      available("2024-06-30", 50, 12, { noticeDate: "2024-08-30" }),
      available("2024-09-30", -50, null, { noticeDate: "2024-10-30" }),
    ];
    const history = createValuationHistory({ market: "A", code: "000651", name: "格力电器" }, {
      prices: [
        { date: "2024-05-31", close: 20 }, { date: "2024-08-30", close: 60 }, { date: "2024-11-29", close: 40 },
      ],
      shares: [{ date: "2020-01-01", shares: 10 }, { date: "2024-07-01", shares: 20 }],
      financials,
      observed: [
        { date: "2024-11-29", close: 40, pe: null, pb: null },
      ],
      sources: ["test"],
    }, new Date("2026-12-08T00:00:00+08:00"));

    expect(history.points.map(({ pe, pb, peEstimated, pbEstimated }) => ({ pe, pb, peEstimated, pbEstimated }))).toEqual([
      { pe: 20 / 11, pb: 20 / 12, peEstimated: true, pbEstimated: true },
      { pe: 12, pb: 10, peEstimated: true, pbEstimated: true },
      { pe: null, pb: null, peEstimated: false, pbEstimated: false },
    ]);
    expect(history.pe?.current).toBeNull();
    expect(history.pe?.currentDate).toBe("2024-11-29");
    expect(history.pe?.estimatedCount).toBe(2);
    expect(history.pe?.observedCount).toBe(0);
    expect(history.points[0].peReference?.mean).toBeCloseTo(20 * ((20 / 11 + 12) / 2) / (20 / 11));
    expect(history.points[0].peReference?.lower2).toBeNull(); // σ makes the lower band non-positive.
    expect(history.warnings.join(" ")).toContain("留空");
    expect(history.caveat).toContain("非滚动");
  });

  it("summarizes only positive multiples, marks non-positive lower bands absent, and ranks ties by midrank", () => {
    const result = summarizeValuation([
      nullPoint("2024-01-31", 10, 1, 1), nullPoint("2024-02-29", 20, 3, 2), nullPoint("2024-03-29", 30, null, null),
    ], "pe");
    expect(result?.mean).toBe(2);
    expect(result?.standardDeviation).toBe(1);
    expect(result?.lower1).toBe(1);
    expect(result?.lower2).toBeNull();
    expect(result?.current).toBeNull();
    expect(valuationPercentile([1, 1, 2], 1)).toBe(25);
    expect(valuationPercentile([4, 4, 4], 4)).toBe(50);
    expect(valuationPercentile([1, 2, 3], 3)).toBe(100);
  });
});
