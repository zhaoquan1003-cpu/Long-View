"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { readableError, requestJson } from "./chat-session";

type QueueEntry = { id: string; status: string; model: string; user: { email: string } };
type Settings = { models: { modelId: string; enabled: boolean }[]; dailyMessageLimit: number };

export function AdminPanel({ close, saved }: { close: () => void; saved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [models, setModels] = useState("");
  const [limit, setLimit] = useState("");
  const [tasks, setTasks] = useState<QueueEntry[]>([]);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState("");
  const [notice, setNotice] = useState("");
  const refresh = useCallback(async () => {
    try { setTasks((await requestJson<{ generations: QueueEntry[] }>("/api/admin/generations")).generations); }
    catch (reason) { setNotice(readableError(reason)); }
  }, []);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    let mounted = true;
    void requestJson<Settings>("/api/admin/settings").then((settings) => {
      if (!mounted) return;
      setModels(settings.models.filter((entry) => entry.enabled).map((entry) => entry.modelId).join("\n"));
      setLimit(String(settings.dailyMessageLimit));
      setReady(true);
    }).catch((reason) => { if (mounted) setNotice(readableError(reason)); });
    void refresh();
    return () => { mounted = false; element?.close(); };
  }, [refresh]);

  async function save() {
    if (saving) return;
    const ids = models.trim().split(/[\s,]+/u).filter(Boolean);
    setSaving(true);
    try {
      await requestJson("/api/admin/settings", "PUT", { models: ids, dailyMessageLimit: Number(limit) });
      setNotice("设置已保存。");
      saved();
    } catch (reason) { setNotice(readableError(reason)); }
    finally { setSaving(false); }
  }

  async function stop(id: string) {
    setStopping(id);
    try {
      const result = await requestJson<{ status: string }>(`/api/admin/generations/${id}`, "DELETE");
      setNotice(result.status === "CANCELLING" ? "正在停止生成。" : "任务状态已更新。");
      await refresh();
      saved();
    } catch (reason) { setNotice(readableError(reason)); }
    finally { setStopping(""); }
  }

  return <dialog ref={dialog} className="admin-modal" aria-labelledby="admin-title" onCancel={close} onClick={(event) => { if (event.target === dialog.current && event.clientX !== 0) {
    const bounds = dialog.current.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
  } }}>
    <header><h2 id="admin-title">管理后台</h2><button className="top-icon-button" onClick={close} aria-label="关闭管理后台"><X size={18} /></button></header>
    <div className="admin-body">
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label htmlFor="model-ids">可用聊天模型 <small>每行一个模型 ID</small></label>
        <textarea id="model-ids" className="admin-models" value={models} onChange={(event) => setModels(event.target.value)} rows={4} disabled={!ready} required />
        <label htmlFor="daily-quota">每日消息额度</label>
        <input id="daily-quota" className="admin-number" type="number" min="0" max="1000" step="1" value={limit} onChange={(event) => setLimit(event.target.value)} disabled={!ready} required />
        <button className="primary-button" disabled={!ready || saving}>{saving ? "保存中…" : "保存设置"}<Check size={15} /></button>
      </form>
      <div className="admin-tasks-header"><strong>生成中与排队中的任务</strong><button className="subtle-button" onClick={() => void refresh()}>刷新队列</button></div>
      <p className="admin-help">全站可同时生成 3 条回复，其余按顺序等待。</p>
      {tasks.map((task) => <div className="admin-task" key={task.id}>
        <div><b>{task.status === "RUNNING" ? "生成中" : "等待中"}</b><span>{task.user.email} · {task.model}</span></div>
        <button disabled={!!stopping} onClick={() => void stop(task.id)} className="danger-text">{stopping === task.id ? "处理中…" : "停止任务"}</button>
      </div>)}
      {!tasks.length && <div className="admin-empty">目前没有活跃任务。</div>}
      {notice && <p className="admin-notice" role="status">{notice}</p>}
    </div>
  </dialog>;
}
