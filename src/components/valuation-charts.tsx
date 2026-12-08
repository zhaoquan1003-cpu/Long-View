"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AlertCircle, Info, LoaderCircle, RefreshCw } from "lucide-react";
import type { MonthlyValuationPoint, MultipleSummary, ReferencePrices, ValuationChartData } from "@/lib/valuation";

type Stock = { market: "A" | "HK" | "US"; code: string; name: string; tencentSymbol: string };
type Metric = "pe" | "pb";
type ReferenceKey = keyof ReferencePrices;
type Coverage = { start: string; end: string; months: number };

const LEVELS: { key: ReferenceKey; label: string; color: string }[] = [
  { key: "upper2", label: "+2σ", color: "#b77a2d" },
  { key: "upper1", label: "+1σ", color: "#52958a" },
  { key: "mean", label: "均值", color: "#b57583" },
  { key: "lower1", label: "−1σ", color: "#6c6c96" },
  { key: "lower2", label: "−2σ", color: "#b0a64e" },
];
const SHAPES = ["极瘦", "偏瘦", "适中", "偏胖", "极胖"];
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;
const format = (value: number | null | undefined, digits = 2) => finite(value) ? value.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: 0 }) : "—";
const dateNumber = (value: string) => Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
const monthNumber = (value: string) => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7));
const coverageText = (value: Coverage | null) => value ? `${value.start.slice(0, 7)} 至 ${value.end.slice(0, 7)} · ${value.months} 个月` : "暂无有效区间";

function currentShape(summary: MultipleSummary | null) {
  if (!summary || !positive(summary.current)) return null;
  if (summary.current > summary.upper2) return 4;
  if (summary.current > summary.upper1) return 3;
  // Negative mathematical cutoffs remain meaningful for classification even though
  // their price/multiple curves are deliberately omitted from the chart.
  if (summary.current < summary.mean - 2 * summary.standardDeviation) return 0;
  if (summary.current < summary.mean - summary.standardDeviation) return 1;
  return 2;
}

function reference(point: MonthlyValuationPoint, metric: Metric) {
  return metric === "pe" ? point.peReference : point.pbReference;
}

function isCoverage(value: unknown, nullable = true): value is Coverage | null {
  if (value === null) return nullable;
  if (!value || typeof value !== "object") return false;
  const coverage = value as Coverage;
  return typeof coverage.start === "string" && typeof coverage.end === "string" && Number.isFinite(dateNumber(coverage.start)) && Number.isFinite(dateNumber(coverage.end)) && Number.isInteger(coverage.months) && coverage.months > 0;
}

function isReference(value: unknown): value is ReferencePrices | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const prices = value as ReferencePrices;
  return positive(prices.mean) && positive(prices.upper1) && positive(prices.upper2) && (prices.lower1 === null || positive(prices.lower1)) && (prices.lower2 === null || positive(prices.lower2));
}

function isSummary(value: unknown): value is MultipleSummary | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const summary = value as MultipleSummary;
  return isReference(summary) && finite(summary.standardDeviation) && summary.standardDeviation >= 0 && (summary.current === null || positive(summary.current)) && (summary.currentDate === null || typeof summary.currentDate === "string") && (summary.percentile === null || finite(summary.percentile) && summary.percentile >= 0 && summary.percentile <= 100) && [summary.count, summary.observedCount, summary.estimatedCount].every((count) => Number.isInteger(count) && count >= 0) && isCoverage(summary.coverage, false);
}

