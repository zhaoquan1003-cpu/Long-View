"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, ChevronDown, CircleStop, Feather, FileText, Leaf, LineChart, LogOut, Menu, MessageCircle, MessageSquarePlus, MoreHorizontal, Send, Settings2, ShieldCheck, Sparkles, Trash2, X } from "lucide-react";
import { AdminPanel } from "./admin-panel";
import { type ChatMessage, type Conversation, type GenerationStatus, readableError, requestJson, useChatSession } from "./chat-session";

type Account = { id: string; email: string; role: "ADMIN" | "USER" };
type Session = ReturnType<typeof useChatSession>;
const examples = ["你是怎么判断一家公司有没有护城河的？", "当市场很恐慌时，应该先看什么？", "如何判断一个生意值不值得长期持有？"];
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "short", day: "numeric" });
const shortTime = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const outcome: Partial<Record<GenerationStatus, string>> = {
  FAILED: "这次回复未能完成。", CANCELLED: "已停止。", EXPIRED: "排队已超时，可重新发送。", QUOTA_EXCEEDED: "今日额度已用完。",
};

function ConversationRow({ item, selected, hasTask, choose, manage }: {
  item: Conversation; selected: boolean; hasTask: boolean; choose: () => void; manage: Session["manage"];
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const options = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (options.current && !options.current.contains(event.target as Node)) options.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);

  return <div className={`conversation-row ${selected ? "selected" : ""}`}>
    {editing ? <form className="rename-form" onSubmit={async (event) => {
      event.preventDefault();
      if (title.trim() && await manage(item.id, title.trim())) setEditing(false);
    }}>
      <input aria-label="对话标题" value={title} maxLength={80} autoFocus onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") setEditing(false); }} />
      <button className="icon-button" aria-label="保存标题"><Check size={15} /></button>
      <button className="icon-button" type="button" onClick={() => setEditing(false)} aria-label="取消重命名"><X size={15} /></button>
    </form> : <>
      <button className="conversation-button" onClick={choose} aria-current={selected ? "page" : undefined} title={item.title}>
        <MessageCircle size={15} /><span className="conversation-name">{item.title}</span>
        {hasTask ? <span className="task-dot" aria-label="回复处理中" /> : <span className="conversation-date">{shortDate.format(new Date(item.updatedAt))}</span>}
      </button>
      <details ref={options} className="row-options" onKeyDown={(event) => { if (options.current && event.key === "Escape") options.current.open = false; }}>
        <summary aria-label={`对话选项：${item.title}`} title="对话选项"><MoreHorizontal size={16} /></summary>
        <div className="row-menu">
          <button onClick={() => { if (options.current) options.current.open = false; setEditing(true); setTitle(item.title); }}><Feather size={14} />重命名</button>
          <button className="danger-text" disabled={hasTask} title={hasTask ? "请先停止当前任务" : undefined} onClick={() => {
            if (options.current) options.current.open = false;
            if (window.confirm(`永久删除“${item.title}”及其中的消息？`)) void manage(item.id);
          }}><Trash2 size={14} />删除</button>
        </div>
      </details>
    </>}
  </div>;
}

function MessageBubble({ message, session }: { message: ChatMessage; session: Session }) {
  if (message.role === "USER") return <article className="user-message"><div className="user-message-meta">你 <span>· {shortTime.format(new Date(message.createdAt))}</span></div><div className="user-message-card">{message.content}</div></article>;
  const job = message.assistantGeneration;
  const isActive = !!session.active && session.active.assistantId === message.id && session.active.id === job?.id;
  const live = isActive ? session.live : null;
  const status = live?.status ?? (isActive ? session.active?.status : job?.status);
  const text = live?.content ?? message.content;
  const finalNote = job && outcome[job.status];

  return <article className="assistant-message">
    <div className="assistant-avatar" aria-hidden="true"><span className="brand-mark">B</span></div>
    <div className="message-body"><div className="speaker-line"><strong>巴菲特视角</strong><span>AI 模拟</span>{job?.model && <small>{job.model}</small>}</div>
      {text && <div className="message-copy">{text}</div>}
      {isActive && (status === "QUEUED" ? <div className="queue-card" role="status">
        <div className="queue-spinner" aria-hidden="true" /><div><strong>{live?.position ? `排队中 · 第 ${live.position} 位` : "排队中"}</strong>
          <span>有空位时会自动开始。{live?.expiresAt && `最晚等到 ${shortTime.format(new Date(live.expiresAt))}。`}</span></div>
        <button className="subtle-button" onClick={() => void session.stop()}>取消等待</button>
      </div> : <>
        {!text && <p className="thinking-line" role="status"><span /><span /><span />正在生成回复…</p>}
        <button className="stop-button" disabled={status === "CANCELLING"} onClick={() => void session.stop()}><CircleStop size={14} />{status === "CANCELLING" ? "正在停止…" : "停止生成"}</button>
      </>)}
      {live?.disconnected && <p className="response-status" role="status">正在重新连接…</p>}
      {!isActive && finalNote && <p className="response-status">{job?.error || finalNote}</p>}
    </div>
  </article>;
}

