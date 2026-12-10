import { describe, expect, it, vi } from "vitest";
import { loadCachedAnnualReport, type AnnualReportCacheStore, type CachedAnnualReport } from "@/lib/annual-report-cache";
import { AnnualReportError, type AnnualReport, type AnnualReportPage } from "../src/lib/annual-reports";

const report = (announcementId = "1222993920", year = 2024): AnnualReport => ({
  stockCode: "600519",
  companyName: "贵州茅台",
  year,
  announcementId,
  announcementDate: "2025-04-03",
  title: `贵州茅台${year}年年度报告`,
  sourceUrl: `https://static.cninfo.com.cn/finalpage/2025-04-03/${announcementId}.PDF`,
  fileName: `${year}-annual-report.pdf`,
});

function createMemoryStore() {
  const records = new Map<string, CachedAnnualReport>();
  const claims = new Set<string>();
  const store: AnnualReportCacheStore = {
    async find(id) { return records.get(id) ?? null; },
    async claim(item, staleBefore) {
      const existing = records.get(item.announcementId);
      if (existing?.status === "READY" || existing?.status === "FAILED") return false;
      if (claims.has(item.announcementId) && existing && existing.updatedAt > staleBefore) return false;
      claims.add(item.announcementId);
      records.set(item.announcementId, {
        id: item.announcementId, stockCode: item.stockCode, companyName: item.companyName,
        year: item.year, announcementDate: item.announcementDate, title: item.title,
        sourceUrl: item.sourceUrl, pages: [], pageCount: 0, textPageCount: 0, textCoverage: 0, status: "PROCESSING", error: null, updatedAt: new Date(),
      });
      return true;
    },
    async complete(item, pages, coverage) {
      const previous = records.get(item.announcementId);
      if (!previous) throw new Error("report was not claimed");
      records.set(item.announcementId, { ...previous, pages, ...coverage, status: "READY", error: null, updatedAt: new Date() });
    },
    async fail(id, message) {
      const previous = records.get(id);
      if (previous) records.set(id, { ...previous, pages: [], status: "FAILED", error: message, updatedAt: new Date() });
    },
    async release(id) {
      const previous = records.get(id);
      if (previous?.status === "PROCESSING") records.delete(id);
    },
  };
  return { store, records };
}

describe("shared annual report cache", () => {
  it("downloads once when concurrent requests ask for the same announcement", async () => {
    const { store } = createMemoryStore();
    const download = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return new Uint8Array([1, 2, 3]);
    });
    const pages: AnnualReportPage[] = [{ pageNumber: 1, text: "全文年报内容" }];
    const extract = vi.fn(async () => ({ pages, pageCount: 1, textPageCount: 1, textCoverage: 1 }));
    const options = { download, extract, attempts: 30, waitMs: 2 };
    const [first, second] = await Promise.all([
      loadCachedAnnualReport(report(), store, options),
      loadCachedAnnualReport(report(), store, options),
    ]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(first.pages).toEqual([{ page: 1, text: "全文年报内容" }]);
    expect(second).toEqual(first);
    await loadCachedAnnualReport(report(), store, options);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("keeps revised announcement versions separate", async () => {
    const { store, records } = createMemoryStore();
    const download = vi.fn(async () => new Uint8Array([1]));
    const extract = vi.fn(async () => ({ pages: [{ pageNumber: 1, text: "版次" }], pageCount: 1, textPageCount: 1, textCoverage: 1 }));
    await loadCachedAnnualReport(report("1222993920"), store, { download, extract });
    await loadCachedAnnualReport(report("1223000000"), store, { download, extract });
    expect(download).toHaveBeenCalledTimes(2);
    expect(records.size).toBe(2);
  });

  it("remembers failed downloads and requires a user-provided replacement", async () => {
    const { store, records } = createMemoryStore();
    const download = vi.fn(async () => { throw new Error("download failed"); });
    await expect(loadCachedAnnualReport(report(), store, { download, attempts: 1 })).rejects.toThrow("download failed");
    await expect(loadCachedAnnualReport(report(), store, { download, attempts: 1 })).rejects.toThrow("download failed");
    expect(download).toHaveBeenCalledTimes(1);
    expect(records.get("1222993920")?.status).toBe("FAILED");
  });

  it("releases a transient source failure so a later request can retry the download", async () => {
    const { store, records } = createMemoryStore();
    const download = vi.fn().mockRejectedValueOnce(new AnnualReportError("DOWNLOAD_FAILED", "network unavailable")).mockResolvedValue(new Uint8Array([1]));
    const extract = vi.fn(async () => ({ pages: [{ pageNumber: 1, text: "retry" }], pageCount: 1, textPageCount: 1, textCoverage: 1 }));
    await expect(loadCachedAnnualReport(report(), store, { download, extract, attempts: 1 })).rejects.toThrow("network unavailable");
    expect(records.has("1222993920")).toBe(false);
    await expect(loadCachedAnnualReport(report(), store, { download, extract, attempts: 1 })).resolves.toMatchObject({ year: 2024 });
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("rejects partial-text coverage instead of caching an incomplete annual report", async () => {
    const { store, records } = createMemoryStore();
    const download = vi.fn(async () => new Uint8Array([1]));
    const extract = vi.fn(async () => ({
      pages: [{ pageNumber: 1, text: "第一页" }, { pageNumber: 2, text: "" }],
      pageCount: 2, textPageCount: 1, textCoverage: 0.5,
    }));
    await expect(loadCachedAnnualReport(report(), store, { download, extract, attempts: 1 })).rejects.toThrow(/覆盖率仅 50%/);
    expect(records.get("1222993920")?.status).toBe("FAILED");
    expect(records.get("1222993920")?.pages).toEqual([]);
  });
});