function isChartData(value: unknown, stock: Stock): value is ValuationChartData {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<ValuationChartData>;
  if (data.market !== stock.market || data.code !== stock.code || typeof data.available !== "boolean") return false;
  if (!Array.isArray(data.points) || !Array.isArray(data.sources) || !Array.isArray(data.warnings) || ![...data.sources, ...data.warnings].every((item) => typeof item === "string")) return false;
  if (typeof data.name !== "string" || data.windowYears !== 20 || !data.requestedCoverage || typeof data.requestedCoverage.start !== "string" || typeof data.requestedCoverage.end !== "string" || !Number.isFinite(dateNumber(data.requestedCoverage.start)) || !Number.isFinite(dateNumber(data.requestedCoverage.end)) || typeof data.asOf !== "string" || !Number.isFinite(dateNumber(data.asOf)) || typeof data.caveat !== "string") return false;
  if (!isSummary(data.pe) || !isSummary(data.pb) || ![data.priceCoverage, data.peCoverage, data.pbCoverage].every((coverage) => isCoverage(coverage)) || typeof data.caveat !== "string") return false;
  return data.points.every((point, index) => point && typeof point.date === "string" && Number.isFinite(dateNumber(point.date)) && positive(point.close) && (point.pe === null || positive(point.pe)) && (point.pb === null || positive(point.pb)) && isReference(point.peReference) && isReference(point.pbReference) && typeof point.peEstimated === "boolean" && typeof point.pbEstimated === "boolean" && (index === 0 || monthNumber(point.date) > monthNumber(data.points![index - 1].date)));
}

async function loadHistory(stock: Stock, signal: AbortSignal) {
  const params = new URLSearchParams({ market: stock.market, code: stock.code, symbol: stock.tencentSymbol, name: stock.name });
  const response = await fetch(`/api/stocks/valuation-history?${params}`, { credentials: "same-origin", cache: "no-store", signal });
  if (response.status === 401) {
    window.location.replace("/login");
    throw new Error("登录已过期，请重新登录。");
  }
  const text = await response.text();
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { throw new Error("历史数据服务返回了空白或不完整的结果，请重新加载。"); }
  if (!response.ok) {
    const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string" ? payload.error : "历史估值暂时未能加载，请稍后重试。";
    throw new Error(message);
  }
  const result = payload && typeof payload === "object" && "valuation" in payload ? payload.valuation : payload;
  if (!isChartData(result, stock)) throw new Error("历史估值数据不完整或与所选股票不一致，请重新加载。");
  return result;
}

export function ValuationCharts({ stock }: { stock: Stock }) {
  const [data, setData] = useState<ValuationChartData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 65_000);
    setData(null);
    setError("");
    setLoading(true);
    void loadHistory(stock, controller.signal).then((result) => {
      if (active) setData(result);
    }).catch((reason: unknown) => {
      if (!active) return;
      setError(timedOut ? "历史数据加载超时，请稍后重新加载。" : reason instanceof Error && reason.name !== "AbortError" ? reason.message : "历史数据暂时不可用，请重新加载。");
    }).finally(() => {
      clearTimeout(timer);
      if (active) setLoading(false);
    });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [stock.market, stock.code, stock.name, stock.tencentSymbol, retry]);

  return (
    <section className="valuation-section" aria-label={`${stock.name}二十年PE和PB估值通道`} data-testid="valuation-section">
      <div className="valuation-section-heading">
        <div><span className="analysis-eyebrow">VALUATION PERSPECTIVE</span><h2>20 年估值通道 <em>一眼看胖瘦</em></h2></div>
        <span className="valuation-period">月度 · 全区间均值 ± 1σ / 2σ</span>
      </div>
      <p className="valuation-intro">把历史 PE、PB 的五档倍数，换算为每个月的对应股价，观察今天站在历史的什么位置。</p>
      {loading && <div className="valuation-state" role="status"><LoaderCircle size={20} className="valuation-spinner" /><div><strong>正在整理 {stock.name} 的历史估值</strong><p>首次加载可能需要一些时间；图表独立加载，不消耗 AI 分析额度。</p></div></div>}
      {!loading && error && <div className="valuation-state valuation-error" role="alert"><AlertCircle size={20} /><div><strong>估值通道暂时未能加载</strong><p>{error}</p></div><button type="button" onClick={() => setRetry((value) => value + 1)}><RefreshCw size={14} />重新加载</button></div>}
      {!loading && data && (!data.available || !data.points.length) && (
        <div className="valuation-state"><Info size={20} /><div><strong>{stock.market === "A" ? "暂时没有足够的历史估值数据" : "该市场暂未接入历史估值通道"}</strong><p>{data.warnings.join(" ") || data.caveat || "数据不足时不会补造历史曲线。"}</p></div></div>
      )}
      {!loading && data && data.available && data.points.length > 0 && <>
        <div className="valuation-coverage"><span>目标 20 年</span><strong>实际股价：{coverageText(data.priceCoverage)}</strong><small>数据截止 {data.asOf.slice(0, 10)}</small></div>
        {!!data.warnings.length && <div className="valuation-notice"><Info size={15} /><div>{data.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div></div>}
        <div className="valuation-charts">
          <ValuationChart metric="pe" points={data.points} summary={data.pe} coverage={data.peCoverage} name={stock.name} />
          <ValuationChart metric="pb" points={data.points} summary={data.pb} coverage={data.pbCoverage} name={stock.name} />
        </div>
      </>}
      {!loading && data && <details className="valuation-method">
        <summary>计算口径与数据来源</summary>
        <p>取目标近 20 年内的可用月度样本，按全部有效正估值计算算术均值与总体标准差（σ），全图使用同一组倍数。PE 参考股价 = 倍数 × 当月 EPS（TTM）；PB 参考股价 = 倍数 × 当月每股净资产。纵轴为股价（元），不是估值倍数。</p>
        <p>“原始观测”是数据源直接提供的历史倍数；“财报重建”是由可用历史财报与股价计算的估算值。覆盖不足 20 年时只显示实际区间；缺失月份断开，负倍数下轨不绘制，最新月份估值失效时不沿用旧值。末月可能尚未结束。</p>
        <p>{data.caveat} “胖瘦”只表示相对自身历史均值的位置，不代表内在价值或买卖建议。</p>
        <p>请求区间：{data.requestedCoverage.start} 至 {data.requestedCoverage.end}；数据截止：{data.asOf}。</p>
        {!!data.sources.length && <p>来源：{data.sources.join("；")}</p>}
      </details>}
    </section>
  );
}

