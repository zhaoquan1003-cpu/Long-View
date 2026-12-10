import { describe, expect, it } from "vitest";
import {
  createFinancialReportAnalysisPlan,
  createFinalReportPrompt,
  replaceReportPassPlaceholders,
  type ReportDocument,
} from "../src/lib/financial-report-analysis";

function report(year: number, pages: ReportDocument["pages"]): ReportDocument {
  return {
    year,
    title: `${year} 年度报告`,
    announcementDate: `${year + 1}-04-01`,
    sourceUrl: `https://static.cninfo.com.cn/${year}.pdf`,
    pages,
  };
}

describe("financial report analysis plan", () => {
  it("creates year-ordered structure and detail passes while preserving sources and PDF page references", () => {
    const plan = createFinancialReportAnalysisPlan([
      report(2025, [
        { page: 10, text: "审计报告\n本页为标准无保留意见。" },
        { page: 70, text: "合并资产负债表\n应收账款金额 100 元。" },
      ]),
      report(2024, [{ page: 8, text: "目录\n审计报告 50 页\n财务报表 60 页" }]),
    ], "general");

    expect(plan.sourceReports.map(({ year }) => year)).toEqual([2024, 2025]);
    expect(plan.annualPasses.map(({ year, kind }) => `${year}:${kind}`)).toEqual(["2024:detail", "2025:detail"]);
    expect(plan.annualPasses.find((pass) => pass.year === 2025 && pass.kind === "detail")?.pageNumbers).toEqual([10, 70]);
    expect(plan.annualPasses.find((pass) => pass.year === 2025 && pass.kind === "detail")?.userContent).toContain("2025 年报 PDF 第 70 页");
    expect(plan.annualPasses.find((pass) => pass.year === 2024)?.userContent).toContain("目录：PDF 第 8 页");
    expect(plan.annualPasses.find((pass) => pass.year === 2025)?.userContent).toContain("来源 URL：https://static.cninfo.com.cn/2025.pdf");
  });

  it("splits long annual reports into bounded chunks without dropping text and keeps page labels", () => {
    const pageA = "甲".repeat(15_000);
    const pageB = "乙".repeat(16_000);
    const plan = createFinancialReportAnalysisPlan([report(2024, [
      { page: 1, text: pageA },
      { page: 2, text: pageB },
    ])], "general");
    const details = plan.annualPasses.filter((pass) => pass.kind === "detail");
    const contents = details.map((pass) => pass.userContent);

    expect(details.length).toBeGreaterThan(1);
    expect(details.every((pass) => pass.userContent.length < 14_300)).toBe(true);
    expect(contents.join("").match(/甲/g)?.length).toBe(pageA.length);
    expect(contents.join("").match(/乙/g)?.length).toBe(pageB.length);
    expect(contents.join("\n")).toContain("2024 年报 PDF 第 1 页");
    expect(contents.join("\n")).toContain("2024 年报 PDF 第 2 页");
    expect(details.every((pass) => pass.index >= 1 && pass.count === details.length)).toBe(true);
  });

  it("preserves financial-sector-specific definitions in the final report prompt", () => {
    const bankPrompt = createFinalReportPrompt("bank");
    const insurancePrompt = createFinalReportPrompt("insurance");
    const generalPrompt = createFinalReportPrompt("general");

    expect(bankPrompt).toContain("银行的吸收存款、发放贷款属于核心经营活动");
    expect(bankPrompt).toContain("不得套用一般企业的有息负债率");
    expect(insurancePrompt).toContain("准备金假设");
    expect(generalPrompt).toContain("供应商信用、客户回款、存货周转");
    expect(bankPrompt).toContain("只是风险线索，不等同于造假");
    expect(bankPrompt).toContain("经营结果变化与股价涨跌分开");
    expect(bankPrompt).toContain("年报年度、PDF 页码");
  });

  it("requires sources, pages, unique years, and at least one document", () => {
    expect(() => createFinancialReportAnalysisPlan([], "general")).toThrow("至少需要一份");
    expect(() => createFinancialReportAnalysisPlan([report(2024, [])], "general")).toThrow("没有可读取");
    expect(() => createFinancialReportAnalysisPlan([report(2024, [{ page: 0, text: "内容" }])], "general")).toThrow("页码无效");
    expect(() => createFinancialReportAnalysisPlan([report(2024, [{ page: 1, text: "内容" }]), report(2024, [{ page: 2, text: "内容" }])], "general")).toThrow("同一年度");
    expect(() => createFinancialReportAnalysisPlan([report(2024, [{ page: 1, text: "内容" }])], "general", { maxChunkChars: 9_000 })).toThrow("分块大小");
  });

  it("replaces final-pass placeholders with the actual stock context and annual analyses", () => {
    const plan = createFinancialReportAnalysisPlan([report(2024, [{ page: 1, text: "内容" }])], "general");
    const content = replaceReportPassPlaceholders(plan.finalPass, {
      stockContext: "贵州茅台行情快照",
      annualAnalyses: "2024 年报 PDF 第 1 页：审计意见正常",
    });

    expect(content).toContain("贵州茅台行情快照");
    expect(content).toContain("2024 年报 PDF 第 1 页：审计意见正常");
    expect(content).not.toContain("{{STOCK_CONTEXT}}");
    expect(content).not.toContain("{{ANNUAL_ANALYSES}}");
  });
});
