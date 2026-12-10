"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, BookOpenText, CalendarDays, Check, ChevronDown, CircleHelp, Download, FileCheck2, FileText, LoaderCircle, Search, ShieldAlert, Sparkles, Upload, X } from "lucide-react";
import { MarkdownReport } from "./markdown-report";

type Account = { id: string; email: string; role: "ADMIN" | "USER" };
type Market = "A" | "HK" | "US";
type StockRef = { market: Market; code: string; name: string; exchange?: string; tencentSymbol: string };
type Quote = {
  market: Market;
  code: string;
  name: string;
  currency: string;
  price: number;
  changePercent: number | null;
  marketCap: number | null;
  marketCapUnit: string;
  pe: number | null;
  pb: number | null;
  high52: number | null;
  low52: number | null;
  quoteTime: string;
};
type Snapshot = { stock: StockRef; quote: Quote; sources: string[] };
type AnnualReport = {
  year: number;
  announcementId: string;
  announcementDate: string;
  title: string;
  sourceUrl?: string;
  status?: "available" | "cached" | "failed" | "unsupported";
  textCoverage?: number | null;
};
type LocalReport = { year: number; announcementId: string; announcementDate: string; title: string; sourceUrl?: string; status?: AnnualReport["status"]; upload?: File };
type HistoryItem = { id: string; title: string; createdAt: string; updatedAt: string };
type GenerationEvent = { type: string; content?: string; position?: number; error?: string };
type SectorType = "general" | "bank" | "insurance" | "securities" | "other-financial";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const SECTOR_TYPES: Array<{ value: SectorType; label: string; hint: string }> = [
  { value: "general", label: "普通工商企业", hint: "关注应收、存货、经营现金流、资本开支与负债结构。" },
  { value: "bank", label: "银行", hint: "重点看资产质量、拨备、资本充足、净息差和存贷款结构。" },
  { value: "insurance", label: "保险", hint: "重点看保险负债、投资资产、偿付能力与承保质量。" },
  { value: "securities", label: "证券", hint: "重点看自营风险、杠杆、流动性、经纪与资管业务质量。" },
  { value: "other-financial", label: "其他金融企业", hint: "使用金融企业审阅口径，对不适用指标明确标记。" },
];
const TERMINAL_STATUS: Record<string, string> = {
  completed: "COMPLETED", failed: "FAILED", cancelled: "CANCELLED", expired: "EXPIRED", quota_exceeded: "QUOTA_EXCEEDED",
};

