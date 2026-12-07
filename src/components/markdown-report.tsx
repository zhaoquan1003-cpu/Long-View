"use client";

import { useMemo } from "react";

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inline(value: string) {
  return escapeHtml(value)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
}

function splitTableRow(line: string) {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function tableHtml(rows: string[]) {
  if (!rows.length) return "";
  const cells = rows.map(splitTableRow);
  const separator = cells[1]?.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, "")));
  const head = separator ? cells[0] : cells[0];
  const body = separator ? cells.slice(2) : cells.slice(1);
  return `<div class="markdown-table-wrap"><table><thead><tr>${head.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>${body.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function markdownToHtml(markdown: string) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const output: string[] = [];
  let paragraph: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let listItems: string[] = [];
  let tableRows: string[] = [];
  let quoteLines: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    output.push(`<p>${paragraph.map(inline).join("<br />")}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!listType || !listItems.length) return;
    output.push(`<${listType}>${listItems.map((item) => `<li>${inline(item)}</li>`).join("")}</${listType}>`);
    listType = null;
    listItems = [];
  };
  const flushTable = () => {
    if (!tableRows.length) return;
    output.push(tableHtml(tableRows));
    tableRows = [];
  };
  const flushQuote = () => {
    if (!quoteLines.length) return;
    output.push(`<blockquote>${quoteLines.map(inline).join("<br />")}</blockquote>`);
    quoteLines = [];
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushTable();
    flushQuote();
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();
    if (!trimmed) {
      flushAll();
      continue;
    }
    if (trimmed.startsWith("|")) {
      flushParagraph();
      flushList();
      flushQuote();
      tableRows.push(trimmed);
      continue;
    }
    flushTable();
    if (trimmed.startsWith(">")) {
      flushParagraph();
      flushList();
      quoteLines.push(trimmed.replace(/^>\s?/, ""));
      continue;
    }
    flushQuote();
    const heading = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(6, Math.max(1, heading[1].length));
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph();
      flushList();
      output.push("<hr />");
      continue;
    }
    const unordered = trimmed.match(/^[-*+]\s+(.*)$/);
    if (unordered) {
      flushParagraph();
      if (listType !== "ul") flushList();
      listType = "ul";
      listItems.push(unordered[1]);
      continue;
    }
    const ordered = trimmed.match(/^\d+[.)]\s+(.*)$/);
    if (ordered) {
      flushParagraph();
      if (listType !== "ol") flushList();
      listType = "ol";
      listItems.push(ordered[1]);
      continue;
    }
    flushList();
    paragraph.push(trimmed);
  }
  flushAll();
  return output.join("");
}

export function MarkdownReport({ content, streaming = false }: { content: string; streaming?: boolean }) {
  const html = useMemo(() => markdownToHtml(content), [content]);
  return (
    <div className="markdown-report">
      <div className={`markdown-body ${streaming ? "is-streaming" : ""}`} dangerouslySetInnerHTML={{ __html: html }} />
      {streaming && <span className="report-caret" aria-hidden="true" />}
    </div>
  );
}

export type ScoreRow = { label: string; score: number; note: string };

export function parseScoreRows(markdown: string): ScoreRow[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.trim().startsWith("##") && line.includes("评分"));
  if (start < 0) return [];
  const rows: ScoreRow[] = [];
  let passedHeader = false;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line.startsWith("|")) {
      if (rows.length || passedHeader) break;
      continue;
    }
    const cells = line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
    if (cells.length < 3) continue;
    if (cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s/g, "")))) {
      passedHeader = true;
      continue;
    }
    if (!passedHeader) {
      passedHeader = true;
      continue;
    }
    const label = cells[0].replace(/\*\*/g, "");
    const scoreText = cells[1];
    const score = (scoreText.match(/★/g) ?? []).length;
    if (!label || score === 0) continue;
    rows.push({ label, score, note: cells.slice(2).join(" · ").replace(/\*\*/g, "") });
  }
  return rows;
}

export function parseVerdict(markdown: string) {
  const verdict = markdown.match(/\*\*结论[：:]\s*([^*\n]+)\*\*/);
  if (verdict) return verdict[1].trim();
  const line = markdown.split("\n").find((item) => item.includes("结论："));
  return line?.replace(/^[>*\s]+/, "").replace(/\*\*/g, "").trim() ?? "";
}
