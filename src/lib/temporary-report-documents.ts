import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export async function clearTemporaryFinancialReports(conversationId: string, userId: string) {
  const conversation = await prisma.conversation.findFirst({
    where: { id: conversationId, userId, kind: "financial-report" },
    select: { analysis: true },
  });
  if (!conversation?.analysis || typeof conversation.analysis !== "object" || Array.isArray(conversation.analysis)) return;
  const analysis = conversation.analysis as Record<string, unknown>;
  if (!Array.isArray(analysis.reports)) return;
  const reports = analysis.reports.filter((report) => !!report && typeof report === "object" && !Array.isArray(report)) as Array<Record<string, unknown>>;
  const tokens = reports.flatMap((report) => typeof report.temporaryToken === "string" ? [report.temporaryToken] : []);
  if (!tokens.length) return;
  await prisma.temporaryReportDocument.deleteMany({ where: { ownerId: userId, conversationId, token: { in: tokens } } });
  await prisma.conversation.updateMany({
    where: { id: conversationId, userId, kind: "financial-report" },
    data: {
      analysis: {
        ...analysis,
        reports: reports.map(({ temporaryToken: _temporaryToken, ...report }) => report),
      } as Prisma.InputJsonValue,
    },
  });
}
