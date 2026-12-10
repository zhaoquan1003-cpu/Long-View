import type { AnnualReportPage } from "@/lib/annual-reports";

export function validateUploadedAnnualReport(
  pages: AnnualReportPage[],
  expected: { stockCode: string; companyName: string; year: number },
) {
  const coverText = pages.slice(0, 5).map((page) => page.text).join("\n");
  const allText = pages.map((page) => page.text).join("\n");
  if (!allText.includes(expected.stockCode) && !coverText.includes(expected.companyName)) {
    throw new Error(`${expected.year} 年上传文件中未找到公司代码或名称，请确认公司和年报年度。`);
  }
  const year = expected.year;
  const annualReportTitle = new RegExp(`${year}\\s*(?:年\\s*年度报告|年\\s*年报|年度报告|年报|年报告)`);
  if (!annualReportTitle.test(coverText)) {
    throw new Error(`上传文件首页未能确认是 ${year} 年年报，请检查选择的年度。`);
  }
}
