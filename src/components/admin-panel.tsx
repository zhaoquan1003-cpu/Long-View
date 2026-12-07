"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, KeyRound, Search, X } from "lucide-react";
import { readableError, requestJson } from "./chat-session";

type QueueEntry = { id: string; status: string; model: string; user: { email: string } };
type Settings = { models: { modelId: string; enabled: boolean }[]; dailyMessageLimit: number };
type ManagedUser = {
  id: string; email: string; role: "USER" | "ADMIN"; createdAt: string;
  dailyMessageLimit: number | null; effectiveDailyLimit: number; used: number;
  activeStatus: "QUEUED" | "RUNNING" | null;
};
type UsersResponse = { users: ManagedUser[]; defaultDailyLimit: number; dateKey: string };
type PasswordResult = { email: string; temporaryPassword: string };

export function AdminPanel({ close, saved }: { close: () => void; saved: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [models, setModels] = useState("");
  const [limit, setLimit] = useState("");
  const [tasks, setTasks] = useState<QueueEntry[]>([]);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState("");
  const [notice, setNotice] = useState("");
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [usersReady, setUsersReady] = useState(false);
  const [defaultLimit, setDefaultLimit] = useState(20);
  const [quotaDrafts, setQuotaDrafts] = useState<Record<string, string>>({});
  const [userSearch, setUserSearch] = useState("");
  const [userBusy, setUserBusy] = useState("");
  const [passwordResult, setPasswordResult] = useState<PasswordResult | null>(null);
  const refresh = useCallback(async () => {
    try { setTasks((await requestJson<{ generations: QueueEntry[] }>("/api/admin/generations")).generations); }
    catch (reason) { setNotice(readableError(reason)); }
  }, []);
  const refreshUsers = useCallback(async () => {
    try {
      const data = await requestJson<UsersResponse>("/api/admin/users");
      setUsers(data.users);
      setDefaultLimit(data.defaultDailyLimit);
      setQuotaDrafts(Object.fromEntries(data.users.map((user) => [user.id, user.dailyMessageLimit === null ? "" : String(user.dailyMessageLimit)])));
    } catch (reason) { setNotice(readableError(reason)); }
    finally { setUsersReady(true); }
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
    void refreshUsers();
    return () => { mounted = false; element?.close(); };
  }, [refresh, refreshUsers]);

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

  async function saveQuota(user: ManagedUser) {
    if (userBusy) return;
    const draft = quotaDrafts[user.id]?.trim() ?? "";
    const value = draft === "" ? null : Number(draft);
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 1000)) {
      setNotice("额度必须是 0–1000 的整数，留空表示使用全站默认额度。");
      return;
    }
    setUserBusy(`quota:${user.id}`);
    try {
      const result = await requestJson<{ id: string; dailyMessageLimit: number | null }>(`/api/admin/users/${user.id}`, "PATCH", { dailyMessageLimit: value }, true);
      setUsers((items) => items.map((item) => item.id === user.id
        ? { ...item, dailyMessageLimit: result.dailyMessageLimit, effectiveDailyLimit: result.dailyMessageLimit ?? defaultLimit }
        : item));
      setNotice(`已更新 ${user.email} 的每日额度。`);
    } catch (reason) { setNotice(readableError(reason)); }
    finally { setUserBusy(""); }
  }

  async function resetPassword(user: ManagedUser) {
    if (userBusy) return;
    if (!window.confirm(`重置 ${user.email} 的密码？该账号当前所有登录会话会立即失效。`)) return;
    setUserBusy(`reset:${user.id}`);
    setPasswordResult(null);
    try {
      const result = await requestJson<{ email: string; temporaryPassword: string }>(`/api/admin/users/${user.id}/reset-password`, "POST");
      setPasswordResult({ email: result.email, temporaryPassword: result.temporaryPassword });
      setNotice(`已重置 ${result.email} 的密码。`);
    } catch (reason) { setNotice(readableError(reason)); }
    finally { setUserBusy(""); }
  }

  const filteredUsers = users.filter((user) => user.email.toLowerCase().includes(userSearch.trim().toLowerCase()));

  return <dialog ref={dialog} className="admin-modal" aria-labelledby="admin-title" onCancel={close} onClick={(event) => { if (event.target === dialog.current && event.clientX !== 0) {
    const bounds = dialog.current.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
  } }}>
    <header><h2 id="admin-title">管理后台</h2><button className="top-icon-button" onClick={close} aria-label="关闭管理后台"><X size={18} /></button></header>
    <div className="admin-body">
      <section className="admin-users" aria-labelledby="admin-users-title">
        <div className="admin-users-header">
          <div><strong id="admin-users-title">已注册用户</strong><span>{users.length} 个账号 · 额度按北京时间每日重置</span></div>
          <label className="admin-search"><Search size={14} /><input aria-label="搜索已注册用户" placeholder="搜索邮箱" value={userSearch} onChange={(event) => setUserSearch(event.target.value)} /></label>
        </div>
        <p className="admin-help">额度留空时使用全站默认额度 {defaultLimit} 条；为单个账号填写数字可覆盖默认值。</p>
        {passwordResult && <div className="admin-password-result" role="status">
          <strong>{passwordResult.email} 的临时密码</strong>
          <input aria-label="临时密码" readOnly value={passwordResult.temporaryPassword} onFocus={(event) => event.currentTarget.select()} />
          <span>仅显示这一次。请立即复制并安全地交给用户。</span>
          <button type="button" className="subtle-button" onClick={() => setPasswordResult(null)}>关闭</button>
        </div>}
        <div className="admin-users-list">
          {filteredUsers.map((user) => <article className="admin-user-row" key={user.id}>
            <div className="admin-user-heading">
              <div><strong>{user.email}</strong><span>{user.role === "ADMIN" ? "管理员" : "用户"} · 注册于 {new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" }).format(new Date(user.createdAt))}</span></div>
              {user.activeStatus && <b className="user-active-badge">{user.activeStatus === "RUNNING" ? "生成中" : "排队中"}</b>}
            </div>
            <div className="admin-user-stats">
              <span>今日已用 <b>{user.used}</b> / {user.effectiveDailyLimit} 条</span>
              <span>{user.dailyMessageLimit === null ? "使用全站默认额度" : "自定义额度"}</span>
            </div>
            <div className="admin-user-controls">
              <label><span>每日额度</span><input aria-label={`${user.email} 每日额度`} type="number" min="0" max="1000" step="1" placeholder={`默认 ${defaultLimit}`} value={quotaDrafts[user.id] ?? ""} onChange={(event) => setQuotaDrafts((drafts) => ({ ...drafts, [user.id]: event.target.value }))} /></label>
              <button type="button" className="subtle-button" disabled={!!userBusy} onClick={() => void saveQuota(user)}>
                {userBusy === `quota:${user.id}` ? "保存中…" : "保存额度"}
              </button>
              <button type="button" className="subtle-button admin-reset-password" disabled={!!userBusy} onClick={() => void resetPassword(user)}>
                <KeyRound size={13} />{userBusy === `reset:${user.id}` ? "重置中…" : "重置密码"}
              </button>
            </div>
          </article>)}
          {!filteredUsers.length && <div className="admin-empty">{!usersReady ? "正在读取用户…" : users.length ? "没有匹配的用户。" : "还没有用户。"}</div>}
        </div>
      </section>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label htmlFor="model-ids">可用聊天模型 <small>每行一个模型 ID</small></label>
        <textarea id="model-ids" className="admin-models" value={models} onChange={(event) => setModels(event.target.value)} rows={4} disabled={!ready} required />
        <label htmlFor="daily-quota">全站默认每日额度</label>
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
