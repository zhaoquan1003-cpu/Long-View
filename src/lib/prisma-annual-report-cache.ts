import type { AnnualReportDocument, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { AnnualReport } from "@/lib/annual-reports";
import type { AnnualReportCacheStore, CachedAnnualReport } from "@/lib/annual-report-cache";

type AnnualReportDb = Pick<PrismaClient, "annualReportDocument" | "$transaction">;

function mapRecord(row: AnnualReportDocument | null): CachedAnnualReport | null {
  if (!row) return null;
  const pages = Array.isArray(row.pages) ? row.pages : [];
  return {
    ...row,
    pages: pages.flatMap((value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return [];
      const page = value as Record<string, unknown>;
      if (!Number.isInteger(page.pageNumber) || typeof page.text !== "string") return [];
      return [{ pageNumber: Number(page.pageNumber), text: page.text }];
    }),
  };
}

export function createPrismaAnnualReportCache(db: AnnualReportDb = prisma): AnnualReportCacheStore {
  return {
    async find(announcementId) {
      return mapRecord(await db.annualReportDocument.findUnique({ where: { id: announcementId } }));
    },
    async claim(report: AnnualReport, staleBefore) {
      return db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(42123, hashtext(${report.announcementId}))`;
        const current = await tx.annualReportDocument.findUnique({ where: { id: report.announcementId }, select: { status: true, updatedAt: true } });
        if (current?.status === "READY" || current?.status === "FAILED") return false;
        if (current?.status === "PROCESSING" && current.updatedAt > staleBefore) return false;
        await tx.annualReportDocument.upsert({
          where: { id: report.announcementId },
          create: {
            id: report.announcementId,
            stockCode: report.stockCode,
            companyName: report.companyName,
            year: report.year,
            announcementDate: report.announcementDate,
            title: report.title,
            sourceUrl: report.sourceUrl,
            sourceVersion: report.announcementId,
            pages: [],
            status: "PROCESSING",
            error: null,
          },
          update: {
            stockCode: report.stockCode,
            companyName: report.companyName,
            year: report.year,
            announcementDate: report.announcementDate,
            title: report.title,
            sourceUrl: report.sourceUrl,
            sourceVersion: report.announcementId,
            pages: [],
            status: "PROCESSING",
            error: null,
          },
        });
        return true;
      });
    },
    async complete(report, pages, coverage) {
      await db.annualReportDocument.update({
        where: { id: report.announcementId },
        data: {
          pages: pages as unknown as object,
          ...coverage,
          status: "READY",
          error: null,
        },
      });
    },
    async fail(announcementId, message) {
      await db.annualReportDocument.updateMany({
        where: { id: announcementId, status: "PROCESSING" },
        data: { status: "FAILED", error: message, pages: [] },
      });
    },
    async release(announcementId) {
      await db.annualReportDocument.deleteMany({ where: { id: announcementId, status: "PROCESSING" } });
    },
  };
}

export const prismaAnnualReportCache = createPrismaAnnualReportCache();
