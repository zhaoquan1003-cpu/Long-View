"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Download, FileText, LineChart, LoaderCircle, Search, Sparkles, X } from "lucide-react";
import { MarkdownReport, parseScoreRows, parseVerdict } from "./markdown-report";
import { ValuationCharts } from "./valuation-charts";

type Account = { id: string; email: string; role: "ADMIN" | "USER" };
type Market = "A" | "HK" | "US";
type StockRef = { market: Market; code: string; name: string; exchange?: string; tencentSymbol: string };
type Quote = {
  market: Market; code: string; name: string; currency: string; price: number;
  changePercent: number | null; marketCap: number | null; marketCapUnit: string;
  pe: number | null; pb: number | null; high52: number | null; low52: number | null; quoteTime: string;
};
type Snapshot = {
  stock: StockRef;
  quote: Quote;
  fundamentals: { source: string; currency: string; latest: { period: string } | null; annual: Array<{ period: string }> } | null;
  sources: string[];
};
type HistoryItem = { id: string; title: string; createdAt: string; updatedAt: string };
type GenerationEvent = { type: string; content?: string; position?: number; expiresAt?: string; error?: string };

const FRAMEWORKS = [
  { id: "buffett", name: "巴菲特六关 Checklist", short: "六关", tagline: "能力圈 · 好生意 · 护城河 · 管理层 · 安全边际 · 纪律", description: "买入前先排除坏选择。六关全部通过，才进入深度研究。" },
  { id: "four-masters", name: "四大师综合分析", short: "四师", tagline: "段永平 · 巴菲特 · 芒格 · 李录", description: "四个视角独立判断，保留分歧，再做综合。" },
  { id: "duan", name: "段永平 · 生意与企化", short: "段", tagline: "生意模式 · 差异化 · 企业文化 · 长期现金流", description: "先看懂生意，再谈价格。适合消费、互联网与制造业。" },
  { id: "quality", name: "去劣筛选 · 七条硬指标", short: "筛", tagline: "ROE · 毛利率 · 现金流 · 负债 · 成长 · 护城河 · 治理", description: "五分钟排除大多数平庸公司，只留下值得研究的候选。" },
] as const;

const marketNames: Record<Market, string> = { A: "A股", HK: "港股", US: "美股" };

function formatNumber(value: number | null | undefined, digits = 2) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function signed(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${formatNumber(value)}%`;
}

function marketCapText(quote: Quote) {
  if (quote.marketCap == null) return "—";
  return `${formatNumber(quote.marketCap)} ${quote.marketCapUnit}`;
}

function formatQuoteTime(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 14) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)} ${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}`;
  }
  return value;
}

function readableError(error: unknown) {
  return error instanceof Error ? error.message : "请求未完成，请稍后再试。";
}

async function requestJson<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (response.status === 401) {
    window.location.replace("/login");
    throw new Error("登录已过期");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? "请求未完成，请稍后再试。");
  return data as T;
}

function QuoteCard({ snapshot }: { snapshot: Snapshot }) {
  const { quote } = snapshot;
  const positive = (quote.changePercent ?? 0) >= 0;
  return (
    <div className="stock-summary">
      <div className="stock-summary-top">
        <div>
          <span className="stock-market-chip">{marketNames[quote.market]}</span>
          <h3>{quote.name}</h3>
          <span className="stock-code">{quote.code}</span>
        </div>
        <div className="stock-quote-price">
          <strong>{formatNumber(quote.price)}</strong>
          <span>{quote.currency}</span>
          <em className={positive ? "quote-up" : "quote-down"}>{signed(quote.changePercent)}</em>
        </div>
      </div>
      <div className="stock-summary-grid">
        <div><span>总市值</span><b>{marketCapText(quote)}</b></div>
        <div><span>PE</span><b>{formatNumber(quote.pe)}</b></div>
        <div><span>PB</span><b>{formatNumber(quote.pb)}</b></div>
        <div><span>52 周区间</span><b>{formatNumber(quote.low52)} – {formatNumber(quote.high52)}</b></div>
      </div>
      <div className="stock-summary-foot">
        <span>行情时间 {formatQuoteTime(quote.quoteTime) || "—"}</span>
        <span>{snapshot.sources.join(" · ")}</span>
      </div>
    </div>
  );
}