function ValuationChart({ metric, points, summary, coverage, name }: { metric: Metric; points: MonthlyValuationPoint[]; summary: MultipleSummary | null; coverage: Coverage | null; name: string }) {
  const label = metric.toUpperCase();
  const id = useId().replace(/:/g, "");
  const plotRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [selected, setSelected] = useState(points.length - 1);
  const [interacting, setInteracting] = useState(false);
  const focused = useRef(false);
  useEffect(() => {
    const element = plotRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const height = width < 540 ? 270 : 310;
  const margin = { left: width < 540 ? 43 : 55, right: 17, top: 20, bottom: 34 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const start = dateNumber(points[0].date);
  const end = dateNumber(points[points.length - 1].date);
  const span = Math.max(86_400_000, end - start);
  const x = (date: string) => margin.left + (points.length === 1 ? innerWidth / 2 : (dateNumber(date) - start) / span * innerWidth);
  const chartValues = points.flatMap((point) => [point.close, ...Object.values(reference(point, metric) ?? {})]).filter(positive);
  const maximum = Math.max(1, ...chartValues) * 1.08;
  const y = (value: number) => margin.top + innerHeight * (1 - value / maximum);
  const point = points[Math.min(selected, points.length - 1)];
  const latestPoint = points[points.length - 1];
  const refs = reference(point, metric);
  const latestMultiple = latestPoint[metric];
  const shape = summary?.currentDate === latestPoint.date && summary.current === latestMultiple ? currentShape(summary) : null;
  const isEstimated = metric === "pe" ? point.peEstimated : point.pbEstimated;
  const currentMultiple = point[metric];
  const hasOmitted = !!summary && (summary.lower1 === null || summary.lower2 === null);
  const constant = !!summary && summary.standardDeviation <= Math.max(1, summary.mean) * 1e-10;

  function linePath(getValue: (value: MonthlyValuationPoint) => number | null | undefined) {
    let previous: MonthlyValuationPoint | null = null;
    return points.map((item) => {
      const value = getValue(item);
      if (!positive(value)) { previous = null; return ""; }
      const connected = previous && monthNumber(item.date) - monthNumber(previous.date) === 1;
      previous = item;
      return `${connected ? "L" : "M"}${x(item.date).toFixed(2)},${y(value).toFixed(2)}`;
    }).join(" ");
  }

  function selectAt(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const position = (event.clientX - rect.left) / rect.width * width;
    let nearest = 0;
    for (let index = 1; index < points.length; index++) {
      if (Math.abs(x(points[index].date) - position) < Math.abs(x(points[nearest].date) - position)) nearest = index;
    }
    setSelected(nearest);
    setInteracting(true);
  }

  function moveSelection(event: KeyboardEvent<HTMLDivElement>) {
    const delta: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1, PageUp: -12, PageDown: 12 };
    if (!(event.key in delta) && event.key !== "Home" && event.key !== "End" && event.key !== "Escape") return;
    event.preventDefault();
    if (event.key === "Escape") { setInteracting(false); return; }
    setSelected((current) => Math.max(0, Math.min(points.length - 1, event.key === "Home" ? 0 : event.key === "End" ? points.length - 1 : current + delta[event.key])));
    setInteracting(true);
  }

  const selectedText = `${point.date}，收盘价 ${format(point.close)} 元，${label} ${format(currentMultiple)} 倍${positive(currentMultiple) ? isEstimated ? "，财报重建" : "，原始观测" : "，估值不可用"}`;
  const ticks = width < 540 ? 3 : 5;
  const xTicks = points.length === 1 ? [start] : Array.from({ length: ticks }, (_, index) => start + (end - start) * index / (ticks - 1));

  return (
    <article className="valuation-card" data-testid={`valuation-${metric}`}>
      <div className="valuation-card-head">
        <div className="valuation-card-title"><span className="valuation-metric">{label}</span><div><h3>{metric === "pe" ? "市盈率估值通道" : "市净率估值通道"}</h3><p>{metric === "pe" ? "基于过去 12 个月盈利" : "基于每股净资产"}</p></div></div>
        <div className="valuation-current"><span>最新 {label}</span><strong>{format(latestMultiple)}<small>{positive(latestMultiple) ? "×" : ""}</small></strong><em className={`valuation-shape valuation-shape-${shape ?? "none"}`}>{!positive(latestMultiple) ? "暂无有效估值" : shape === null ? "样本不足" : SHAPES[shape]}</em></div>
      </div>
      <div className="valuation-range" aria-label={shape === null ? "最新估值不可用" : `当前估值${SHAPES[shape]}`}>
        {SHAPES.map((item, index) => <span key={item} className={`${index === shape ? "is-active" : ""} range-${index}`}>{item}{index === shape && <i aria-hidden="true" />}</span>)}
      </div>
      <div className="valuation-chart-meta"><span>价格 / 元 · 不复权月收盘</span><span>{summary?.percentile == null ? "历史排名暂无" : `历史排名 ${format(summary.percentile, 1)}%`}</span></div>
      <div
        ref={plotRef} className="valuation-plot" tabIndex={0} role="slider" aria-label={`${name} ${label}估值图，左右方向键选择月份`}
        aria-valuemin={0} aria-valuemax={points.length - 1} aria-valuenow={Math.min(selected, points.length - 1)} aria-valuetext={selectedText}
        aria-describedby={`${id}-instructions ${id}-caption`} onKeyDown={moveSelection}
        onPointerMove={(event) => { if (event.pointerType !== "touch") selectAt(event); }} onPointerDown={selectAt} onPointerLeave={(event) => { if (!focused.current && event.pointerType !== "touch") setInteracting(false); }}
        onFocus={() => { focused.current = true; setInteracting(true); }} onBlur={() => { focused.current = false; setInteracting(false); }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} role="img" aria-labelledby={`${id}-title ${id}-description`}>
          <title id={`${id}-title`}>{name} {label} 历史估值参考股价与实际收盘价</title>
          <desc id={`${id}-description`}>实线为股价；其余曲线为历史全区间均值与正负一、两个标准差倍数换算的参考股价。缺失月份不连线。</desc>
          <defs><clipPath id={`${id}-clip`}><rect x={margin.left - 3} y={margin.top - 3} width={innerWidth + 6} height={innerHeight + 6} /></clipPath></defs>
          {Array.from({ length: 5 }, (_, index) => {
            const value = maximum * index / 4;
            return <g key={index}><line x1={margin.left} x2={width - margin.right} y1={y(value)} y2={y(value)} stroke="#e8ece7" /><text x={margin.left - 10} y={y(value) + 3} textAnchor="end" className="valuation-axis">{format(value, maximum < 10 ? 2 : maximum < 100 ? 1 : 0)}</text></g>;
          })}
          {xTicks.map((time, index) => {
            const tickX = points.length === 1 ? margin.left + innerWidth / 2 : margin.left + innerWidth * index / (xTicks.length - 1);
            const tickLabel = new Date(time).toISOString().slice(0, end - start > 86_400_000 * 730 ? 4 : 7);
            return <text key={index} x={tickX} y={height - 10} textAnchor={index === 0 && xTicks.length > 1 ? "start" : index === xTicks.length - 1 && xTicks.length > 1 ? "end" : "middle"} className="valuation-axis">{tickLabel}</text>;
          })}
          <g clipPath={`url(#${id}-clip)`}>
            {LEVELS.filter((level) => summary && summary[level.key] !== null).map((level) => <path key={level.key} data-channel={level.key} d={linePath((item) => reference(item, metric)?.[level.key])} fill="none" stroke={level.color} strokeWidth={1.6} strokeLinejoin="round" />)}
            <path data-channel="close" d={linePath((item) => item.close)} fill="none" stroke="#223e39" strokeWidth={2.3} strokeLinejoin="round" />
            <line x1={x(point.date)} x2={x(point.date)} y1={margin.top} y2={height - margin.bottom} stroke="#9aa99e" strokeDasharray="3 4" opacity={interacting ? 0.8 : 0.35} />
            {LEVELS.map((level) => positive(refs?.[level.key]) ? <circle key={level.key} cx={x(point.date)} cy={y(refs![level.key]!)} r={interacting ? 3 : 2} fill={level.color} stroke="#fff" strokeWidth={1} /> : null)}
            <circle cx={x(point.date)} cy={y(point.close)} r={4} fill="#223e39" stroke="#fff" strokeWidth={1.5} />
          </g>
        </svg>
        {interacting && <div className={`valuation-tooltip ${x(point.date) < width / 2 ? "tooltip-right" : "tooltip-left"}`} role="tooltip">
          <strong>{point.date}</strong><div><span>收盘价</span><b>{format(point.close)} 元</b></div><div><span>{label}{positive(currentMultiple) && isEstimated ? "（重建）" : ""}</span><b>{format(currentMultiple)}{positive(currentMultiple) ? "×" : ""}</b></div>
          {LEVELS.map((level) => positive(refs?.[level.key]) && <div key={level.key}><span><i style={{ background: level.color }} />{level.label}参考价</span><b>{format(refs![level.key])}</b></div>)}
        </div>}
      </div>
      <div className="valuation-legend" aria-label={`${label}通道图例`}>
        <span><i style={{ background: "#223e39" }} /><b>收盘价</b></span>
        {LEVELS.map((level) => <span key={level.key} className={summary && summary[level.key] === null ? "is-omitted" : ""}><i style={{ background: level.color }} /><b>{level.label}</b><small>{summary && summary[level.key] !== null ? `${format(summary[level.key])}×` : "未绘制"}</small></span>)}
      </div>
      <div className="valuation-selected" role="status" aria-live="polite" aria-atomic="true"><span>{point.date}</span><span>收盘 <b>{format(point.close)}</b> 元</span><span>{label} <b>{format(currentMultiple)}</b>{positive(currentMultiple) ? `× · ${isEstimated ? "财报重建" : "原始观测"}` : " · 无有效估值"}</span></div>
      <div className="valuation-card-foot" id={`${id}-caption`}>
        <p>有效 {label} 区间：{coverageText(coverage)}{summary ? `；原始观测 ${summary.observedCount}、财报重建 ${summary.estimatedCount} 个样本。` : "。有效样本不足，暂不计算估值通道。"}</p>
        {summary && <p>均值 {format(summary.mean)}× · 标准差 {format(summary.standardDeviation)}×{summary.currentDate ? ` · 最新估值日期 ${summary.currentDate}` : " · 最新月份估值不可用"}。历史分位采用并列样本中秩；最低、最高样本分别为 0%、100%。胖瘦按均值 ±σ 分档。</p>}
        {constant && <p>本区间估值没有明显变化，通道线重合。</p>}
        {hasOmitted && <p>均值减标准差后非正的下轨不具备正估值意义，已省略。</p>}
      </div>
      <p className="valuation-instructions" id={`${id}-instructions`}>移动鼠标或轻触图表查看月份；聚焦图表后用 ← → 逐月查看，Home / End 跳至首尾。</p>
    </article>
  );
}
