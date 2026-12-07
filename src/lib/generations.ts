import { randomUUID } from "node:crypto";
import type { GenerationStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { queueTtlMilliseconds } from "@/lib/time";

export type Submission = { userId: string; conversationId: string; content: string; model: string; idempotencyKey: string };

export async function expireWaiting(now = new Date()) {
  return prisma.generation.updateMany({
    where: { status: "QUEUED", queuedAt: { lte: new Date(now.getTime() - queueTtlMilliseconds()) } },
    data: { status: "EXPIRED", finishedAt: now, error: "排队已超时，请重新发送。" },
  });
}

export async function submitGeneration({ userId, conversationId, content, model, idempotencyKey }: Submission) {
  return prisma.$transaction(async (tx) => {
    const [conversation] = await tx.$queryRaw<Array<{ id: string; title: string }>>`
      SELECT id, title FROM "Conversation" WHERE id = ${conversationId} AND "userId" = ${userId} FOR UPDATE`;
    if (!conversation) return { code: 404, payload: { error: "对话不存在。" } };

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(42012, 1)`;
    const prior = await tx.generation.findUnique({ where: { userId_idempotencyKey: { userId, idempotencyKey } }, include: { userMessage: { select: { content: true } } } });
    if (prior) {
      if (prior.conversationId !== conversationId || prior.model !== model || prior.userMessage.content !== content) {
        return { code: 409, payload: { error: "这个请求标识已经用于另一条消息。" } };
      }
      return { code: 200, payload: { generationId: prior.id, conversationId, assistantId: prior.assistantId, status: prior.status } };
    }
    const option = await tx.modelOption.findUnique({ where: { modelId: model }, select: { enabled: true } });
    if (!option?.enabled) return { code: 422, payload: { error: "所选模型当前不可用。" } };

    await tx.generation.updateMany({ where: { userId, status: "QUEUED", queuedAt: { lte: new Date(Date.now() - queueTtlMilliseconds()) } }, data: { status: "EXPIRED", finishedAt: new Date(), error: "排队已超时，请重新发送。" } });
    const active = await tx.generation.findFirst({ where: { userId, status: { in: ["QUEUED", "RUNNING"] } }, select: { id: true, conversationId: true } });
    if (active) return { code: 409, payload: { error: "请先完成或取消当前任务。", activeGenerationId: active.id, conversationId: active.conversationId } };

    const isFirst = conversation.title === "新对话" && !(await tx.message.findFirst({ where: { conversationId }, select: { id: true } }));
    const userMessage = await tx.message.create({ data: { role: "USER", content, conversationId } });
    const assistant = await tx.message.create({ data: { role: "ASSISTANT", content: "", conversationId } });
    const generation = await tx.generation.create({ data: {
      id: randomUUID(), userId, conversationId, model, idempotencyKey, userMessageId: userMessage.id, assistantId: assistant.id,
    } });
    await tx.outboxEvent.create({ data: { generationId: generation.id } });
    await tx.conversation.update({ where: { id: conversationId }, data: {
      model, ...(isFirst ? { title: Array.from(content.replace(/\s+/g, " ")).slice(0, 28).join("") } : {}), updatedAt: new Date(),
    } });
    const position = await tx.generation.count({ where: { status: "QUEUED", queueSequence: { lte: generation.queueSequence } } });
    return { code: 202, payload: { generationId: generation.id, conversationId, assistantId: assistant.id, status: generation.status, position } };
  });
}

export async function readGeneration(id: string, userId: string) {
  const getRow = () => prisma.generation.findFirst({ where: { id, userId }, select: {
    id: true, conversationId: true, assistantId: true, status: true, error: true, queuedAt: true, queueSequence: true, cancelRequestedAt: true, assistant: { select: { content: true } },
  } });
  let row = await getRow();
  const ttl = queueTtlMilliseconds();
  if (row?.status === "QUEUED" && Date.now() - row.queuedAt.getTime() >= ttl) {
    await prisma.generation.updateMany({ where: { id, userId, status: "QUEUED" }, data: { status: "EXPIRED", finishedAt: new Date(), error: "排队已超时，请重新发送。" } });
    row = await getRow();
  }
  if (!row) return null;
  const position = row.status === "QUEUED" ? 1 + await prisma.generation.count({ where: { status: "QUEUED", queueSequence: { lt: row.queueSequence } } }) : 0;
  return { generationId: id, conversationId: row.conversationId, assistantId: row.assistantId, status: row.status, error: row.error,
    cancelRequestedAt: row.cancelRequestedAt, content: row.assistant.content, position, expiresAt: new Date(row.queuedAt.getTime() + ttl).toISOString() };
}

export async function requestCancellation(id: string, actor: { userId: string; admin: boolean }) {
  return prisma.$transaction(async (tx) => {
    const ownerFilter = actor.admin ? {} : { userId: actor.userId };
    const match = { id, ...ownerFilter };
    const now = new Date();
    const queued = await tx.generation.updateMany({ where: { ...match, status: "QUEUED" }, data: { status: "CANCELLED", cancelRequestedAt: now, finishedAt: now } });
    const running = queued.count ? { count: 0 } : await tx.generation.updateMany({ where: { ...match, status: "RUNNING", cancelRequestedAt: null }, data: { cancelRequestedAt: now } });
    const row = await tx.generation.findFirst({ where: match, select: { status: true, cancelRequestedAt: true } });
    if (!row) return null;
    if (actor.admin && (queued.count || running.count)) await tx.adminAudit.create({ data: { actorId: actor.userId, action: "CANCEL_GENERATION", targetId: id } });
    return row.status === "RUNNING" && row.cancelRequestedAt ? "CANCELLING" : row.status;
  });
}

export async function lockGeneration(tx: Prisma.TransactionClient, id: string) {
  const [row] = await tx.$queryRaw<Array<{ status: GenerationStatus; cancelRequestedAt: Date | null }>>`
    SELECT status::text AS status, "cancelRequestedAt" FROM "Generation" WHERE id = ${id} FOR UPDATE`;
  return row;
}
