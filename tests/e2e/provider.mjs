import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

const packet = (delta, finish_reason = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`;
const responseEvent = (type, fields) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;

export async function createProvider(mode = 'chat_completions') {
  const responses = mode === 'responses';
  const endpoint = responses ? '/v1/responses' : '/v1/chat/completions';
  const key = randomUUID();
  const calls = [];
  const live = new Set();
  let maximum = 0;
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== endpoint || request.headers.authorization !== `Bearer ${key}`) {
      response.writeHead(403).end();
      return;
    }
    let raw = '';
    for await (const part of request) raw += part;
    const body = JSON.parse(raw);
    const turns = responses ? body.input : body.messages;
    if (!Array.isArray(turns) || typeof turns.at(-1)?.content !== 'string') {
      response.writeHead(400).end();
      return;
    }
    const question = turns.at(-1).content;
    const text = `模拟回复（${question}）`;
    const suffix = '，已完成。';
    const part = { item_id: 'msg_1', output_index: 0, content_index: 0 };
    const call = { question, body, closed: false, release() {
      if (call.closed) return;
      if (responses) {
        const output = [{ id: part.item_id, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: text + suffix }] }];
        response.end(responseEvent('response.output_text.delta', { ...part, delta: suffix }) + responseEvent('response.completed', { response: { status: 'completed', output } }));
      } else {
        response.end(packet({ content: suffix }) + packet({}, 'stop') + 'data: [DONE]\n\n');
      }
    } };
    calls.push(call);
    live.add(call);
    maximum = Math.max(maximum, live.size);
    response.once('close', () => { call.closed = true; live.delete(call); });
    const assistantSeen = turns.some((turn) => turn.role === 'assistant' && typeof turn.content === 'string');
    if (assistantSeen && turns.some((turn) => turn.role === 'assistant' && turn.content.includes('这是被截断的前半段。'))) {
      const continuation = '这里是自动续写的后半段。';
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      response.write(responses ? responseEvent('response.output_text.delta', { ...part, delta: continuation }) : packet({ content: continuation }));
      response.end(responses
        ? responseEvent('response.completed', { response: { status: 'completed', output: [{ id: part.item_id, type: 'message', role: 'assistant', content: [{ type: 'output_text', text: continuation }] }] } })
        : packet({}, 'stop') + 'data: [DONE]\n\n');
      return;
    }
    if (question === 'truncate-then-continue') {
      const partial = '这是被截断的前半段。';
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      response.write(responses ? responseEvent('response.output_text.delta', { ...part, delta: partial }) : packet({ content: partial }));
      response.end();
      return;
    }
    if (question === 'provider-error') {
      response.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: `private upstream detail ${key}` }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    response.write(responses ? responseEvent('response.output_text.delta', { ...part, delta: text }) : packet({ role: 'assistant' }) + packet({ content: text }));
    if (!question.startsWith('hold-')) call.release();
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return { mode, key, calls, live, baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    get maximum() { return maximum; },
    find(question) { return calls.find((call) => call.question === question); },
    release(question) { const call = this.find(question); assert.ok(call); call.release(); },
    async close() {
      const stopped = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await stopped;
    },
  };
}
