import type { StockSnapshot } from "@/lib/stocks";
import type { FinancialSectorType } from "@/lib/financial-report-analysis";

export type FinancialReportContext = {
  version: 1;
  userId: string;
  stockCode: string;
  stockName: string;
  stockSnapshot: StockSnapshot;
  sectorType: FinancialSectorType;
  reports: Array<{
    year: number;
    title: string;
    announcementDate: string;
    sourceUrl: string;
    source: "official" | "upload";
    announcementId?: string;
    temporaryToken?: string;
  }>;
  createdAt: string;
};
