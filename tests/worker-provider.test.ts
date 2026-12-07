import { describe, expect, it } from "vitest";
import { buildCompletionRequest, type ConversationTurn } from "../src/worker/provider";

const input: ConversationTurn[] = [
  { role: "user", content: "What is a moat?" },
  { role: "assistant", content: "A lasting advantage." },
  { role: "user", content: "Give an example." },
];
const options = { baseUrl: "https://provider.test/v1///", model: "chosen-model", instructions: "System instructions", input };

describe("worker completion requests", () => {
  it("places the prompt in instructions and preserves turn order for a stateless Responses request", () => {
    expect(buildCompletionRequest({ ...options, apiMode: "responses" })).toEqual({
      mode: "responses", url: "https://provider.test/v1/responses",
      body: { model: options.model, instructions: options.instructions, input, store: false, stream: true },
    });
  });

  it.each([undefined, "chat_completions", "unrecognized"])("uses the original chat request when mode is %s", (apiMode) => {
    expect(buildCompletionRequest({ ...options, apiMode })).toEqual({
      mode: "chat_completions", url: "https://provider.test/v1/chat/completions",
      body: { model: options.model, stream: true, messages: [{ role: "system", content: options.instructions }, ...input] },
    });
  });
});
