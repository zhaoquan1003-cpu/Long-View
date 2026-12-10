import { NextResponse } from "next/server";
import { listAnnualReports } from "@/lib/annual-reports";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!(await getCurrentUser())) return jsonError("请先登录。", 401);
  const code = new URL(request.url).searchParams.get("code")?.trim() ?? "";
  if (!/^\d{6}$/.test(code)) return jsonError("请输入六位 A 股代码。", 422);

  try {
    const reports = await listAnnualReports(code);
    const cached = await prisma.annualReportDocument.findMany({
      where: { id: { in: reports.map((report) => report.announcementId) } },
      select: { id: true, status: true, textCoverage: true },
    });
    const statusById = new Map(cached.map((item) => [item.id, item]));
    return NextResponse.json({ reports: reports.map((report) => ({
      year: report.year,
      announcementId: report.announcementId,
      announcementDate: report.announcementDate,
      title: report.title,
      sourceUrl: report.sourceUrl,
      status: statusById.get(report.announcementId)?.status === "READY" ? "cached" : statusById.get(report.announcementId)?.status === "FAILED" ? "failed" : "available",
      textCoverage: statusById.get(report.announcementId)?.textCoverage ?? null,
    })) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "年报目录暂时不可用，请稍后重试。", 503);
  }
}
