import { Queue, Worker } from "bullmq";
import { expireWaiting } from "@/lib/generations";
import { prisma } from "@/lib/prisma";
import { dispatchOutbox, GLOBAL_CONCURRENCY, restoreWaiting, type GenerationJob } from "@/lib/queue";
import { QUEUE_NAME, workerConnection } from "@/lib/redis";
import { generate, retireStaleRequests } from "./generate";

async function main() {
  const connection = workerConnection();
  let restoreNeeded = true;
  connection.on("ready", () => { restoreNeeded = true; });
  connection.on("error", () => {});
  const queue = new Queue<GenerationJob>(QUEUE_NAME, { connection, defaultJobOptions: {
    attempts: 3, backoff: { type: "exponential", delay: 1000 }, removeOnComplete: { age: 86400, count: 10000 }, removeOnFail: { age: 86400, count: 10000 },
  } });
  queue.on("error", () => {});
  const controller = new AbortController();
  const worker = new Worker<GenerationJob>(QUEUE_NAME, (job, token) => generate(job, token, controller.signal), {
    connection, concurrency: GLOBAL_CONCURRENCY, autorun: false,
  });
  worker.on("error", () => console.error("生成队列连接中断，正在重连。"));
  worker.on("failed", (job) => {
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void prisma.generation.updateMany({ where: { id: job.data.generationId, status: "QUEUED" }, data: { status: "FAILED", error: "任务暂时无法执行，请重试。", finishedAt: new Date() } }).catch(() => {});
    }
  });

  let maintenance: Promise<void> | undefined;
  let dispatch: Promise<void> | undefined;
  const maintain = () => {
    if (!maintenance) maintenance = Promise.all([expireWaiting(), retireStaleRequests()]).then(() => {}).catch(() => console.error("暂时无法检查过期任务。")).finally(() => { maintenance = undefined; });
  };
  const deliver = () => {
    if (dispatch || connection.status !== "ready") return;
    dispatch = (async () => {
      if (restoreNeeded) {
        restoreNeeded = false;
        try {
          await queue.setGlobalConcurrency(GLOBAL_CONCURRENCY);
          await restoreWaiting();
        } catch (error) { restoreNeeded = true; throw error; }
      }
      await dispatchOutbox(queue);
    })().catch(() => console.error("暂时无法投递任务，稍后重试。")).finally(() => { dispatch = undefined; });
  };
  const maintenanceTimer = setInterval(maintain, 1000);
  const dispatchTimer = setInterval(deliver, 320);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    clearInterval(maintenanceTimer);
    clearInterval(dispatchTimer);
    controller.abort();
    await worker.close();
    await Promise.allSettled([maintenance, dispatch]);
    await queue.close();
    connection.disconnect();
    await prisma.$disconnect();
  };
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());
  await queue.setGlobalConcurrency(GLOBAL_CONCURRENCY);
  if (!stopping) {
    console.info("生成队列已就绪，全站并发上限为 3。");
    await worker.run();
  }
}

void main().catch(() => { console.error("生成队列未能启动。"); process.exit(1); });
