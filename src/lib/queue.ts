import type { Queue } from "bullmq";
import { prisma } from "@/lib/prisma";

export const GLOBAL_CONCURRENCY = 3;
export type GenerationJob = { generationId: string };

export async function restoreWaiting() {
  await prisma.$executeRaw`
    UPDATE "OutboxEvent" AS event SET "dispatchedAt" = NULL
    FROM "Generation" AS job WHERE event."generationId" = job.id
    AND job.status = 'QUEUED' AND event."dispatchedAt" IS NOT NULL`;
}

export async function dispatchOutbox(queue: Queue<GenerationJob>) {
  await prisma.$transaction(async (tx) => {
    const [dispatcher] = await tx.$queryRaw<Array<{ acquired: boolean }>>`SELECT pg_try_advisory_xact_lock(42012, 2) AS acquired`;
    if (!dispatcher.acquired) return;
    const rows = await tx.outboxEvent.findMany({ where: { dispatchedAt: null }, orderBy: { sequence: "asc" }, take: 64, select: { id: true, generationId: true } });
    if (!rows.length) return;
    const waiting = await tx.generation.findMany({ where: { id: { in: rows.map((row) => row.generationId) }, status: "QUEUED" }, orderBy: { queueSequence: "asc" }, select: { id: true } });
    if (waiting.length) {
      await queue.addBulk(waiting.map(({ id }) => ({ name: "generate", data: { generationId: id }, opts: { jobId: id } })));
    }
    await tx.outboxEvent.updateMany({ where: { id: { in: rows.map((row) => row.id) } }, data: { dispatchedAt: new Date() } });
  }, { timeout: 8000 });
}
