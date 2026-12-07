"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type GenerationStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELLED" | "EXPIRED" | "QUOTA_EXCEEDED";
export type ChatMessage = {
  id: string; role: "USER" | "ASSISTANT"; content: string; createdAt: string;
  assistantGeneration: { id: string; status: GenerationStatus; error: string | null; model: string } | null;
};
export type Conversation = {
  id: string; title: string; model: string; createdAt: string; updatedAt: string;
  messages: ChatMessage[]; hasOlderMessages: boolean;
};
type ActiveGeneration = { id: string; assistantId: string; conversationId: string; model: string; status: "QUEUED" | "RUNNING" };
type History = { conversations: Conversation[]; activeGeneration: ActiveGeneration | null };
type LiveReply = {
  id: string; status: "QUEUED" | "RUNNING" | "CANCELLING"; position?: number;
  expiresAt?: string; content?: string; disconnected?: boolean;
};
type WireEvent = { type: string; generationId?: string; position?: number; expiresAt?: string; content?: string; error?: string };
type Receipt = { generationId: string; assistantId: string; status: GenerationStatus; position?: number };

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export async function requestJson<T>(path: string, method = "GET", body?: unknown, retry = method === "GET"): Promise<T> {
  const attempts = retry ? 3 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let response: Response;
    try {
      response = await fetch(path, {
        method, cache: "no-store", credentials: "same-origin",
        ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      });
    } catch {
      if (attempt + 1 < attempts) {
        await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
        continue;
      }
      throw new ApiError("连接失败，请检查网络后再试。", 0);
    }
    if (response.status === 401) window.location.replace("/login");
    const text = await response.text().catch(() => "");
    let data: { error?: string } | null = null;
    let invalidJson = false;
    if (text) {
      try { data = JSON.parse(text); }
      catch { invalidJson = true; }
    }
    const transient = !text || invalidJson || response.status === 502 || response.status === 503 || response.status === 504;
    if (transient && attempt + 1 < attempts) {
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
      continue;
    }
    if (!response.ok) throw new ApiError(data?.error ?? "请求未完成，请稍后重试。", response.status);
    if (transient || !data) throw new ApiError("服务器连接中断，请稍后重试。", 502);
    return data as T;
  }
  throw new ApiError("连接失败，请检查网络后再试。", 0);
}

export function readableError(reason: unknown) {
  return reason instanceof ApiError ? reason.message : "连接失败，请检查网络后再试。";
}

function readSelection(key: string) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}

export function randomId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto.getRandomValues === "function") crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const terminalTypes: Record<string, GenerationStatus | undefined> = {
  completed: "COMPLETED", cancelled: "CANCELLED", failed: "FAILED", expired: "EXPIRED", quota_exceeded: "QUOTA_EXCEEDED",
};

