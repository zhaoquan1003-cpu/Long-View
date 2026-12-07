import type { CompletionMode } from "./provider";

export class CompletionError extends Error {
  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

const emptyReply = "模型服务没有返回文字回复。";
const invalidReply = "模型服务返回了无效的回复。";
const interrupted = "模型服务中断了本次回复。";
const earlyEnd = "模型回复的连接提前中断了。";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function firstChoice(packet: Record<string, unknown>) {
  return Array.isArray(packet.choices) ? record(packet.choices[0]) : {};
}

function* messageParts(item: unknown) {
  const { type, role, content } = record(item);
  if (type !== "message" || (role !== undefined && role !== "assistant") || !Array.isArray(content)) return;
  for (const [index, value] of content.entries()) {
    const part = record(value);
    if (part.type === "output_text" && typeof part.text === "string") yield { index, text: part.text };
  }
}

function responseText(result: Record<string, unknown>): string {
  if (result.error || (result.status != null && result.status !== "completed")) throw new CompletionError(interrupted);
  if (Array.isArray(result.output) && result.output.length) {
    let text = "";
    for (const item of result.output) for (const part of messageParts(item)) text += part.text;
    return text;
  }
  return typeof result.output_text === "string" ? result.output_text : "";
}

async function* readEvents(body: ReadableStream<Uint8Array>, mode: CompletionMode) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "";
  let data: string[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      if (chunk.done) buffer += "\n\n";
      let split;
      while ((split = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, split).replace(/\r$/, "");
        buffer = buffer.slice(split + 1);
        if (line === "") {
          if (data.length) yield { event, data: data.join("\n") };
          event = "";
          data = [];
        } else if (line.startsWith("event:")) {
          event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          const field = line.slice(5).trimStart();
          if (mode === "chat_completions") yield { event, data: field };
          else data.push(field);
        }
      }
      if (chunk.done) return;
    }
  } catch {
    throw new CompletionError(earlyEnd, true);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function parsePacket(data: string) {
  try { return record(JSON.parse(data)); }
  catch { throw new CompletionError("模型服务返回了无效的流式回复。"); }
}

function missingSuffix(previous: string, snapshot: string) {
  if (!snapshot.startsWith(previous)) throw new CompletionError(invalidReply);
  return snapshot.slice(previous.length);
}

async function* readResponsesStream(body: ReadableStream<Uint8Array>) {
  const parts = new Map<string, string>();
  let answer = "";

  function appendPart(outputIndex: unknown, contentIndex: unknown, text: string, snapshot: boolean) {
    const key = `${outputIndex ?? 0}:${contentIndex ?? 0}`;
    const previous = parts.get(key) ?? "";
    const delta = snapshot ? missingSuffix(previous, text) : text;
    parts.set(key, previous + delta);
    answer += delta;
    return delta;
  }

  for await (const { event, data } of readEvents(body, "responses")) {
    if (!data.trim()) continue;
    if (data.trim() === "[DONE]") break;
    const packet = parsePacket(data);
    if (event && event !== "message" && packet.type && packet.type !== event) throw new CompletionError(invalidReply);
    const type = packet.type ?? event;
    if (packet.error || type === "error" || type === "response.failed" || type === "response.incomplete" || type === "response.cancelled") {
      throw new CompletionError(interrupted);
    }
    if (type === "response.completed") {
      const final = responseText(record(packet.response));
      const suffix = final ? missingSuffix(answer, final) : "";
      if (!(final || answer).trim()) throw new CompletionError(emptyReply);
      if (suffix) yield suffix;
      return;
    }
    if (type === "response.output_item.done") {
      for (const part of messageParts(packet.item)) {
        const delta = appendPart(packet.output_index, part.index, part.text, true);
        if (delta) yield delta;
      }
    } else if (type === "response.output_text.delta" || type === "response.output_text.done" || type === "response.content_part.done") {
      const part = record(packet.part);
      if (type === "response.content_part.done" && part.type !== "output_text") continue;
      const isDelta = type === "response.output_text.delta";
      const text = isDelta ? packet.delta : type === "response.content_part.done" ? part.text : packet.text;
      if (typeof text !== "string") throw new CompletionError(invalidReply);
      const delta = appendPart(packet.output_index, packet.content_index, text, !isDelta);
      if (delta) yield delta;
    }
  }
  throw new CompletionError(earlyEnd, true);
}

export async function* readCompletion(response: Response, mode: CompletionMode = "chat_completions"): AsyncGenerator<string> {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new CompletionError(`模型服务返回 HTTP ${response.status}，请稍后重试。`);
  }
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("application/json")) {
    let result;
    try { result = record(await response.json()); }
    catch { throw new CompletionError(invalidReply); }
    const content = mode === "responses" ? responseText(result) : record(firstChoice(result).message).content;
    if (typeof content !== "string" || !content.trim()) throw new CompletionError(emptyReply);
    yield content;
    return;
  }
  if (mode === "responses") {
    yield* readResponsesStream(response.body);
    return;
  }
  let receivedText = false;
  let finished = false;
  for await (const { data } of readEvents(response.body, mode)) {
    if (!data.trim()) continue;
    if (data.trim() === "[DONE]") {
      if (!receivedText) throw new CompletionError(emptyReply);
      return;
    }
    const packet = parsePacket(data);
    if (packet.error) throw new CompletionError(interrupted);
    const choice = firstChoice(packet);
    const content = record(choice.delta).content;
    if (typeof content === "string" && content.length) {
      receivedText = true;
      yield content;
    }
    if (choice.finish_reason) finished = true;
  }
  if (!finished || !receivedText) throw new CompletionError(earlyEnd, receivedText);
}
