import { describe, expect, it } from "vitest";
import { CompletionError, readCompletion } from "../src/worker/completion";

const privateDetail = "private provider detail";
const part = { item_id: "msg_1", output_index: 0, content_index: 0 };

function event(type: string, fields: Record<string, unknown>) {
  return `event: ${type}\r\ndata: ${JSON.stringify({ type, ...fields })}\r\n\r\n`;
}

function message(...parts: string[]) {
  return { id: "msg_1", type: "message", role: "assistant", content: parts.map((text) => ({ type: "output_text", text })) };
}

function completed(output: unknown[] = []) {
  return event("response.completed", { response: { status: "completed", output } });
}

async function collect(response: Response) {
  let text = "";
  for await (const delta of readCompletion(response, "responses")) text += delta;
  return text;
}

async function expectSafeFailure(pending: Promise<unknown>) {
  await expect(pending).rejects.toBeInstanceOf(CompletionError);
  await expect(pending).rejects.not.toThrow(privateDetail);
}

describe("OpenAI Responses replies", () => {
  it("streams fragmented UTF-8, skips reasoning and tools, and emits final text only once", async () => {
    const wire = new TextEncoder().encode([
      ": keep-alive\r\n\r\n",
      event("response.reasoning_summary_text.delta", { delta: privateDetail }),
      event("response.reasoning_text.delta", { delta: privateDetail }),
      event("response.function_call_arguments.delta", { delta: privateDetail }),
      event("response.output_text.delta", { ...part, delta: "护城" }),
      event("response.output_text.delta", { ...part, delta: "河" }),
      event("response.output_text.done", { ...part, text: "护城河" }),
      completed([message("护城河")]),
    ].join(""));
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      for (const byte of wire) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } });
    expect(await collect(new Response(stream))).toBe("护城河");
  });

  it("accepts completion after deltas even if the terminal event has no output text", async () => {
    const wire = event("response.output_text.delta", { ...part, delta: "现金流" }) + completed();
    expect(await collect(new Response(wire))).toBe("现金流");
  });

  it("fills in missing suffixes across part, item and response snapshots without duplicating earlier parts", async () => {
    const wire = [
      event("response.output_text.delta", { ...part, delta: "现" }),
      event("response.content_part.done", { ...part, part: { type: "output_text", text: "现金" } }),
      event("response.output_text.delta", { ...part, content_index: 1, delta: "流" }),
      event("response.output_item.done", { output_index: 0, item: message("现金", "流量") }),
      completed([message("现金", "流量表")]),
    ].join("");
    expect(await collect(new Response(wire))).toBe("现金流量表");
  });

  it("fails safely if terminal output contradicts text already delivered", async () => {
    const wire = event("response.output_text.delta", { ...part, delta: "partial" }) + completed([message(privateDetail)]);
    const events = readCompletion(new Response(wire), "responses");
    expect(await events.next()).toEqual({ value: "partial", done: false });
    await expectSafeFailure(events.next());
  });

  it.each([
    ["output_text.done", event("response.output_text.done", { ...part, text: "安全边际" }) + completed()],
    ["response.completed", completed([message("安全边际")])],
  ])("recovers text delivered only in %s", async (_source, wire) => {
    expect(await collect(new Response(wire))).toBe("安全边际");
  });

  it("reads ordered output text from nonstream JSON while excluding reasoning and tool arguments", async () => {
    const result = Response.json({ status: "completed", output: [
      { type: "reasoning", summary: [{ type: "summary_text", text: privateDetail }] },
      message("现金", "流\n"),
      { type: "function_call", name: "example", arguments: privateDetail },
      { ...message("安全边际"), id: "msg_2" },
    ] });
    expect(await collect(result)).toBe("现金流\n安全边际");
  });

  it.each([
    ["disconnected stream", ""],
    ["[DONE] without response.completed", "data: [DONE]\r\n\r\n"],
    ["response.failed", event("response.failed", { response: { status: "failed", error: { message: privateDetail } } })],
    ["response.incomplete", event("response.incomplete", { response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } })],
    ["error event", event("error", { message: privateDetail })],
    ["malformed data", `event: response.output_text.delta\r\ndata: ${privateDetail}\r\n\r\n`],
  ])("preserves a delivered partial and rejects a %s", async (_cause, ending) => {
    const wire = event("response.output_text.delta", { ...part, delta: "partial" }) + ending;
    const events = readCompletion(new Response(wire), "responses");
    expect(await events.next()).toEqual({ value: "partial", done: false });
    await expectSafeFailure(events.next());
  });

  it.each(["failed", "incomplete"])("rejects a JSON response with status %s even if text is present", async (status) => {
    const result = Response.json({ status, output: [message("partial")], error: status === "failed" ? { message: privateDetail } : null });
    await expectSafeFailure(collect(result));
  });

  it("does not count a reasoning-only completion as an answer", async () => {
    const wire = completed([{ type: "reasoning", summary: [{ type: "summary_text", text: privateDetail }] }]);
    await expectSafeFailure(collect(new Response(wire)));
  });

  it("cancels and releases the upstream body when consumption stops mid-reply", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(event("response.output_text.delta", { ...part, delta: "first" }))); },
      cancel() { cancelled = true; },
    });
    const events = readCompletion(new Response(stream), "responses");
    expect(await events.next()).toEqual({ value: "first", done: false });
    await events.return(undefined);
    expect(cancelled).toBe(true);
    expect(stream.locked).toBe(false);
  });
});
