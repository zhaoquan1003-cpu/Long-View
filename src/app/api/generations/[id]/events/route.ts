import { getCurrentUser } from "@/lib/auth";
import { readGeneration } from "@/lib/generations";
import { jsonError } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return jsonError("请先登录。", 401);
  const { id } = await params;
  const initial = await readGeneration(id, user.id);
  if (!initial) return jsonError("任务不存在。", 404);

  const encoder = new TextEncoder();
  let dispose = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let timer: ReturnType<typeof setTimeout>;
      let previousStatus = "";
      let previousPosition = -1;
      let previousContent: string | undefined;
      let lastWrite = Date.now();
      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        request.signal.removeEventListener("abort", end);
      };
      const end = () => {
        if (closed) return;
        cleanup();
        controller.close();
      };
      dispose = cleanup;
      request.signal.addEventListener("abort", end, { once: true });
      if (request.signal.aborted) return end();
      const emit = (type: string, fields: Record<string, unknown> = {}) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, generationId: id, ...fields })}\n\n`));
        lastWrite = Date.now();
      };
      const poll = async (first?: typeof initial) => {
        try {
          const state = first ?? await readGeneration(id, user.id);
          if (closed) return;
          if (!state) { emit("failed", { error: "任务不存在。" }); return end(); }
          const status = state.status === "RUNNING" && state.cancelRequestedAt ? "CANCELLING" : state.status;
          if (status === "QUEUED" && state.position !== previousPosition) {
            emit(previousPosition < 0 ? "queued" : "position", { position: state.position, expiresAt: state.expiresAt });
            previousPosition = state.position;
          }
          if (status === "RUNNING" && previousStatus !== status) emit("started");
          if (status === "CANCELLING" && previousStatus !== status) emit("cancelling");
          if (previousContent !== state.content && (state.content || previousContent !== undefined)) emit("snapshot", { content: state.content });
          previousStatus = status;
          previousContent = state.content;
          if (status !== "QUEUED" && status !== "RUNNING" && status !== "CANCELLING") {
            emit(status.toLowerCase(), { error: state.error });
            return end();
          }
          if (Date.now() - lastWrite > 12000) emit("heartbeat");
          timer = setTimeout(() => void poll(), status === "QUEUED" ? 600 : 180);
        } catch {
          end();
        }
      };
      void poll(initial);
    },
    cancel() { dispose(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "private, no-store, no-transform", "X-Accel-Buffering": "no",
  } });
}
