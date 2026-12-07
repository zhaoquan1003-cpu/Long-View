import Redis from "ioredis";

const state = globalThis as typeof globalThis & { buffettRedis?: Redis };
const address = process.env.REDIS_URL || "redis://127.0.0.1:6379";

export const redis = state.buffettRedis ?? new Redis(address, {
  lazyConnect: true,
  maxRetriesPerRequest: 1,
  commandTimeout: 2500,
});
state.buffettRedis = redis;

export function workerConnection() {
  return new Redis(address, { lazyConnect: true, maxRetriesPerRequest: null });
}

export const QUEUE_NAME = "buffett-generations";