export function ChatApp({ initialUser: user, initialConversationId }: { initialUser: Account; initialConversationId?: string }) {
  const session = useChatSession(user.id, initialConversationId);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  const restoreScroll = useRef<{ id: string; height: number; top: number } | null>(null);
  const { conversation, active, selectedId, live, usage } = session;
  const canSend = session.ready && !active && !session.submitting && !!session.model;
  const here = active?.conversationId === selectedId;
  const newest = conversation?.messages.at(-1)?.id;
  const oldest = conversation?.messages[0]?.id;

  useEffect(() => {
    if (stage.current) stage.current.scrollTop = stage.current.scrollHeight;
    followEnd.current = true;
  }, [selectedId]);
  useEffect(() => {
    if (followEnd.current && stage.current) stage.current.scrollTop = stage.current.scrollHeight;
  }, [newest, here && live?.content]);
  useEffect(() => {
    const previous = restoreScroll.current;
    if (previous?.id === selectedId && stage.current) stage.current.scrollTop = previous.top + stage.current.scrollHeight - previous.height;
    restoreScroll.current = null;
  }, [oldest, selectedId]);
  function select(id: string) {
    session.setSelectedId(id);
    setSidebarOpen(false);
  }
  async function logout() {
    try { await requestJson("/api/auth/logout", "POST"); window.location.replace("/login"); }
    catch (reason) { session.setError(readableError(reason)); }
  }

  return <main className="app-shell">
    {sidebarOpen && <button className="mobile-scrim" aria-label="关闭对话列表" onClick={() => setSidebarOpen(false)} />}
    <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`} aria-label="对话列表">
      <div className="sidebar-brand"><div className="brand-lockup"><span className="brand-mark" aria-hidden="true">见</span><span className="brand-word">长见 LONG VIEW<small>巴菲特视角</small></span></div>
        <button className="mobile-menu" aria-label="收起侧栏" onClick={() => setSidebarOpen(false)}><X size={18} /></button></div>
      <button className="new-chat-button" disabled={!session.ready || session.submitting || !session.model} onClick={() => { setSidebarOpen(false); void session.startConversation(); }}>
        <MessageSquarePlus size={17} />开启新对话
      </button>
      <a className="new-chat-button analysis-entry" href="/analysis"><LineChart size={17} />股票分析</a>
      <a className="new-chat-button analysis-entry" href="/financial-reports"><FileText size={17} />财报排雷</a>
      <div className="sidebar-label">对话记录</div>
      <nav className="conversation-scroll">
        {session.conversations.map((item) => <ConversationRow key={item.id} item={item} selected={selectedId === item.id}
          hasTask={active?.conversationId === item.id} choose={() => select(item.id)} manage={session.manage} />)}
        {!session.conversations.length && <div className="empty-sidebar">{session.ready ? "还没有对话" : "正在读取历史…"}</div>}
      </nav>
      <div className="sidebar-bottom"><div className="sidebar-plan">
        <div className="plan-top"><span>今日已用</span><span>{usage ? `${usage.used} / ${usage.limit} 条` : "—"}</span></div>
        <div className="usage-track"><div className="usage-fill" style={{ width: `${usage?.limit ? Math.min(100, usage.used / usage.limit * 100) : 0}%` }} /></div>
        <span className="plan-note">北京时间 00:00 重置</span></div>
        <div className="profile-row"><div className="avatar">{user.email[0].toUpperCase()}</div><div className="profile-info"><strong>{user.email.split("@")[0]}</strong><span title={user.email}>{user.email}</span></div><button className="profile-more" aria-label="登出" title="登出" onClick={() => void logout()}><LogOut size={17} /></button></div>
      </div>
    </aside>

    <section className="workspace" aria-label="聊天">
      <header className="topbar"><button className="mobile-menu" aria-label="打开侧栏" onClick={() => setSidebarOpen(true)}><Menu size={19} /></button>
        <div className="breadcrumb">思考空间 <span>/</span> <strong>{conversation?.title ?? "新对话"}</strong></div>
        <div className="topbar-right"><a className="top-icon-button" href="/analysis" aria-label="股票分析" title="股票分析"><LineChart size={17} /></a><a className="top-icon-button" href="/financial-reports" aria-label="财报排雷" title="财报排雷"><FileText size={17} /></a>{user.role === "ADMIN" && <button className="top-icon-button" aria-label="管理后台" title="管理后台" onClick={() => setAdminOpen(true)}><Settings2 size={17} /></button>}</div>
      </header>
      <div ref={stage} className={`chat-stage ${conversation?.messages.length ? "has-messages" : ""}`}
        onScroll={(event) => { const element = event.currentTarget; followEnd.current = element.scrollHeight - element.clientHeight - element.scrollTop < 96; }}>
        {!conversation?.messages.length ? <div className="welcome-panel">
          <div className="welcome-symbol" aria-hidden="true"><span><Leaf size={27} /></span><i /><b /></div>
          <h1>巴菲特视角<em>对话</em></h1><p>从长期持有者的角度，聊聊一家企业或一个选择。</p>
          <div className="prompt-cards">{examples.map((question) => <button className="prompt-card" disabled={!canSend} key={question} onClick={() => void session.send(question)}><span>{question}</span><ArrowRight size={16} /></button>)}</div>
          <div className="welcome-caption"><ShieldCheck size={14} />基于巴菲特公开投资原则的 AI 模拟。</div>
        </div> : <div className="messages-column">
          <div className="message-date"><span />{shortDate.format(new Date(conversation.createdAt))}<span /></div>
          {conversation.hasOlderMessages && <button className="subtle-button older-messages" disabled={session.olderBusy} onClick={() => {
            if (stage.current) restoreScroll.current = { id: conversation.id, top: stage.current.scrollTop, height: stage.current.scrollHeight };
            void session.loadOlder();
          }}>{session.olderBusy ? "读取中…" : "查看更早的消息"}</button>}
          {conversation.messages.map((message) => <MessageBubble key={message.id} message={message} session={session} />)}
        </div>}
      </div>

      <div className="composer-wrap">
        {session.error && <div className="inline-error" role="alert"><span>{session.error}</span><button onClick={() => { session.setError(""); void session.refreshAll(); }} aria-label="重新读取">重试</button><button onClick={() => session.setError("")} aria-label="关闭提示"><X size={14} /></button></div>}
        {active && !here && <div className="other-job" role="status"><span>另一段对话中有一条待完成的回复。</span><button className="subtle-button" onClick={() => select(active.conversationId)}>查看任务</button></div>}
        <form className="composer" onSubmit={(event) => { event.preventDefault(); void session.send(session.draft); }}>
          <textarea aria-label="消息" rows={2} maxLength={12000} value={session.draft} onChange={(event) => session.setDraft(event.target.value)}
            disabled={session.submitting} placeholder="描述你正在思考的问题…" onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                if (canSend) void session.send(session.draft);
              }
            }} />
          <div className="composer-toolbar"><div className="composer-controls"><label className="model-control"><Sparkles size={14} /><select aria-label="聊天模型" value={session.model}
            onChange={(event) => session.setModel(event.target.value)} disabled={!session.catalog.models.length || session.submitting || !!active}>
            {!session.catalog.models.length && <option value="">暂无可用模型</option>}
            {session.catalog.models.map((model) => <option key={model}>{model}</option>)}
          </select><ChevronDown size={13} /></label><span className="control-divider" /><span className="composer-hint">Shift + Enter 换行</span></div>
            <button className="send-button" disabled={!canSend || !session.draft.trim()} aria-label="发送消息" title="发送消息"><Send size={16} /></button></div>
        </form>
        <div className="composer-footnote">AI 模拟巴菲特视角。回复仅供思考，不构成投资建议。</div>
      </div>
    </section>
    {adminOpen && <AdminPanel close={() => setAdminOpen(false)} saved={() => { session.announce(); void session.refreshAll(); }} />}
  </main>;
}
