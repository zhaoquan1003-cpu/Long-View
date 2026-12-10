import { describe, expect, it, vi } from "vitest";
import {
  AnnualReportError,
  downloadAnnualReport,
  extractAnnualReportPdf,
  listAnnualReports,
  type AnnualReport,
  type AnnualReportFetch,
} from "../src/lib/annual-reports";

const STOCK_DIRECTORY = { stockList: [
  { code: "600519", category: "A股", orgId: "gssh0600519", zwjc: "贵州茅台" },
  { code: "000001", category: "A股", orgId: "gssz0000001", zwjc: "平安银行" },
] };

const report = (overrides: Partial<AnnualReport> = {}): AnnualReport => ({
  stockCode: "600519",
  companyName: "贵州茅台",
  year: 2024,
  announcementId: "1222993920",
  announcementDate: "2025-04-03",
  title: "贵州茅台2024年年度报告",
  sourceUrl: "https://static.cninfo.com.cn/finalpage/2025-04-03/1222993920.PDF",
  fileName: "600519-2024-annual-report.pdf",
  ...overrides,
});

function pdfString(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function createTextPdf(textPages: string[], encrypted = false) {
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  const pageRefs = textPages.map((_, index) => `${3 + index} 0 R`).join(" ");
  objects[2] = `<< /Type /Pages /Kids [${pageRefs}] /Count ${textPages.length} >>`;
  textPages.forEach((text, index) => {
    const pageId = 3 + index;
    const contentId = 3 + textPages.length + index;
    const stream = `BT /F1 11 Tf 48 740 Td (${pdfString(text)}) Tj ET`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${3 + textPages.length * 2} 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${new TextEncoder().encode(stream).byteLength} >>\nstream\n${stream}\nendstream`;
  });
  const fontId = 3 + textPages.length * 2;
  objects[fontId] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = new TextEncoder().encode(pdf).byteLength;
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = new TextEncoder().encode(pdf).byteLength;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length} /Root 1 0 R${encrypted ? " /Encrypt << /Filter /Standard >>" : ""} >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

function announcement(overrides: Record<string, unknown> = {}) {
  return {
    secCode: "600519",
    secName: "贵州茅台",
    orgId: "gssh060519",
    announcementId: "1222993920",
    announcementTitle: "贵州茅台2024年年度报告",
    announcementTime: Date.parse("2025-04-03T00:00:00Z"),
    adjunctUrl: "finalpage/2025-04-03/1222993920.PDF",
    adjunctType: "PDF",
    columnId: "250401||251302",
    ...overrides,
  };
}

function cninfoFetcher(rows: unknown[], expectedCode = "600519") {
  const calls: URL[] = [];
  const callsData: Array<Record<string, string>> = [];
  const fetcher: AnnualReportFetch = vi.fn(async (input, init) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.pathname.endsWith("szse_stock.json")) return Response.json(STOCK_DIRECTORY);
    const body = new URLSearchParams(String(init?.body ?? ""));
    callsData.push(Object.fromEntries(body.entries()));
    if (url.pathname.endsWith("hisAnnouncement/query") && url.search) throw new Error("CNINFO expects announcement parameters in the form body");
    const stockParam = body.get("stock") ?? "";
    if (!stockParam.startsWith(expectedCode)) throw new Error(`Unexpected stock parameter ${stockParam}`);
    return Response.json({ announcements: rows });
  });
  return { fetcher, calls, callsData };
}

describe("A-share annual report adapter", () => {
  it("only lists the latest complete Chinese annual reports for the selected stock", async () => {
    const rows = [
      announcement({ announcementId: "1222993909", announcementTitle: "贵州茅台2024年年度报告摘要", adjunctUrl: "finalpage/2025-04-03/1222993909.PDF" }),
      announcement({ announcementId: "1222993908", announcementTitle: "贵州茅台2024年年度报告（英文版）", adjunctUrl: "finalpage/2025-04-03/1222993908.PDF" }),
      announcement({ secCode: "000001", secName: "平安银行", announcementId: "1222993907", announcementTitle: "平安银行2024年年度报告", adjunctUrl: "finalpage/2025-04-03/1222993907.PDF" }),
      announcement({ announcementId: "1222993920", announcementTitle: "贵州茅台2024年年度报告（修订版）" }),
      announcement({ announcementId: "1222993910", announcementTitle: "贵州茅台2024年年度报告", adjunctUrl: "https://evil.example/report.pdf" }),
      announcement({ announcementId: "1222993901", announcementTitle: "贵州茅台2024年年度报告", adjunctUrl: "finalpage/2025-04-03/1222993901.PDF", adjunctType: "HTML" }),
      announcement({ announcementId: "1222993911", announcementTitle: "贵州茅台2024年年度报告", announcementTime: Date.parse("2025-04-04T00:00:00Z"), adjunctUrl: "finalpage/2025-04-04/1222993911.PDF" }),
      announcement({ announcementId: "1222993900", announcementTitle: "贵州茅台2023年年度报告", announcementTime: Date.parse("2024-04-03T00:00:00Z"), adjunctUrl: "finalpage/2024-04-03/1222993900.PDF" }),
      announcement({ announcementId: "1222993899", announcementTitle: "贵州茅台2022年年度报告", announcementTime: Date.parse("2023-04-03T00:00:00Z"), adjunctUrl: "finalpage/2023-04-03/1222993899.PDF" }),
      announcement({ announcementId: "1222993898", announcementTitle: "贵州茅台2021年年度报告", announcementTime: Date.parse("2022-04-03T00:00:00Z"), adjunctUrl: "finalpage/2022-04-03/1222993898.PDF" }),
    ];
    const { fetcher, calls, callsData } = cninfoFetcher(rows);
    const result = await listAnnualReports("600519", fetcher, new Date("2026-12-10T00:00:00Z"));

    expect(result.map((item) => item.year)).toEqual([2024, 2023, 2022]);
    expect(result[0]).toMatchObject({
      stockCode: "600519",
      companyName: "贵州茅台",
      announcementId: "1222993911",
      announcementDate: "2025-04-04",
      sourceUrl: "https://static.cninfo.com.cn/finalpage/2025-04-04/1222993911.PDF",
    });
    expect(calls).toHaveLength(2);
    expect(calls[1].searchParams.get("category")).toBeNull();
    expect(callsData[0].category).toBe("category_ndbg_szsh");
    expect(callsData[0].stock).toBe("600519,gssh0600519");
  });

  it("rejects invalid stock codes and turns source failures into a typed error", async () => {
    await expect(listAnnualReports("600519;https://evil.example")).rejects.toMatchObject({ code: "INVALID_CODE" });
    const failingFetch: AnnualReportFetch = vi.fn(async () => new Response("upstream failed", { status: 503 }));
    await expect(listAnnualReports("600519", failingFetch)).rejects.toMatchObject({ code: "SOURCE_UNAVAILABLE" });
  });
});

describe("annual report download and PDF extraction", () => {
  it("allows only the CNINFO static report path and checks that downloads are actual PDFs", async () => {
    const fetcher: AnnualReportFetch = vi.fn(async () => new Response("<html>blocked</html>", { headers: { "Content-Type": "application/pdf" } }));
    await expect(downloadAnnualReport(report({ sourceUrl: "https://evil.example/report.pdf" }), fetcher)).rejects.toMatchObject({ code: "INVALID_REPORT_URL" });
    await expect(downloadAnnualReport(report(), fetcher)).rejects.toMatchObject({ code: "INVALID_PDF" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("extracts each PDF page with page references and reports text coverage", async () => {
    const content = (page: number) => `${"Annual report financial facts. Operating cash flow, net income, receivables, inventory, liabilities, and audit disclosure. ".repeat(10)} Page ${page}.`;
    const parsed = await extractAnnualReportPdf(createTextPdf([content(1), content(2), content(3)]));
    expect(parsed).toMatchObject({ pageCount: 3, textPageCount: 3, textCoverage: 1 });
    expect(parsed.characterCount).toBeGreaterThan(250);
    expect(parsed.pages).toHaveLength(3);
    expect(parsed.pages[1]).toMatchObject({ pageNumber: 2 });
    expect(parsed.fullText).toContain("【PDF 第 2 页】");
    expect(parsed.fullText).toContain("financial facts.");
  });

  it("reports scan-only, encrypted, truncated and oversized PDFs separately", async () => {
    await expect(extractAnnualReportPdf(createTextPdf(["" , "", ""]))).rejects.toMatchObject({ code: "SCANNED_PDF" });
    await expect(extractAnnualReportPdf(createTextPdf(["Annual report. ".repeat(40), "Annual report. ".repeat(40), "Annual report. ".repeat(40)], true))).rejects.toMatchObject({ code: "ENCRYPTED_PDF" });
    await expect(extractAnnualReportPdf(new TextEncoder().encode("%PDF-1.4 broken"))).rejects.toBeInstanceOf(AnnualReportError);
    await expect(extractAnnualReportPdf(new Uint8Array(20 * 1024 * 1024 + 1))).rejects.toMatchObject({ code: "FILE_TOO_LARGE" });
  });

  it("enforces a page limit before extracting page content", async () => {
    await expect(extractAnnualReportPdf(createTextPdf(["A".repeat(250), "B".repeat(250), "C".repeat(250)]), { maxPages: 2 }))
      .rejects.toMatchObject({ code: "TOO_MANY_PAGES" });
  });
});