export function useChatSession(userId: string, initialConversationId?: string) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [active, setActive] = useState<ActiveGeneration | null>(null);
  const [live, setLive] = useState<LiveReply | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [catalog, setCatalog] = useState({ models: [] as string[], defaultModel: "auto" });
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [usage, setUsage] = useState<{ used: number; limit: number } | null>(null);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [olderBusy, setOlderBusy] = useState(false);
  const retry = useRef<{ conversationId: string; content: string; model: string; key: string } | null>(null);
  const pending = useRef(false);
  const version = useRef(0);
  const selectionKey = `long-view.selected.${userId}`;
  const changedKey = `long-view.updated.${userId}`;
  const conversation = conversations.find((item) => item.id === selectedId);
  const preferred = overrides[selectedId] ?? conversation?.model ?? catalog.defaultModel;
  const model = catalog.models.includes(preferred) ? preferred : (catalog.models.includes(catalog.defaultModel) ? catalog.defaultModel : catalog.models[0] ?? "");

  const announce = useCallback(() => {
    try { localStorage.setItem(changedKey, randomId()); } catch { /* storage may be disabled */ }
  }, [changedKey]);

  const refreshHistory = useCallback(async () => {
    const serial = ++version.current;
    try {
      const data = await requestJson<History>("/api/conversations");
      if (serial !== version.current) return;
      setConversations((previous) => data.conversations.map((item) => {
        const old = previous.find((candidate) => candidate.id === item.id);
        if (!old?.messages.length || !item.hasOlderMessages) return item;
        const overlap = old.messages.findIndex((message) => message.id === item.messages[0]?.id);
        if (overlap < 0) return item;
        return { ...item, messages: [...old.messages.slice(0, overlap), ...item.messages], hasOlderMessages: old.hasOlderMessages };
      }));
      setActive(data.activeGeneration);
      const stored = readSelection(selectionKey);
      setSelectedId((current) => data.conversations.find((item) => item.id === current || (!current && (item.id === initialConversationId || item.id === stored)))?.id
        ?? data.activeGeneration?.conversationId ?? data.conversations[0]?.id ?? "");
      setReady(true);
    } catch (reason) {
      if (version.current === serial) setError(readableError(reason));
    }
  }, [initialConversationId, selectionKey]);

  const refreshUsage = useCallback(async () => {
    try { setUsage(await requestJson("/api/usage")); } catch (reason) { setError(readableError(reason)); }
  }, []);

  const refreshCatalog = useCallback(async () => {
    try {
      const data = await requestJson<{ models: string[]; defaultModel?: string }>("/api/models");
      setCatalog({ models: data.models, defaultModel: data.defaultModel ?? "auto" });
    } catch (reason) { setError(readableError(reason)); }
  }, []);

  const refreshAll = useCallback(() => Promise.all([refreshHistory(), refreshUsage(), refreshCatalog()]), [refreshHistory, refreshUsage, refreshCatalog]);
  useEffect(() => {
    void refreshAll();
    const visible = () => { if (!document.hidden) void refreshAll(); };
    const storage = (event: StorageEvent) => { if (event.key === changedKey) void refreshAll(); };
    window.addEventListener("storage", storage);
    window.addEventListener("online", visible);
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      version.current++;
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("online", visible);
      window.removeEventListener("focus", visible);
      window.removeEventListener("storage", storage);
    };
  }, [changedKey, refreshAll]);

  useEffect(() => {
    if (ready && selectedId) {
      try { sessionStorage.setItem(selectionKey, selectedId); } catch { /* optional */ }
    }
  }, [ready, selectedId, selectionKey]);

  const activeId = active?.id;
  useEffect(() => {
    if (!activeId) return;
    let alive = true;
    let content: string | undefined;
    const source = new EventSource(`/api/generations/${activeId}/events`);
    const patch = (fields: Partial<LiveReply>) => {
      if (alive) setLive((old) => ({ status: "QUEUED", ...(old?.id === activeId ? old : {}), ...fields, id: activeId }));
    };
    source.onopen = () => patch({ disconnected: false });
    source.onerror = () => { patch({ disconnected: true }); void refreshHistory(); };
    source.onmessage = (message) => {
      if (!alive) return;
      const event: WireEvent = JSON.parse(message.data);
      if (event.generationId !== activeId) return;
      if (event.type === "snapshot") { content = event.content ?? ""; patch({ content }); }
      if (event.type === "queued" || event.type === "position") patch({ status: "QUEUED", position: event.position, expiresAt: event.expiresAt });
      if (event.type === "started") { patch({ status: "RUNNING", position: undefined }); void refreshUsage(); }
      if (event.type === "cancelling") patch({ status: "CANCELLING", position: undefined });
      const status = terminalTypes[event.type];
      if (!status) return;
      source.close();
      setConversations((items) => items.map((item) => ({ ...item, messages: item.messages.map((entry) => {
        if (entry.assistantGeneration?.id !== activeId) return entry;
        return { ...entry, content: content ?? entry.content, assistantGeneration: { ...entry.assistantGeneration, status, error: event.error ?? null } };
      }) })));
      setActive((current) => current?.id === activeId ? null : current);
      void refreshHistory();
      void refreshUsage();
    };
    return () => { alive = false; source.close(); };
  }, [activeId, refreshHistory, refreshUsage]);

  async function createConversation(modelId: string) {
    const { conversation: item } = await requestJson<{ conversation: Conversation }>("/api/conversations", "POST", { model: modelId });
    version.current++;
    setConversations((items) => [item, ...items.filter((old) => old.id !== item.id)]);
    setSelectedId(item.id);
    return item;
  }

  async function startConversation() {
    if (pending.current || !model) return;
    pending.current = true;
    setSubmitting(true);
    setError("");
    try {
      await createConversation(catalog.models.includes(catalog.defaultModel) ? catalog.defaultModel : catalog.models[0]);
      announce();
    } catch (reason) { setError(readableError(reason)); }
    finally { pending.current = false; setSubmitting(false); }
  }

  async function send(raw: string) {
    const content = raw.trim();
    if (!content || !ready || activeId || pending.current || !model) return;
    pending.current = true;
    setSubmitting(true);
    setError("");
    try {
      const item = conversation ?? await createConversation(model);
      setDrafts((previous) => ({ ...previous, [item.id]: raw }));
      const old = retry.current;
      const key = old && old.conversationId === item.id && old.content === content && old.model === model ? old.key : randomId();
      retry.current = { conversationId: item.id, content, model, key };
      const result = await requestJson<Receipt>(`/api/conversations/${item.id}/messages`, "POST", { content, model, idempotencyKey: key }, true);
      retry.current = null;
      version.current++;
      setDrafts((previous) => ({ ...previous, [item.id]: "", [selectedId]: "" }));
      if (result.status === "QUEUED" || result.status === "RUNNING") {
        setActive({ id: result.generationId, assistantId: result.assistantId, conversationId: item.id, model, status: result.status });
        setLive({ id: result.generationId, status: result.status, position: result.position });
      }
      announce();
    } catch (reason) {
      setError(readableError(reason));
      if (reason instanceof ApiError && reason.status < 500) retry.current = null;
    } finally {
      await refreshAll();
      pending.current = false;
      setSubmitting(false);
    }
  }

  async function stop() {
    if (!active) return;
    try {
      const result = await requestJson<{ status: string }>(`/api/generations/${active.id}`, "DELETE");
      if (result.status === "CANCELLING") setLive((old) => ({ ...(old?.id === active.id ? old : {}), id: active.id, status: "CANCELLING" }));
      announce();
      await refreshHistory();
    } catch (reason) { setError(readableError(reason)); }
  }

  async function manage(id: string, title?: string) {
    try {
      await requestJson(`/api/conversations/${id}`, title === undefined ? "DELETE" : "PATCH", title === undefined ? undefined : { title });
      announce();
      await refreshHistory();
      return true;
    } catch (reason) { setError(readableError(reason)); return false; }
  }

  async function loadOlder() {
    if (!conversation?.hasOlderMessages || olderBusy) return;
    setOlderBusy(true);
    try {
      const first = conversation.messages[0].id;
      const page = await requestJson<Pick<Conversation, "messages" | "hasOlderMessages">>(`/api/conversations/${conversation.id}?before=${encodeURIComponent(first)}`);
      setConversations((items) => items.map((item) => item.id === conversation.id && item.messages[0]?.id === first
        ? { ...item, messages: [...page.messages, ...item.messages], hasOlderMessages: page.hasOlderMessages } : item));
    } catch (reason) { setError(readableError(reason)); }
    finally { setOlderBusy(false); }
  }

  return {
    ready, submitting, selectedId, conversation, conversations, active, live: live?.id === activeId ? live : null,
    usage, catalog, model, error, setError, draft: drafts[selectedId] ?? "", setSelectedId,
    setModel: (value: string) => setOverrides((old) => ({ ...old, [selectedId]: value })),
    setDraft: (value: string) => setDrafts((old) => ({ ...old, [selectedId]: value })),
    send, stop, startConversation, manage, loadOlder, olderBusy, refreshAll, announce,
  };
}
