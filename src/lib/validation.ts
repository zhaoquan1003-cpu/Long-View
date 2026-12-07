import { z } from "zod";

export const credentialsSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(10).max(128),
});

export const messageSchema = z.object({
  content: z.string().trim().min(1).max(12_000),
  model: z.string().trim().min(1).max(100),
  idempotencyKey: z.string().min(8).max(128),
});

export const titleSchema = z.object({ title: z.string().trim().min(1).max(80) });