export function StockAnalysisApp({ user }: { user: Account }) {
  const [query, setQuery] = useState("");
  const [searchLocked, setSearchLocked] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<StockRef[]>([]);
  const [stock, setStock] = useState<StockRef | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [frameworkId, setFrameworkId] = useState("buffett");
  const [extraNotes, setExtraNotes] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [generationId, setGenerationId] = useState("");
  const [conversationId, setConversationId] = useState("");
  const [status, setStatus] = useState("");
  const [position, setPosition] = useState<number | undefined>();
  const [report, setReport] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeFramework = FRAMEWORKS.find((item) => item.id === frameworkId) ?? FRAMEWORKS[0];
  const scoreRows = useMemo(() => parseScoreRows(report), [report]);
  const verdict = useMemo(() => parseVerdict(report), [report]);
  const streaming = analyzing && (status === "QUEUED" || status === "RUNNING" || status === "CANCELLING");

  useEffect(() => {
    void Promise.all([
      requestJson<{ models: string[]; defaultModel?: string }>("/api/models").then((data) => {
        setModels(data.models);
        setModel(data.models.includes(data.defaultModel ?? "") ? data.defaultModel ?? "" : data.models[0] ?? "");
      }),
      requestJson<{ conversations: HistoryItem[] }>("/api/stocks/history").then((data) => setHistory(data.conversations)),
    ]).catch((reason) => setError(readableError(reason)));
  }, []);

  useEffect(() => {
    if (searchLocked) return;
    const keyword = query.trim();
    if (!keyword) {
      setResults([]);
      setSearching(false);
      return;
    }
    if (searchTimer.current) clearTimeout(searchTimer.current);
    setSearching(true);
    searchTimer.current = setTimeout(async () => {
      try {
        const data = await requestJson<{ results: StockRef[] }>(`/api/stocks/search?q=${encodeURIComponent(keyword)}`);
        setResults(data.results);
      } catch (reason) {
        setQuoteError(readableError(reason));
      } finally {
        setSearching(false);
      }
    }, 280);
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); };
  }, [query, searchLocked]);

  useEffect(() => {
    if (!generationId) return;
    const source = new EventSource(`/api/generations/${generationId}/events`);
    source.onmessage = (message) => {
      const event = JSON.parse(message.data) as GenerationEvent;
      if (event.type === "snapshot") setReport(event.content ?? "");
      if (event.type === "queued" || event.type === "position") {
        setStatus("QUEUED");
        setPosition(event.position);
      }
      if (event.type === "started") {
        setStatus("RUNNING");
        setPosition(undefined);
      }
      if (event.type === "cancelling") setStatus("CANCELLING");
      const terminal: Record<string, string> = {
        completed: "COMPLETED", failed: "FAILED", cancelled: "CANCELLED", expired: "EXPIRED", quota_exceeded: "QUOTA_EXCEEDED",
      };
      const next = terminal[event.type];
      if (!next) return;
      source.close();
      setStatus(next);
      setAnalyzing(false);
      if (event.error) setError(event.error);
      if (next === "COMPLETED") {
        void requestJson<{ conversations: HistoryItem[] }>("/api/stocks/history").then((data) => setHistory(data.conversations)).catch(() => {});
      }
    };
    source.onerror = () => { /* EventSource reconnects automatically */ };
    return () => source.close();
  }, [generationId]);

  async function chooseStock(item: StockRef) {
    setSearchLocked(true);
    setQuery(`${item.name}  ${item.code}`);
    setResults([]);
    setStock(item);
    setSnapshot(null);
    setQuoteError("");
    setQuoteLoading(true);
    try {
      const params = new URLSearchParams({ market: item.market, code: item.code, name: item.name, symbol: item.tencentSymbol, ...(item.exchange ? { exchange: item.exchange } : {}) });
      const data = await requestJson<{ snapshot: Snapshot }>(`/api/stocks/quote?${params.toString()}`);
      setSnapshot(data.snapshot);
    } catch (reason) {
      setQuoteError(readableError(reason));
    } finally {
      setQuoteLoading(false);
    }
  }

  async function startAnalysis() {
    if (!stock || !snapshot || !model || analyzing) return;
    setAnalyzing(true);
    setError("");
    setReport("");
    setGenerationId("");
    setConversationId("");
    setStatus("QUEUED");
    setPosition(undefined);
    try {
      const data = await requestJson<{ generationId: string; conversationId: string; status: string; position?: number }>("/api/stocks/analyze", "POST", {
        stock: { market: stock.market, code: stock.code, name: stock.name, tencentSymbol: stock.tencentSymbol, exchange: stock.exchange },
        frameworkId,
        model,
        extraNotes: extraNotes.trim() || undefined,
      });
      setGenerationId(data.generationId);
      setConversationId(data.conversationId);
      setStatus(data.status);
      setPosition(data.position);
    } catch (reason) {
      setAnalyzing(false);
      setStatus("");
      setError(readableError(reason));
    }
  }

  async function copyReport() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("复制失败，请手动选择文本。");
    }
  }

  function downloadReport() {
    if (!report) return;
    const blob = new Blob([report], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${snapshot?.stock.name ?? "股票"}-${activeFramework.name}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="analysis-page">
      <header className="analysis-nav">
        <a className="analysis-brand" href="/chat">
          <span className="brand-mark">见</span>
          <span className="brand-word">长见 LONG VIEW<small>股票分析</small></span>
        </a>
        <div className="analysis-nav-actions">
          <a className="analysis-back" href="/financial-reports"><FileText size={14} />财报排雷</a>
          <a className="analysis-back" href="/chat"><ArrowLeft size={15} />返回对话</a>
          <span className="analysis-user">{user.email}</span>
        </div>
      </header>

      <div className="analysis-container">
        <section className="analysis-hero">
          <span className="analysis-eyebrow">FRAMEWORK-DRIVEN RESEARCH</span>
          <h1>输入一家公司，<em>用框架看透它</em></h1>
          <p>长见会先抓取实时行情与财报数据，再按你选择的投资框架，让模型给出一份有结论、有证据、有风险清单的研究报告。</p>
          <div className="stock-search">
            <div className={`stock-search-box ${quoteLoading ? "is-loading" : ""}`}>
              <Search size={18} />
              <input
                aria-label="股票名称或代码"
                placeholder="输入股票名称或代码，如：贵州茅台、腾讯控股、AAPL"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchLocked(false);
                  setStock(null);
                  setSnapshot(null);
                  setQuoteError("");
                }}
              />
              {searching && <LoaderCircle className="search-spinner" size={16} />}
              {!!query && <button className="stock-search-clear" aria-label="清空搜索" onClick={() => { setQuery(""); setSearchLocked(false); setStock(null); setSnapshot(null); setResults([]); }}><X size={15} /></button>}
            </div>
            {!!results.length && !searchLocked && (
              <div className="stock-results" role="listbox" aria-label="股票搜索结果">
                {results.map((item) => (
                  <button key={`${item.market}:${item.code}`} className="stock-result" onClick={() => void chooseStock(item)}>
                    <span className="stock-result-main"><strong>{item.name}</strong><small>{item.code} · {item.exchange || marketNames[item.market]}</small></span>
                    <span className="stock-result-market">{marketNames[item.market]}</span>
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            )}
            {!results.length && !searchLocked && query.trim() && !searching && !quoteLoading && !stock && (
              <div className="stock-results stock-empty">没有找到匹配的股票，试试输入完整名称或代码。</div>
            )}
          </div>
          {!stock && (
            <div className="stock-examples">
              <span>试试：</span>
              {["贵州茅台", "腾讯控股", "苹果", "英伟达"].map((name) => (
                <button key={name} onClick={() => { setQuery(name); setSearchLocked(false); }}>{name}</button>
              ))}
            </div>
          )}
          {quoteError && <div className="analysis-inline-error" role="alert">{quoteError}</div>}
          {snapshot && <QuoteCard snapshot={snapshot} />}
        </section>

        {stock && <ValuationCharts key={`${stock.market}:${stock.code}:${stock.tencentSymbol}`} stock={stock} />}

        <section className="analysis-section">
          <div className="analysis-section-head">
            <div><span className="analysis-section-index">01</span><h2>选择分析框架</h2></div>
            <p>框架决定模型先问什么问题。选一个与你当前决策最匹配的。</p>
          </div>
          <div className="framework-grid">
            {FRAMEWORKS.map((item) => (
              <button key={item.id} className={`framework-card ${frameworkId === item.id ? "is-selected" : ""}`} onClick={() => setFrameworkId(item.id)} aria-pressed={frameworkId === item.id}>
                <span className="framework-short">{item.short}</span>
                <span className="framework-copy"><strong>{item.name}</strong><small>{item.tagline}</small><em>{item.description}</em></span>
                {frameworkId === item.id && <span className="framework-check"><Check size={14} /></span>}
              </button>
            ))}
          </div>
        </section>

        <section className="analysis-section analysis-config-section">
          <div className="analysis-section-head">
            <div><span className="analysis-section-index">02</span><h2>补充资料与模型</h2></div>
            <p>财报、估值假设、你的持仓成本或其他上下文都可以放进来。</p>
          </div>
          <div className="analysis-config">
            <label className="analysis-notes">
              <span>补充资料 <small>可选</small></span>
              <textarea value={extraNotes} onChange={(event) => setExtraNotes(event.target.value)} placeholder="例如：我关注的是未来 5 年的自由现金流；当前持仓成本 1450 元；补充年报中的分部收入……" rows={4} maxLength={4000} />
            </label>
            <div className="analysis-side-config">
              <label>
                <span>分析模型</span>
                <div className="analysis-select-wrap">
                  <Sparkles size={15} /><select aria-label="分析模型" value={model} onChange={(event) => setModel(event.target.value)} disabled={!models.length || analyzing}>
                    {!models.length && <option value="">暂无可用模型</option>}
                    {models.map((item) => <option key={item}>{item}</option>)}
                  </select><ChevronDown size={13} />
                </div>
              </label>
              <div className={`analysis-framework-brief ${frameworkId === "buffett" ? "brief-green" : ""}`}>
                <span>当前框架</span>
                <strong>{activeFramework.name}</strong>
                <small>{activeFramework.tagline}</small>
              </div>
            </div>
          </div>
        </section>

        <div className="analysis-submit-row">
          <button className="analysis-submit" disabled={!snapshot || !model || analyzing} onClick={() => void startAnalysis()}>
            {analyzing ? <><LoaderCircle className="submit-spinner" size={17} />正在分析…</> : <><LineChart size={17} />开始分析<ArrowRight size={16} /></>}
          </button>
          <span>分析会消耗 1 条今日额度 · 行情与财报仅供研究参考</span>
        </div>

        {(analyzing || report || error) && (
          <section className="analysis-report-card" aria-live="polite">
            <div className="analysis-report-top">
              <div>
                <span className="analysis-section-index">REPORT</span>
                <h2>{snapshot?.stock.name || "分析报告"}</h2>
                <p>{activeFramework.name} · {snapshot?.stock.code || ""}</p>
              </div>
              <div className="analysis-report-actions">
                {status === "QUEUED" && <span className="report-status report-status-queued"><span className="status-dot" />排队中{position ? ` · 第 ${position} 位` : ""}</span>}
                {status === "RUNNING" && <span className="report-status report-status-running"><span className="status-dot" />生成中</span>}
                {status === "COMPLETED" && <span className="report-status report-status-done"><span className="status-dot" />已完成</span>}
                {status === "FAILED" && <span className="report-status report-status-failed"><span className="status-dot" />未完成</span>}
                {!!report && <><button className="report-action" onClick={() => void copyReport()}>{copied ? "已复制" : "复制"}</button><button className="report-action" onClick={downloadReport}><Download size={14} />下载</button></>}
                {conversationId && status === "COMPLETED" && <a className="report-action report-action-link" href={`/chat?c=${conversationId}`}>继续对话</a>}
              </div>
            </div>
            {!!verdict && <div className={`report-verdict ${verdict.includes("✅") ? "verdict-pass" : verdict.includes("❌") ? "verdict-fail" : "verdict-gray"}`}>{verdict}</div>}
            {!!scoreRows.length && (
              <div className="score-grid">
                {scoreRows.map((row) => (
                  <div className="score-card" key={row.label}>
                    <span>{row.label}</span>
                    <strong className="score-stars">{"★".repeat(row.score)}<i>{"★".repeat(Math.max(0, 5 - row.score))}</i></strong>
                    <small>{row.note}</small>
                  </div>
                ))}
              </div>
            )}
            {error && <div className="analysis-inline-error" role="alert">{error}</div>}
            {!report && analyzing && (
              <div className="report-skeleton">
                <span /><span /><span /><span /><span />
                <p>{status === "QUEUED" ? "任务已进入队列，轮到你时会自动开始。" : "模型正在阅读数据并组织报告…"}</p>
              </div>
            )}
            {!!report && <MarkdownReport content={report} streaming={streaming} />}
          </section>
        )}
      </div>

      <aside className="analysis-history">
        <div className="history-head"><span>最近分析</span><span>{history.length}</span></div>
        {history.length ? history.map((item) => (
          <a key={item.id} className="history-item" href={`/chat?c=${item.id}`}>
            <span>{item.title.replace(/^股票分析 · /, "")}</span>
            <small>{new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(new Date(item.updatedAt))}</small>
          </a>
        )) : <p className="history-empty">还没有分析记录</p>}
        <div className="history-note">数据来源<br />腾讯行情 · 东方财富 · StockAnalysis</div>
      </aside>
    </main>
  );
}