function numberText(value: number | null | undefined, digits = 2) {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function quoteTime(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 14) return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)} ${digits.slice(8, 10)}:${digits.slice(10, 12)}`;
  return value || "—";
}

function readableError(error: unknown) {
  return error instanceof Error ? error.message : "请求未完成，请稍后重试。";
}

async function requestJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  if (response.status === 401) {
    window.location.replace("/login");
    throw new Error("登录已过期");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? "请求未完成，请稍后重试。");
  return data as T;
}

async function submitForm<T>(url: string, body: FormData): Promise<T> {
  const response = await fetch(url, { method: "POST", cache: "no-store", credentials: "same-origin", body });
  if (response.status === 401) {
    window.location.replace("/login");
    throw new Error("登录已过期");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? "请求未完成，请稍后重试。");
  return data as T;
}

function safeOfficialUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "static.cninfo.com.cn" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function dateOnly(value: string | undefined) {
  if (!value) return "公告日期未获取";
  const match = value.match(/^\d{4}-\d{2}-\d{2}/);
  return match?.[0] ?? value;
}

function fileSize(value: number) {
  return value >= 1024 * 1024 ? `${(value / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(value / 1024))} KB`;
}

function inferSectorType(name: string): SectorType {
  if (/银行/.test(name)) return "bank";
  if (/保险|人寿|财险|再保险/.test(name)) return "insurance";
  if (/证券|券商/.test(name)) return "securities";
  if (/金融|信托|期货|租赁|融资担保|资产管理/.test(name)) return "other-financial";
  return "general";
}

export function FinancialReportWorkbench({ user }: { user: Account }) {
  const [query, setQuery] = useState("");
  const [searchLocked, setSearchLocked] = useState(false);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<StockRef[]>([]);
  const [stock, setStock] = useState<StockRef | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [annualReports, setAnnualReports] = useState<AnnualReport[]>([]);
  const [selectedYears, setSelectedYears] = useState<number[]>([]);
  const [uploadedReports, setUploadedReports] = useState<Map<number, File>>(new Map());
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [annualLoading, setAnnualLoading] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [sectorType, setSectorType] = useState<SectorType>("general");
  const [manualYear, setManualYear] = useState("");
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
  const reportTokens = useRef(new Map<string, string>());

  const sector = SECTOR_TYPES.find((item) => item.value === sectorType) ?? SECTOR_TYPES[0];
  const streaming = analyzing && ["QUEUED", "RUNNING", "CANCELLING"].includes(status);
  const yearOptions = useMemo(() => [...annualReports].sort((left, right) => right.year - left.year), [annualReports]);
  const selectedReports = useMemo<LocalReport[]>(() => {
    const reports: LocalReport[] = [];
    for (const year of [...selectedYears].sort((left, right) => right - left)) {
      const official = annualReports.find((item) => item.year === year);
      const upload = uploadedReports.get(year);
      if (!official && !upload) continue;
      if (upload) {
        reports.push({
          year,
          announcementId: official?.announcementId ?? `upload-${stock?.code}-${year}`,
          announcementDate: official?.announcementDate ?? "",
          title: official?.title ?? `${year} 年年度报告（手动上传）`,
          sourceUrl: official?.sourceUrl,
          upload,
        });
        continue;
      }
      if (official) reports.push({ ...official });
    }
    return reports;
  }, [annualReports, selectedYears, uploadedReports, stock?.code]);
  const selectedUploads = selectedReports.filter((item) => item.upload);
  const selectedBytes = selectedUploads.reduce((total, item) => total + (item.upload?.size ?? 0), 0);
  const selectedReportYears = new Set(selectedReports.map((item) => item.year));
  const uploadErrors = selectedUploads.filter((item) => !item.upload || item.upload.size <= 0 || item.upload.size > MAX_FILE_BYTES || !/\.pdf$/i.test(item.upload.name));
  const unavailableReports = selectedReports.filter((item) => !item.upload && (item.status === "failed" || item.status === "unsupported"));
  const canAnalyze = !!snapshot && !!model && selectedReports.length > 0 && unavailableReports.length === 0 && !annualLoading && !quoteLoading && !analyzing && uploadErrors.length === 0;

  useEffect(() => {
    void Promise.all([
      requestJson<{ models: string[]; defaultModel?: string }>("/api/models").then((data) => {
        setModels(data.models);
        setModel(data.models.includes(data.defaultModel ?? "") ? data.defaultModel ?? "" : data.models[0] ?? "");
      }),
      requestJson<{ conversations: HistoryItem[] }>("/api/financial-reports/history").then((data) => setHistory(data.conversations)),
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
        setResults(data.results.filter((item) => item.market === "A"));
      } catch (reason) {
        setError(readableError(reason));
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
      const next = TERMINAL_STATUS[event.type];
      if (!next) return;
      source.close();
      setStatus(next);
      setAnalyzing(false);
      reportTokens.current.delete(generationId);
      if (event.error) setError(event.error);
      if (next === "COMPLETED") {
        void requestJson<{ conversations: HistoryItem[] }>("/api/financial-reports/history").then((data) => setHistory(data.conversations)).catch(() => {});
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
    setAnnualReports([]);
    setSelectedYears([]);
    setUploadedReports(new Map());
    setSectorType(inferSectorType(item.name));
    setManualYear("");
    setError("");
    setQuoteLoading(true);
    setAnnualLoading(true);
    const params = new URLSearchParams({ market: item.market, code: item.code, name: item.name, symbol: item.tencentSymbol, ...(item.exchange ? { exchange: item.exchange } : {}) });
    const quoteTask = requestJson<{ snapshot: Snapshot }>(`/api/stocks/quote?${params.toString()}`)
      .then((data) => setSnapshot(data.snapshot))
      .catch((reason) => setError(readableError(reason)))
      .finally(() => setQuoteLoading(false));
    const annualTask = requestJson<{ reports: AnnualReport[] }>(`/api/financial-reports/annual?code=${encodeURIComponent(item.code)}`)
      .then((data) => {
        const reports = [...data.reports].filter((report) => Number.isInteger(report.year) && report.year > 1900).sort((left, right) => right.year - left.year);
        setAnnualReports(reports);
        setSelectedYears(reports.filter((report) => report.status !== "failed" && report.status !== "unsupported").slice(0, 3).map((report) => report.year));
      })
      .catch((reason) => setError(readableError(reason)))
      .finally(() => setAnnualLoading(false));
    await Promise.all([quoteTask, annualTask]);
  }

  function clearStock() {
    setQuery("");
    setSearchLocked(false);
    setResults([]);
    setStock(null);
    setSnapshot(null);
    setAnnualReports([]);
    setSelectedYears([]);
    setUploadedReports(new Map());
    setManualYear("");
    setError("");
  }

  function toggleYear(year: number) {
    setError("");
    setSelectedYears((current) => current.includes(year) ? current.filter((item) => item !== year) : current.length >= 3 ? current : [...current, year]);
  }

  function addUpload(year: number, file: File | undefined) {
    if (!file) return;
    setError("");
    if (!/\.pdf$/i.test(file.name)) {
      setError("请上传 PDF 年报文件。");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(`${file.name} 超过单份 20 MB 限制，请上传压缩后的文字版年报。`);
      return;
    }
    if (!selectedYears.includes(year) && selectedYears.length >= 3) {
      setError("最多选择三份年报，请先取消一份已选年度。");
      return;
    }
    setUploadedReports((current) => new Map(current).set(year, file));
    setSelectedYears((current) => current.includes(year) ? current : [...current, year]);
  }

  function removeUpload(year: number) {
    setUploadedReports((current) => {
      const next = new Map(current);
      next.delete(year);
      return next;
    });
  }

  async function startAnalysis() {
    if (!canAnalyze || !stock) return;
    setAnalyzing(true);
    setError("");
    setReport("");
    setGenerationId("");
    setConversationId("");
    setStatus("QUEUED");
    setPosition(undefined);
    const form = new FormData();
    form.append("stock", JSON.stringify({ market: stock.market, code: stock.code, name: stock.name, tencentSymbol: stock.tencentSymbol, exchange: stock.exchange }));
    form.append("model", model);
    form.append("sectorType", sectorType);
    let uploadIndex = 0;
    form.append("reports", JSON.stringify(selectedReports.map((item) => item.upload
      ? { year: item.year, title: item.title, source: "upload", uploadIndex: uploadIndex++ }
      : { year: item.year, announcementId: item.announcementId, announcementDate: item.announcementDate, title: item.title, sourceUrl: item.sourceUrl })));
    selectedReports.forEach((item, index) => {
      if (item.upload) form.append("files[]", item.upload, item.upload.name);
    });
    try {
      const data = await submitForm<{ generationId: string; conversationId: string; status: string; position?: number }>("/api/financial-reports/analyze", form);
      reportTokens.current.set(data.generationId, data.conversationId);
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
    anchor.download = `${stock?.name ?? "上市公司"}-${selectedYears.slice().sort((left, right) => right - left).join("-")}-财报排雷.md`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function reportStatus(item: AnnualReport) {
    if (item.status === "cached") return { label: "已缓存", className: "" };
    if (item.status === "failed" || item.status === "unsupported") return { label: "可上传替代", className: "is-failed" };
    return { label: "官方年报", className: "" };
  }

  return (
    <main className="financial-page">
      <header className="financial-nav">
        <a className="financial-brand" href="/chat">
          <span className="brand-mark">见</span>
          <span className="brand-word">长见 LONG VIEW<small>财报排雷</small></span>
        </a>
        <div className="financial-nav-actions">
          <a className="financial-back" href="/analysis"><ArrowLeft size={15} />股票研究</a>
          <a className="financial-back" href="/chat">返回对话</a>
          <span className="financial-user">{user.email}</span>
        </div>
      </header>

      <div className="financial-container">
        <section className="financial-hero">
          <span className="financial-eyebrow">ANNUAL REPORT REVIEW</span>
          <h1>先查报表里的反证，<em>再决定研究深度</em></h1>
          <p>选择 A 股公司，长见会优先获取最近三份完整年报，结合行情与现有财务数据审阅三张报表、附注和跨年变化。异常线索提供对应年度与 PDF 页码，供你继续核实。</p>

          <div className="financial-search">
            <div className={`financial-search-box ${quoteLoading ? "is-loading" : ""}`}>
              <Search size={18} />
              <input
                aria-label="A股公司名称或代码"
                placeholder="输入 A 股公司名称或代码，如：贵州茅台、600519"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSearchLocked(false);
                  setStock(null);
                  setSnapshot(null);
                  setAnnualReports([]);
                  setSelectedYears([]);
                  setUploadedReports(new Map());
                  setError("");
                }}
              />
              {searching && <LoaderCircle className="financial-spinner" size={16} />}
              {!!query && <button type="button" className="financial-search-clear" aria-label="清空搜索" onClick={clearStock}><X size={15} /></button>}
            </div>
            {!!results.length && !searchLocked && (
              <div className="financial-search-results" role="listbox" aria-label="A股搜索结果">
                {results.map((item) => (
                  <button key={`${item.market}:${item.code}`} type="button" className="financial-search-result" onClick={() => void chooseStock(item)}>
                    <span className="financial-search-result-main"><strong>{item.name}</strong><small>{item.code} · {item.exchange || "A股"}</small></span>
                    <span className="financial-search-result-market">A股</span>
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            )}
            {!results.length && !searchLocked && query.trim() && !searching && !stock && (
              <div className="financial-search-results financial-search-empty">没有找到 A 股公司，请检查名称或代码。</div>
            )}
          </div>
          {!stock && (
            <div className="financial-examples">
              <span>试试</span>
              {["贵州茅台", "招商银行", "美的集团"].map((name) => (
                <button key={name} type="button" onClick={() => { setQuery(name); setSearchLocked(false); }}>{name}</button>
              ))}
            </div>
          )}
          {error && <div className="financial-error" role="alert"><AlertCircle size={15} />{error}</div>}
          {snapshot && (
            <div className="financial-quote">
              <div className="financial-quote-main">
                <span className="financial-quote-chip">A 股</span>
                <h2>{snapshot.stock.name}</h2>
                <span>{snapshot.stock.code} · {snapshot.stock.exchange || "A股"}</span>
                <strong>{numberText(snapshot.quote.price)} <small>{snapshot.quote.currency}</small></strong>
                <span className={(snapshot.quote.changePercent ?? 0) >= 0 ? "financial-up" : "financial-down"}>{snapshot.quote.changePercent == null ? "涨跌幅未获取" : `${snapshot.quote.changePercent > 0 ? "+" : ""}${numberText(snapshot.quote.changePercent)}%`}</span>
              </div>
              <div className="financial-quote-metrics">
                <span>市值 <b>{snapshot.quote.marketCap == null ? "—" : `${numberText(snapshot.quote.marketCap)} ${snapshot.quote.marketCapUnit}`}</b></span>
                <span>PE <b>{numberText(snapshot.quote.pe)}</b></span>
                <span>PB <b>{numberText(snapshot.quote.pb)}</b></span>
                <span>52 周 <b>{numberText(snapshot.quote.low52)} – {numberText(snapshot.quote.high52)}</b></span>
                <span>来源 <b>{snapshot.sources.join(" · ")}</b></span>
              </div>
              <div className="financial-quote-meta">行情时间 {quoteTime(snapshot.quote.quoteTime)}</div>
            </div>
          )}
        </section>

        {stock && (
          <>
            <section className="financial-section">
              <div className="financial-section-head">
                <div className="financial-section-title"><span className="financial-section-index">01</span><h2>选择年报范围</h2></div>
                <p>默认选择最近三份完整年度报告，可调整年度。官方报告已在服务器缓存时会直接复用。</p>
              </div>
              {annualLoading ? (
                <div className="financial-loading-row"><LoaderCircle className="financial-spinner" size={17} />正在查询 {stock.name} 的官方年报…</div>
              ) : annualReports.length ? (
                <div className="financial-report-grid">
                  {yearOptions.map((item) => {
                    const selected = selectedYears.includes(item.year);
                    const file = uploadedReports.get(item.year);
                    const sourceUrl = safeOfficialUrl(item.sourceUrl);
                    const state = reportStatus(item);
                    return (
                      <article key={`${item.year}:${item.announcementId}`} className={`financial-report-card ${selected ? "is-selected" : ""}`}>
                        <div className="financial-report-card-top">
                          <label className="financial-report-year">
                            <span><input type="checkbox" checked={selected} onChange={() => toggleYear(item.year)} disabled={!selected && selectedYears.length >= 3} /> 年度报告</span>
                            <strong>{item.year}</strong>
                          </label>
                          <span className={`financial-report-state ${state.className}`}><FileCheck2 size={12} />{file ? "使用上传文件" : state.label}</span>
                        </div>
                        <p className="financial-report-card-title">{item.title || `${item.year} 年年度报告`}</p>
                        <div className="financial-report-meta">
                          <span><CalendarDays size={12} />{dateOnly(item.announcementDate)}</span>
                          {sourceUrl && <a href={sourceUrl} target="_blank" rel="noreferrer noopener"><FileText size={12} />查看公告原文</a>}
                          {item.textCoverage != null && item.textCoverage < 0.95 ? <span className="financial-warning-coverage">上次覆盖 {Math.round(item.textCoverage * 100)}%，将重新检查并提示可用页面</span> : null}
                          {item.status === "failed" || item.status === "unsupported" ? <span><CircleHelp size={12} />官方版本无法解析，可上传替代</span> : null}
                        </div>
                        <label className="financial-report-upload">
                          <Upload size={13} />{file ? "更换此年度 PDF" : "上传此年度 PDF"}
                          <input aria-label={`上传 ${item.year} 年年报 PDF`} type="file" accept="application/pdf,.pdf" disabled={selectedYears.length >= 3 && !selected} onChange={(event) => { addUpload(item.year, event.target.files?.[0]); event.currentTarget.value = ""; }} />
                        </label>
                        {file && <div className="financial-file-item"><FileText size={13} /><span title={file.name}>{file.name}</span><b>{fileSize(file.size)}</b><button type="button" className="financial-icon-button" aria-label={`移除 ${item.year} 年上传文件`} onClick={() => removeUpload(item.year)}><X size={13} /></button></div>}
                        {!selected && <div className="financial-report-unselected">未纳入本次分析</div>}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="financial-empty-card">暂未获取到官方年报。可用下方上传入口手动添加文字版 PDF，再选择对应年度进行分析。</div>
              )}
              {annualReports.length > 0 && annualReports.length < 3 && <p className="financial-source-note">该公司目前可获取 {annualReports.length} 份完整年报，将按实际可用年度分析。</p>}
              {annualReports.length > 3 && <p className="financial-source-note">共找到 {annualReports.length} 份年报。最多选择三份进行跨年比较。</p>}
              {uploadErrors.length > 0 && <p className="financial-file-error" role="alert">{uploadErrors.map((item) => item.upload?.size ? `${item.upload.name} 超过单份 20 MB 限制或格式无效。` : "上传文件无效。")}</p>}

              <div className="financial-manual-upload">
                <div>
                  <strong>补充或替代缺失年报</strong>
                  <p>仅接受与所选公司对应的可复制文字 PDF，每份不超过 20 MB。上传文件只用于本次分析。</p>
                </div>
                <div className="financial-manual-upload-control">
                  <label htmlFor="financial-manual-year">年度</label>
                  <select id="financial-manual-year" value={manualYear} onChange={(event) => setManualYear(event.target.value)}>
                    <option value="">选择年报年度</option>
                    {Array.from({ length: 12 }, (_, index) => new Date().getFullYear() - 1 - index).map((year) => <option key={year} value={year}>{year} 年</option>)}
                  </select>
                  <label className="financial-manual-button" htmlFor="financial-manual-file"><Upload size={14} />选择 PDF</label>
                  <input
                    id="financial-manual-file"
                    aria-label="选择补充年报 PDF"
                    type="file"
                    accept="application/pdf,.pdf"
                    disabled={!manualYear}
                    onChange={(event) => {
                      const year = Number(manualYear);
                      if (Number.isInteger(year) && year > 1900) addUpload(year, event.currentTarget.files?.[0]);
                      else setError("请先选择年报年度。");
                      event.currentTarget.value = "";
                    }}
                  />
                </div>
              </div>
              {selectedUploads.length > 0 && <p className="financial-source-note">本次将使用 {selectedUploads.length} 份上传 PDF，共 {fileSize(selectedBytes)}。最多分析三份，超出年度需取消一份已选年报。</p>}
            </section>

            <section className="financial-section">
              <div className="financial-section-head">
                <div className="financial-section-title"><span className="financial-section-index">02</span><h2>设置分析口径</h2></div>
                <p>行业类型用于避免把普通企业的现金流和负债指标套用到金融企业。</p>
              </div>
              <div className="financial-config-grid">
                <div className="financial-panel">
                  <div className="financial-panel-head"><ShieldAlert size={15} />企业类型</div>
                  <label className="financial-sector-field">
                    <span>选择适用口径</span>
                    <div className="financial-select-wrap"><BookOpenText size={14} /><select aria-label="企业行业口径" value={sectorType} onChange={(event) => setSectorType(event.target.value as SectorType)}>{SECTOR_TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select><ChevronDown size={13} /></div>
                  </label>
                  <p className="financial-sector-note">{sector.hint}金融类分析会按相应业务特征解释报表，不适用的普通企业指标会明确标记。</p>
                </div>
                <div className="financial-panel">
                  <div className="financial-panel-head"><Sparkles size={15} />分析模型</div>
                  <label className="financial-sector-field">
                    <span>选择模型</span>
                    <div className="financial-model-select"><Sparkles size={14} /><select aria-label="财报分析模型" value={model} onChange={(event) => setModel(event.target.value)} disabled={!models.length || analyzing}>{!models.length && <option value="">暂无可用模型</option>}{models.map((item) => <option key={item}>{item}</option>)}</select><ChevronDown size={13} /></div>
                  </label>
                  <p className="financial-sector-note">完整讲解三张报表、附注和跨年变化。每次分析消耗 1 条今日额度。</p>
                </div>
              </div>
              <div className="financial-submit-row">
                <button type="button" className="financial-submit" disabled={!canAnalyze} onClick={() => void startAnalysis()}>
                  {analyzing ? <><LoaderCircle className="financial-spinner" size={16} />正在分析…</> : <><ShieldAlert size={16} />开始财报排雷<ArrowRight size={15} /></>}
                </button>
                <span className="financial-submit-note">已选 {selectedReportYears.size} 份年报 · 行情与财报仅用于研究，不构成投资建议</span>
              </div>
              {(analyzing || report || error) && (
                <section className="financial-report-card-live" aria-live="polite">
                  <div className="financial-report-top">
                    <div>
                      <span className="financial-section-index">REPORT</span>
                      <h2>{stock.name} · 财报排雷</h2>
                      <p>{selectedReports.map((item) => item.year).sort((left, right) => right - left).join(" / ")} 年 · {sector.label}</p>
                    </div>
                    <div className="financial-report-actions">
                      {status === "QUEUED" && <span className="financial-status"><i className="financial-status-dot" />排队中{position ? ` · 第 ${position} 位` : ""}</span>}
                      {status === "RUNNING" && <span className="financial-status"><i className="financial-status-dot" />生成中</span>}
                      {status === "CANCELLING" && <span className="financial-status"><i className="financial-status-dot" />正在停止</span>}
                      {status === "COMPLETED" && <span className="financial-status is-completed"><i className="financial-status-dot" />已完成</span>}
                      {status === "FAILED" && <span className="financial-status is-failed"><i className="financial-status-dot" />未完成</span>}
                      {status === "CANCELLED" && <span className="financial-status is-failed"><i className="financial-status-dot" />已取消</span>}
                      {status === "EXPIRED" && <span className="financial-status is-failed"><i className="financial-status-dot" />排队已过期</span>}
                      {status === "QUOTA_EXCEEDED" && <span className="financial-status is-failed"><i className="financial-status-dot" />今日额度已用完</span>}
                      {!!report && <><button type="button" className="financial-report-action" onClick={() => void copyReport()}>{copied ? <Check size={13} /> : <FileText size={13} />}{copied ? "已复制" : "复制"}</button><button type="button" className="financial-report-action" onClick={downloadReport}><Download size={13} />下载</button></>}
                      {conversationId && status === "COMPLETED" && <a className="financial-report-action" href={`/chat?c=${conversationId}`}>继续对话</a>}
                    </div>
                  </div>
                  {error && <div className="financial-error" role="alert"><AlertCircle size={15} />{error}</div>}
                  {!report && analyzing && <div className="financial-loading-row"><LoaderCircle className="financial-spinner" size={17} />{status === "QUEUED" ? "年报已进入队列，任务开始后会自动分析。" : "正在分段阅读报表、附注并核对跨年变化…"}</div>}
                  {!!report && <div className="financial-report-body"><MarkdownReport content={report} streaming={streaming} /></div>}
                </section>
              )}
            </section>
          </>
        )}

        <section className="financial-history">
          <div className="financial-history-head"><span>最近财报排雷</span><small>{history.length} 条记录</small></div>
          {history.length ? (
            <div className="financial-history-list">
              {history.map((item) => (
                <a className="financial-history-item" key={item.id} href={`/chat?c=${item.id}`}>
                  <strong>{item.title.replace(/^财报排雷 · /, "")}</strong>
                  <span>{new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "numeric", day: "numeric" }).format(new Date(item.updatedAt))} · 打开分析记录</span>
                </a>
              ))}
            </div>
          ) : <p className="financial-history-empty">还没有财报排雷记录。</p>}
        </section>
      </div>
    </main>
  );
}
