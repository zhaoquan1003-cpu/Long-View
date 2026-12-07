export type CompletionMode = "chat_completions" | "responses";
export type ConversationTurn = { role: "user" | "assistant"; content: string };

export function buildCompletionRequest(options: {
  apiMode?: string; baseUrl?: string; model: string; instructions: string; input: ConversationTurn[];
}) {
  const { apiMode, baseUrl, model, instructions, input } = options;
  const base = (baseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  if (apiMode === "responses") {
    return { mode: "responses", url: `${base}/responses`, body: { model, instructions, input, store: false, stream: true } } as const;
  }
  return {
    mode: "chat_completions", url: `${base}/chat/completions`,
    body: { model, stream: true, messages: [{ role: "system", content: instructions }, ...input] },
  } as const;
}
