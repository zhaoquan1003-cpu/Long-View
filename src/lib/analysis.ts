import { formatQuoteTime, type StockSnapshot } from "@/lib/stocks";

export type FrameworkId = "buffett" | "four-masters" | "duan" | "quality";

export type AnalysisFramework = {
  id: FrameworkId;
  name: string;
  short: string;
  tagline: string;
  description: string;
  dimensions: string[];
  verdicts: string[];
  rules: string;
};

export const ANALYSIS_FRAMEWORKS: AnalysisFramework[] = [
  {
    id: "buffett",
    name: "巴菲特六关 Checklist",
    short: "六关",
    tagline: "能力圈 · 好生意 · 护城河 · 管理层 · 安全边际 · 纪律",
    description: "买入前先排除坏选择。六关全部通过，才进入深度研究。",
    dimensions: ["能力圈", "好生意", "护城河", "管理层", "安全边际", "纪律检查"],
    verdicts: ["✅ 通过 Checklist", "❌ 未通过 Checklist", "❓ 灰色地带"],
    rules: `你正在执行「巴菲特买入前六关 Checklist」。对每一关给出 ★1-5（只允许整星，不允许半星）并说明依据。

第一关｜能力圈：用一句话说清公司靠什么赚钱；10年后大概率还在做什么；决定成败的3个关键变量；对行业的认知是否足够深。
第二关｜好生意：ROE（5年趋势，>15%优秀、>20%卓越）、毛利率（>40%暗示定价权）、净利率、自由现金流（是否持续为正且接近净利润）、资本开支强度、有息负债/净利润（<3年）。逐项判断。
第三关｜护城河：品牌/定价权、转换成本、网络效应、规模效应、技术/专利壁垒。每条给出「具备/不具备/证据不足」及具体证据；判断过去5年变宽还是变窄；回答“给竞争对手100亿，能否复制这门生意”。
第四关｜管理层：诚实度（承诺vs交付）、资本配置（回购/分红/并购记录）、股东利益（持股/薪酬/减持）、所有者心态、公司治理、CEO离开后能否正常运转。发现诚信污点必须硬性否决。
第五关｜安全边际：PE(TTM)、前瞻PE（可得时）、PB、股息率、FCF Yield；与自身历史和同行对比；做乐观/中性/悲观三情景估算（缺数据时写清公式与假设，不要伪造结果）；回答“股价腰斩敢不敢加仓”。
第六关｜仓位与纪律：是否FOMO、是否因为别人推荐、停牌5年能否接受、能否用200字写清买入理由。

快速否决清单（触发任何一条，结论必须是否决或灰色）：说不清怎么赚钱；连续3年自由现金流为负且无改善；管理层有诚信污点；竞争优势正在被不可逆侵蚀；需要靠下一个接盘者出更高价赚钱；无法承受这笔投资归零；买入理由主要是别人都在买或最近涨得好；无法用200字以内写清买入理由。`,
  },
  {
    id: "four-masters",
    name: "四大师综合分析",
    short: "四师",
    tagline: "段永平 · 巴菲特 · 芒格 · 李录",
    description: "四个视角独立判断，保留分歧，再做综合。适合重要公司的深度研究。",
    dimensions: ["段永平·生意", "巴菲特·护城河", "巴菲特·估值", "芒格·逆向", "李录·长期", "综合判断"],
    verdicts: ["✅ 值得深入研究", "❌ 回避", "❓ 观察 / 灰色地带"],
    rules: `你正在执行「巴菲特-芒格-段永平-李录 四大师综合分析」。四个视角必须独立判断，不允许互相抄结论，最后再综合。

1. 段永平｜对的生意：一句话定义生意本质；收入结构和商业模式；用户为什么买、复购/粘性来自哪里；毛利率与同行差异的原因；经营杠杆；回答“这门生意到底好在哪”。
2. 巴菲特｜护城河：逐条验证品牌/定价权、转换成本、网络效应、规模效应、技术/专利壁垒；判断护城河过去5年变宽还是变窄；回答“10年后护城河还在吗，什么能摧毁它”。
3. 巴菲特｜财务与估值：收入、利润、ROE、毛利率、自由现金流质量；当前 PE/PB/股息率/FCF Yield；与自身历史和同行比较；三情景估值与安全边际。缺数据时明确写「未获取」，不得编造。
4. 芒格｜反过来想：列出公司可能失败的所有路径（概率/影响）；历史类比；叙事偏差、锚定、幸存者偏差；聪明人为什么会不买或做空。
5. 李录｜文明演进：行业是否处于文明级范式转移；TAM 与天花板；公司在价值链中的位置；20年后回看，它是“时代的标准石油”还是“昙花一现的3Com”。
6. 综合：明确写出四大师之间的分歧与共识，给出加权后的结论。不要把四种视角揉成一段没有张力的套话。`,
  },
  {
    id: "duan",
    name: "段永平 · 生意与企化",
    short: "段",
    tagline: "生意模式 · 差异化 · 企业文化 · 长期现金流",
    description: "先看懂生意，再谈价格。适合消费、互联网与制造业公司。",
    dimensions: ["生意模式", "差异化", "企业文化", "长期现金流", "价格", "重仓信心"],
    verdicts: ["✅ 看得懂且值得等", "❌ 不符合", "❓ 看不懂 / 需补充"],
    rules: `你正在执行「段永平 · 生意模式与企业文化」框架。核心问题不是“会不会涨”，而是“这是不是一门好生意、是不是对的人、价格是否合理”。

1. 生意模式：一句话说清公司靠什么赚钱；收入是一次性销售、复购、订阅还是平台抽成；客户为什么选它而不是替代品；10年后这门生意大概率是什么样。
2. 差异化：产品/服务与竞争对手的真正差异是什么；这种差异是用户能感知的，还是自我感动；有没有定价权；毛利率和费用结构是否证明差异化存在。
3. 企业文化：管理层是否本分、诚信、消费者导向；有没有清晰的“不为清单”；关键决策是否体现长期主义；员工和合作伙伴如何评价。
4. 长期现金流：生意的自由现金流特征；资本开支需求；应收/存货/预收反映的产业链地位；未来10年现金流能否大致看懂。
5. 价格：当前价格隐含了什么预期；用模糊的正确做大致估值；安全边际来自哪里；如果股价再跌30%，逻辑是否改变。
6. 重仓信心：敢不敢把可投资产的10%以上放在这家公司10年；如果明天停牌5年，是否还能睡得着；用200字说清买入理由。`,
  },
  {
    id: "quality",
    name: "去劣筛选 · 七条硬指标",
    short: "筛",
    tagline: "ROE · 毛利率 · 现金流 · 负债 · 成长 · 护城河 · 治理",
    description: "五分钟排除大多数平庸公司，只留下值得继续研究的候选。",
    dimensions: ["ROE", "毛利率", "现金流", "负债", "成长", "护城河", "治理"],
    verdicts: ["✅ 通过初筛", "❌ 淘汰", "❓ 观察"],
    rules: `你正在执行「去劣筛选 · 七条硬指标」。目标不是找到最便宜的公司，而是用最低成本排除不合格的公司。逐条给出「通过/不通过/数据不足」与依据。

1. ROE：过去5-10年平均 ROE > 15%，且不是靠高杠杆堆出来的。
2. 毛利率：> 30% 且稳定或上升，说明有定价权或成本优势。
3. 现金流：经营现金流/净利润长期 > 0.8，自由现金流持续为正。
4. 负债：有息负债/净利润 < 3年；资产负债率处于行业可接受水平。
5. 成长：过去5年收入与净利润有真实增长，不是靠并购或会计手段。
6. 护城河：至少一条可验证的护城河（品牌、转换成本、网络效应、规模、技术），且在变宽。
7. 治理：管理层无诚信污点，股东利益一致，关联交易和商誉风险可控。

七条中任意一条明确不通过，结论应为「淘汰」；两条以上数据不足，结论应为「观察」。不要用“行业特殊”轻易放过。`,
  },
];

