-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'chat',
ADD COLUMN "analysis" JSONB;
