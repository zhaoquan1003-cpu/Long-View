import { describe, expect, it } from "vitest";
import { readCompletion } from "../src/worker/completion";

async function collect(response: Response) {
  let text = "";
  for await (const delta of readCompletion(response)) text += delta;
  return text;
}

describe("OpenAI-compatible reply stream", () => {
  it("preserves multibyte text across fragment boundaries and accepts CRLF", async () => {
    const wire = new TextEncoder().encode(': keep-alive\r\ndata: {"choices":[{"delta":{"content":"护城河"}}]}\r\n\r\ndata: [DONE]');
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) {
      for (const byte of wire) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } }));
    expect(await collect(response)).toBe("护城河");
  });

  it("requires a terminal marker and never mislabels a partial reply as completed", async () => {
    const events = readCompletion(new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
    expect((await events.next()).value).toBe("partial");
    await expect(events.next()).rejects.toThrow("提前中断");
  });

  it("keeps upstream error bodies out of user-visible messages", async () => {
    await expect(collect(new Response("private upstream response", { status: 502 }))).rejects.toThrow(/^模型服务返回 HTTP 502，请稍后重试。$/);
    await expect(collect(new Response('data: {"error":"private upstream detail"}\n\n'))).rejects.toThrow(/^模型服务中断了本次回复。$/);
  });

  it("accepts a compatible JSON response or a finish_reason without a DONE packet", async () => {
    const json = Response.json({ choices: [{ message: { content: "现金流" } }] });
    expect(await collect(json)).toBe("现金流");
    const stream = new Response('data: {"choices":[{"delta":{"content":"现金流"},"finish_reason":"stop"}]}');
    expect(await collect(stream)).toBe("现金流");
  });
});