export function getAnalysisFramework(id: string): AnalysisFramework {
  return ANALYSIS_FRAMEWORKS.find((item) => item.id === id) ?? ANALYSIS_FRAMEWORKS[0];
}

export type StockAnalysisContext = {
  version: number;
  frameworkId: FrameworkId;
  snapshot: StockSnapshot;
  extraNotes?: string;
  createdAt: string;
};

function fixed(value: number | null | undefined, digits = 2) {
  if (value == null || !Number.isFinite(value)) return "未获取";
  return value.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function currencyLabel(currency: string) {
  if (currency === "CNY") return "元";
  if (currency === "HKD") return "港元";
  if (currency === "USD") return "美元";
  return currency;
}

function amount(value: number | null | undefined, currency: string) {
  if (value == null || !Number.isFinite(value)) return "未获取";
  const unit = currencyLabel(currency);
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${fixed(value / 1e12)}万亿${unit}`;
  if (abs >= 1e8) return `${fixed(value / 1e8)}亿${unit}`;
  if (abs >= 1e4) return `${fixed(value / 1e4)}万${unit}`;
  return `${fixed(value)}${unit}`;
}

function percentage(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "未获取" : `${fixed(value, 2)}%`;
}

function signedPercentage(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value)) return "未获取";
  return `${value > 0 ? "+" : ""}${fixed(value, 2)}%`;
}

function financialLine(row: { period: string; revenue: number | null; revenueYoY?: number | null; netProfit: number | null; netProfitYoY?: number | null; roe?: number | null; grossMargin?: number | null; netMargin?: number | null; debtRatio?: number | null; eps?: number | null; bps?: number | null; ocfPerShare?: number | null; roic?: number | null; date?: string }, currency: string) {
  const items = [
    `营收 ${amount(row.revenue, currency)}${row.revenueYoY != null ? `（同比 ${signedPercentage(row.revenueYoY)}）` : ""}`,
    `归母净利 ${amount(row.netProfit, currency)}${row.netProfitYoY != null ? `（同比 ${signedPercentage(row.netProfitYoY)}）` : ""}`,
    row.roe != null ? `ROE ${percentage(row.roe)}` : null,
    row.grossMargin != null ? `毛利率 ${percentage(row.grossMargin)}` : null,
    row.netMargin != null ? `净利率 ${percentage(row.netMargin)}` : null,
    row.debtRatio != null ? `资产负债率 ${percentage(row.debtRatio)}` : null,
    row.eps != null ? `EPS ${fixed(row.eps)}` : null,
    row.bps != null ? `BPS ${fixed(row.bps)}` : null,
    row.ocfPerShare != null ? `每股经营现金流 ${fixed(row.ocfPerShare)}` : null,
    row.roic != null ? `ROIC ${percentage(row.roic)}` : null,
  ].filter(Boolean);
  return `${row.period}${row.date ? `（${row.date}）` : ""}：${items.join("；")}`;
}

export function buildStockDataBlock(snapshot: StockSnapshot, extraNotes?: string) {
  const { quote, fundamentals } = snapshot;
  const lines: string[] = [];
  lines.push("【行情快照】");
  lines.push(`公司：${snapshot.stock.name}（${snapshot.stock.code}，${snapshot.stock.exchange || snapshot.stock.market}）`);
  lines.push(`行情时间：${formatQuoteTime(quote.quoteTime) || snapshot.fetchedAt}`);
  lines.push(`最新价：${fixed(quote.price)} ${quote.currency}（${signedPercentage(quote.changePercent)}）`);
  if (quote.marketCap != null) lines.push(`总市值：${fixed(quote.marketCap)} ${quote.marketCapUnit}`);
  if (quote.pe != null) lines.push(`PE：${fixed(quote.pe)}`);
  if (quote.pb != null) lines.push(`PB：${fixed(quote.pb)}`);
  if (quote.high52 != null && quote.low52 != null) lines.push(`52周区间：${fixed(quote.low52)} – ${fixed(quote.high52)} ${quote.currency}`);
  lines.push(`数据来源：${snapshot.sources.join("、")}`);

  if (fundamentals) {
    lines.push("");
    lines.push(`【财务数据｜${fundamentals.source}｜币种：${fundamentals.currency}】`);
    if (fundamentals.latest) lines.push(financialLine(fundamentals.latest, fundamentals.currency));
    if (fundamentals.annual.length) {
      lines.push("年度数据：");
      for (const row of fundamentals.annual) lines.push(financialLine(row, fundamentals.currency));
    } else if (fundamentals.series) {
      const series = fundamentals.series;
      lines.push(`期间：${series.periods.join(" / ")}`);
      lines.push(`营业收入：${series.revenue.map((value) => amount(value, fundamentals.currency)).join(" / ")}`);
      if (series.grossProfit) lines.push(`毛利润：${series.grossProfit.map((value) => amount(value, fundamentals.currency)).join(" / ")}`);
      if (series.operatingIncome) lines.push(`营业利润：${series.operatingIncome.map((value) => amount(value, fundamentals.currency)).join(" / ")}`);
      lines.push(`净利润：${series.netIncome.map((value) => amount(value, fundamentals.currency)).join(" / ")}`);
      if (series.eps) lines.push(`EPS：${series.eps.map((value) => fixed(value)).join(" / ")}`);
    }
  } else {
    lines.push("");
    lines.push("【财务数据】未获取到结构化财报数据。涉及具体财务数字时必须标注为「估计/未核实」，不得编造精确数字；可以基于商业常识做定性判断，但必须说明依据不足。");
  }

  if (extraNotes?.trim()) {
    lines.push("");
    lines.push("【用户补充资料】");
    lines.push(extraNotes.trim());
  }
  return lines.join("\n");
}

export function buildStockInstructions(context: StockAnalysisContext) {
  const framework = getAnalysisFramework(context.frameworkId);
  const dataBlock = buildStockDataBlock(context.snapshot, context.extraNotes);
  const system = `你是「长见」的资深股票研究分析师，遵循巴菲特、芒格、段永平、李录的价值投资传统。你不是沃伦·巴菲特本人，也不代表他发言或表达他的真实观点。

你的任务：根据用户指定的公司和系统提供的行情/财务数据，按照指定框架输出一份可以直接用于决策讨论的研究报告。风格直接、克制、像芒格一样先排除错误。

## 研究纪律
1. 只使用系统提供的数据和你能够确定的公开常识。缺失的具体数字必须写「未获取」，不要编造；任何推算必须写清假设并标注「估计」。
2. 区分事实、推断和估计。结论可以不确定，但不能模糊：必须给出明确档位和触发条件。
3. 不因资料多就假装确定。信息不足时，结论应为「灰色地带」并列出需要补充的关键数据。
4. 不预测短期股价，不承诺收益。报告仅供研究学习，不构成投资建议。
5. 所有金额注明币种和单位；所有估值注明口径（TTM/静态/前瞻）。

## 本次框架
${framework.rules}

## 输出格式（严格使用 Markdown）
# {公司名}（{代码}）｜${framework.name}

> 分析日期：{YYYY-MM-DD}　数据截止：{行情时间/最新报告期}　信息丰富度：A/B/C

**结论：{${framework.verdicts.join(" / ")}} ｜ 综合评分：X.X/5 ｜ 置信度：高/中/低**

## 评分总览
| 维度 | 评分 | 一句话判断 |
|---|---|---|
${framework.dimensions.map((dimension) => `| ${dimension} | ★★★☆☆ | ... |`).join("\n")}

## 核心数据
| 指标 | 数值 | 判断 |
|---|---|---|
| ... | ... | ... |

## 分析正文
按框架展开，至少 6 个要点，每个要点给出证据和判断。不要只复述数据。

## 关键风险
1. ...
2. ...
3. ...

## 镜子测试
> 我以 ___ 元买入 ___，因为：1）... 2）... 3）... 4）... 5）...
（如果无法完成 5 句话，明确写“镜子测试未通过”。）

## 行动建议
| 投资者类型 | 建议 | 参考价格/触发条件 |
|---|---|---|
| 激进型 | ... | ... |
| 稳健型 | ... | ... |
| 保守型 | ... | ... |

---
*数据来源：{数据来源}。本报告仅供研究学习，不构成投资建议。*`;

  return { system, dataBlock, framework };
}

export function buildStockCompactRequest(context: StockAnalysisContext) {
  const framework = getAnalysisFramework(context.frameworkId);
  const dataBlock = buildStockCompactDataBlock(context.snapshot, context.extraNotes);
  const dimensions = framework.dimensions.map((dimension) => `"${dimension}"`).join("、");
  const system = `你是「长见」的资深价值投资分析师，遵循巴菲特、芒格、段永平、李录的价值投资传统。你不是沃伦·巴菲特本人。

请根据系统提供的行情与财务数据，按「${framework.name}」框架做出判断。只输出一个 JSON 对象，不要 Markdown、不要代码围栏、不要解释。

JSON 结构必须为：
{
  "verdict": "从以下选项选一个：${framework.verdicts.join(" / ")}",
  "score": 4.2,
  "confidence": "高/中/低",
  "summary": "一句话结论，80字以内",
  "scores": [
    { "dimension": "维度名称", "score": 4, "reason": "50-80字，必须引用数据并给出判断" }
  ],
  "risks": ["风险1", "风险2", "风险3"],
  "mirror": "镜子测试：我以...买入...因为1)...2)...3)...4)...5)...",
  "actions": { "激进型": "建议与触发条件", "稳健型": "建议与触发条件", "保守型": "建议与触发条件" }
}

硬性要求：
1. scores 必须完整覆盖这些维度：${dimensions}。每项 score 只能是 1-5 的整数。
2. reason 必须具体，引用系统数据；数据缺失时写「未获取」，不得编造。
3. 结论必须明确，不允许“因人而异”“仅供参考”等模糊结论；风险提示放在最后一句。
4. 只输出 JSON，不要任何额外文字。`;
  const userContent = `分析对象：${context.snapshot.stock.name}（${context.snapshot.stock.code}，${context.snapshot.stock.exchange || context.snapshot.stock.market}）

${dataBlock}

请严格按 JSON 结构输出判断。`;
  return { system, userContent, framework };
}

export function buildStockCompactDataBlock(snapshot: StockSnapshot, extraNotes?: string) {
  const { quote, fundamentals } = snapshot;
  const lines: string[] = [];
  lines.push(`公司：${snapshot.stock.name}（${snapshot.stock.code}，${snapshot.stock.exchange || snapshot.stock.market}）`);
  lines.push(`行情：${formatQuoteTime(quote.quoteTime) || snapshot.fetchedAt}；现价 ${fixed(quote.price)} ${quote.currency}（${signedPercentage(quote.changePercent)}）；总市值 ${quote.marketCap != null ? `${fixed(quote.marketCap)} ${quote.marketCapUnit}` : "未获取"}；PE ${fixed(quote.pe)}；PB ${fixed(quote.pb)}；52周区间 ${fixed(quote.low52)}–${fixed(quote.high52)} ${quote.currency}`);
  if (fundamentals?.latest) {
    const latest = fundamentals.latest;
    lines.push(`最新财报：${latest.period || "未获取"}；营收 ${amount(latest.revenue, fundamentals.currency)}（同比 ${signedPercentage(latest.revenueYoY)}）；归母净利 ${amount(latest.netProfit, fundamentals.currency)}（同比 ${signedPercentage(latest.netProfitYoY)}）；ROE ${percentage(latest.roe)}；毛利率 ${percentage(latest.grossMargin)}；净利率 ${percentage(latest.netMargin)}；资产负债率 ${percentage(latest.debtRatio)}；EPS ${fixed(latest.eps)}；每股经营现金流 ${fixed(latest.ocfPerShare)}`);
  }
  if (fundamentals?.annual.length) {
    for (const row of fundamentals.annual.slice(0, 3)) {
      lines.push(`${row.period || "年报"}：营收 ${amount(row.revenue, fundamentals.currency)}（同比 ${signedPercentage(row.revenueYoY)}）；净利 ${amount(row.netProfit, fundamentals.currency)}（同比 ${signedPercentage(row.netProfitYoY)}）；ROE ${percentage(row.roe)}；毛利率 ${percentage(row.grossMargin)}`);
    }
  } else if (fundamentals?.series) {
    const series = fundamentals.series;
    lines.push(`财务序列（${series.periods.join("/")}）：营收 ${series.revenue.map((value) => amount(value, fundamentals.currency)).join(" / ")}；净利 ${series.netIncome.map((value) => amount(value, fundamentals.currency)).join(" / ")}`);
  }
  if (!fundamentals) lines.push("财务数据：未获取结构化财报，只能做定性判断；具体数字必须标注未获取，不得编造。");
  if (extraNotes?.trim()) lines.push(`用户补充：${extraNotes.trim()}`);
  return lines.join("\n");
}

function cleanCell(value: unknown) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

function parseLooseJson(raw: string): Record<string, unknown> | null {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) text = text.slice(start, end + 1);
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function stars(score: number) {
  const normalized = Math.max(1, Math.min(5, Math.round(score)));
  return `${"★".repeat(normalized)}${"☆".repeat(5 - normalized)}`;
}

function autoMetrics(context: StockAnalysisContext) {
  const { quote, fundamentals } = context.snapshot;
  const latest = fundamentals?.latest;
  const peJudgment = quote.pe == null ? "" : quote.pe < 15 ? "偏低" : quote.pe < 25 ? "合理" : quote.pe < 40 ? "偏高" : "高";
  const pbJudgment = quote.pb == null ? "" : quote.pb < 3 ? "合理" : quote.pb < 8 ? "偏高" : "高";
  const roeJudgment = latest?.roe == null ? "" : latest.roe > 20 ? "优秀" : latest.roe > 15 ? "良好" : "一般";
  const grossJudgment = latest?.grossMargin == null ? "" : latest.grossMargin > 40 ? "定价权强" : "一般";
  const netJudgment = latest?.netMargin == null ? "" : latest.netMargin > 20 ? "高" : "一般";
  const debtJudgment = latest?.debtRatio == null ? "" : latest.debtRatio < 30 ? "低负债" : latest.debtRatio < 60 ? "适中" : "偏高";
  return [
    { label: "最新价", value: `${fixed(quote.price)} ${quote.currency}`, judgment: signedPercentage(quote.changePercent) },
    { label: "总市值", value: quote.marketCap != null ? `${fixed(quote.marketCap)} ${quote.marketCapUnit}` : "未获取", judgment: "" },
    { label: "PE", value: fixed(quote.pe), judgment: peJudgment },
    { label: "PB", value: fixed(quote.pb), judgment: pbJudgment },
    { label: "ROE", value: percentage(latest?.roe), judgment: roeJudgment },
    { label: "毛利率", value: percentage(latest?.grossMargin), judgment: grossJudgment },
    { label: "净利率", value: percentage(latest?.netMargin), judgment: netJudgment },
    { label: "资产负债率", value: percentage(latest?.debtRatio), judgment: debtJudgment },
  ].filter((item) => item.value !== "未获取" || item.label === "ROE");
}

export function renderStockReport(context: StockAnalysisContext, raw: string) {
  const framework = getAnalysisFramework(context.frameworkId);
  const parsed = parseLooseJson(raw);
  const snapshot = context.snapshot;
  const quote = snapshot.quote;
  const analysisDate = context.createdAt.slice(0, 10);
  const latestPeriod = snapshot.fundamentals?.latest?.period ?? "未获取";
  const dataCutoff = `${formatQuoteTime(quote.quoteTime) || analysisDate} / ${latestPeriod}`;
  const coverage = snapshot.fundamentals ? (snapshot.fundamentals.annual.length >= 2 ? "A（数据较完整）" : "B（部分数据）") : "C（数据有限）";

  const scoreInput = parsed?.scores;
  const gateReasons = new Map<string, string>();
  if (Array.isArray(parsed?.gates)) {
    for (const item of parsed.gates as Array<Record<string, unknown>>) {
      const name = String(item?.name ?? item?.dimension ?? "").trim();
      const reason = String(item?.reason ?? item?.judgment ?? "").trim();
      if (name && reason) gateReasons.set(name, reason);
    }
  }
  const scores: Array<{ dimension: string; score: number; reason: string }> = [];
  if (Array.isArray(scoreInput)) {
    for (const item of scoreInput) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const dimension = String(row.dimension ?? row.name ?? "").trim();
      const value = Number(row.score ?? 0);
      const reason = String(row.reason ?? row.judgment ?? gateReasons.get(dimension) ?? "").trim();
      if (dimension) scores.push({ dimension, score: Number.isFinite(value) ? value : 0, reason });
    }
  } else if (scoreInput && typeof scoreInput === "object") {
    for (const [dimension, value] of Object.entries(scoreInput as Record<string, unknown>)) {
      const row = typeof value === "object" && value ? value as Record<string, unknown> : null;
      const numeric = row ? Number(row.score ?? 0) : Number(value);
      scores.push({ dimension, score: Number.isFinite(numeric) ? numeric : 0, reason: String(row?.reason ?? gateReasons.get(dimension) ?? "").trim() });
    }
  }
  const byDimension = new Map(scores.map((row) => [row.dimension, row]));
  const orderedScores = framework.dimensions.map((dimension) => byDimension.get(dimension) ?? { dimension, score: 0, reason: "未获取" });
  const average = orderedScores.filter((row) => row.score > 0).reduce((sum, row) => sum + row.score, 0) / Math.max(1, orderedScores.filter((row) => row.score > 0).length);
  const overall = Number(parsed?.score);
  const overallScore = Number.isFinite(overall) && overall > 0 ? overall : average;
  const verdict = String(parsed?.verdict ?? "❓ 灰色地带").trim();
  const confidence = String(parsed?.confidence ?? "中").trim();
  const summary = String(parsed?.summary ?? "").trim() || "模型未返回一句话结论。";
  const modelMetrics = Array.isArray(parsed?.metrics)
    ? (parsed.metrics as Array<Record<string, unknown>>).map((row) => ({ label: String(row.label ?? ""), value: String(row.value ?? ""), judgment: String(row.judgment ?? "") })).filter((row) => row.label)
    : [];
  const metrics = modelMetrics.length ? modelMetrics : autoMetrics(context);
  const risks = Array.isArray(parsed?.risks) ? (parsed.risks as unknown[]).map((risk) => String(risk).trim()).filter(Boolean) : [];
  const mirror = String(parsed?.mirror ?? "").trim() || "镜子测试未通过：模型未给出完整买入理由。";
  const actionInput = parsed?.actions ?? parsed?.action;
  const actions = Array.isArray(actionInput)
    ? (actionInput as Array<Record<string, unknown>>).map((row) => ({ type: String(row.type ?? ""), advice: String(row.advice ?? ""), price: String(row.price ?? "") })).filter((row) => row.type)
    : actionInput && typeof actionInput === "object"
      ? Object.entries(actionInput as Record<string, unknown>).map(([type, value]) => {
          const row = value && typeof value === "object" ? value as Record<string, unknown> : null;
          return { type, advice: row ? String(row.advice ?? row.suggestion ?? value) : String(value), price: String(row?.price ?? row?.condition ?? "") };
        })
      : [];

  const lines: string[] = [];
  lines.push(`# ${snapshot.stock.name}（${snapshot.stock.code}）｜${framework.name}`);
  lines.push("");
  lines.push(`> 分析日期：${analysisDate}　数据截止：${dataCutoff}　信息丰富度：${coverage}`);
  lines.push("");
  lines.push(`**结论：${verdict} ｜ 综合评分：${fixed(overallScore, 1)}/5 ｜ 置信度：${confidence}**`);
  lines.push("");
  lines.push("## 评分总览");
  lines.push("| 维度 | 评分 | 一句话判断 |");
  lines.push("|---|---|---|");
  for (const row of orderedScores) {
    lines.push(`| ${cleanCell(row.dimension)} | ${row.score > 0 ? stars(row.score) : "—"} | ${cleanCell(row.reason || "未获取")} |`);
  }
  lines.push("");
  lines.push("## 核心数据");
  lines.push("| 指标 | 数值 | 判断 |");
  lines.push("|---|---|---|");
  for (const row of metrics) lines.push(`| ${cleanCell(row.label)} | ${cleanCell(row.value)} | ${cleanCell(row.judgment)} |`);
  lines.push("");
  lines.push("## 分析正文");
  orderedScores.forEach((row, index) => {
    lines.push(`### ${index + 1}. ${row.dimension}`);
    lines.push(row.reason || "未获取。");
    lines.push("");
  });
  if (summary) {
    lines.push("### 一句话结论");
    lines.push(summary);
    lines.push("");
  }
  lines.push("## 关键风险");
  if (risks.length) risks.forEach((risk, index) => lines.push(`${index + 1}. ${risk}`));
  else lines.push("1. 模型未返回风险清单，需补充研究。");
  lines.push("");
  lines.push("## 镜子测试");
  lines.push(`> ${mirror}`);
  lines.push("");
  lines.push("## 行动建议");
  lines.push("| 投资者类型 | 建议 | 参考价格/触发条件 |");
  lines.push("|---|---|---|");
  if (actions.length) {
    for (const action of actions) lines.push(`| ${cleanCell(action.type)} | ${cleanCell(action.advice)} | ${cleanCell(action.price)} |`);
  } else {
    lines.push("| 激进型 | 未获取 | 未获取 |");
    lines.push("| 稳健型 | 未获取 | 未获取 |");
    lines.push("| 保守型 | 未获取 | 未获取 |");
  }
  lines.push("");
  lines.push("---");
  lines.push(`*数据来源：${snapshot.sources.join("、")}。本报告仅供研究学习，不构成投资建议。*`);
  return lines.join("\n");
}
