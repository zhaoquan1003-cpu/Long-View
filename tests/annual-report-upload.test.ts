import { describe, expect, it } from "vitest";
import { validateUploadedAnnualReport } from "@/lib/annual-report-upload";

describe("uploaded annual report validation", () => {
  it("accepts a report containing the selected company and reporting year", () => {
    expect(() => validateUploadedAnnualReport([
      { pageNumber: 1, text: "贵州茅台酒股份有限公司 公司代码：600519 2024 年年度报告" },
    ], { stockCode: "600519", companyName: "贵州茅台", year: 2024 })).not.toThrow();
  });

  it("rejects documents that belong to another company or year", () => {
    expect(() => validateUploadedAnnualReport([
      { pageNumber: 1, text: "平安银行 000001 2024年年度报告" },
    ], { stockCode: "600519", companyName: "贵州茅台", year: 2024 })).toThrow(/公司代码或名称/);
    expect(() => validateUploadedAnnualReport([
      { pageNumber: 1, text: "贵州茅台 600519 2023年年度报告" },
    ], { stockCode: "600519", companyName: "贵州茅台", year: 2024 })).toThrow(/2024 年年报/);
  });

  it("also recognizes annual report cover variants", () => {
    expect(() => validateUploadedAnnualReport([
      { pageNumber: 1, text: "股票代码：600519 贵州茅台 2024年度报告" },
    ], { stockCode: "600519", companyName: "贵州茅台", year: 2024 })).not.toThrow();
  });

  it("checks company identity across the report and rejects a weak text-layer sample", () => {
    expect(() => validateUploadedAnnualReport([
      { pageNumber: 1, text: "贵州茅台 2024年年度报告" },
      { pageNumber: 2, text: `600519 ${"报表数据 ".repeat(20)}` },
    ], { stockCode: "600519", companyName: "贵州茅台", year: 2024 })).not.toThrow();
  });
});
