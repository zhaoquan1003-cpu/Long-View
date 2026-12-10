CREATE TABLE "AnnualReportDocument" (
    "id" TEXT NOT NULL,
    "stockCode" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "announcementDate" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "pages" JSONB NOT NULL,
    "pageCount" INTEGER NOT NULL DEFAULT 0,
    "textPageCount" INTEGER NOT NULL DEFAULT 0,
    "textCoverage" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "sourceVersion" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AnnualReportDocument_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AnnualReportDocument_stockCode_year_idx" ON "AnnualReportDocument"("stockCode", "year");

CREATE TABLE "TemporaryReportDocument" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "conversationId" TEXT,
    "pages" JSONB NOT NULL,
    "pageCount" INTEGER NOT NULL,
    "textPageCount" INTEGER NOT NULL,
    "textCoverage" DOUBLE PRECISION NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TemporaryReportDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TemporaryReportDocument_token_key" ON "TemporaryReportDocument"("token");
CREATE INDEX "TemporaryReportDocument_expiresAt_idx" ON "TemporaryReportDocument"("expiresAt");
ALTER TABLE "TemporaryReportDocument" ADD CONSTRAINT "TemporaryReportDocument_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TemporaryReportDocument" ADD CONSTRAINT "TemporaryReportDocument_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
