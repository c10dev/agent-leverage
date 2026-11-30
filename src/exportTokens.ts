import { periodLabel, type PeriodKind, type TokenPeriod, type UsageData } from "./usage";

const NO_COMPARE = { clipped: "잘린 기간", prevClipped: "지난 기간이 잘림", noPrev: "이전 기간 없음" } as const;

const cell = (v: string | number) => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV text (UTF-8, starts with a BOM so Excel reads Korean). Newest period first, one row per period. */
export function tokensCsv(data: UsageData, periods: TokenPeriod[], kind: PeriodKind, agents: string[], live: boolean): string {
  const name = (a: string) => data.agents[a] ?? a;
  const head = [
    "기간",
    "시작일",
    "종료일",
    "상태",
    ...agents.flatMap((a) => [`${name(a)} 입력`, `${name(a)} 출력`, `${name(a)} tokscale 보충`]),
    "합계",
    "입력",
    "출력",
    "캐시 읽기",
    "비용(USD)",
    "비교 기준",
    "비교 값",
  ];
  const rows = [...periods].reverse().map((p) => {
    const ts = agents.map((a) => p.byAgent[a]);
    const sumOf = (f: (t: (typeof ts)[number]) => number) => ts.reduce((s, t) => s + f(t), 0);
    const status = (p.inProgress ? (live ? "진행 중" : "일부") : "완료") + (p.clipped ? ` · 기록 시작 ${p.from}` : "");
    return [
      periodLabel(p, kind, true),
      p.from,
      p.to,
      status,
      ...ts.flatMap((t) => [t.input, t.output, t.filled]),
      p.total,
      sumOf((t) => t.input),
      sumOf((t) => t.output),
      sumOf((t) => t.cache),
      sumOf((t) => t.cost).toFixed(4),
      p.compare ? p.compare.label : p.noCompare ? NO_COMPARE[p.noCompare] : "",
      p.compare ? Math.round(p.compare.value) : "",
    ];
  });
  const sources = data.sample
    ? "샘플 데이터"
    : (data.sources ?? []).map((s) => (s === "local" ? "이 컴퓨터" : s === "tokscale" ? "tokscale 캐시" : s)).join(" + ");
  const lines = [
    head.map(cell).join(","),
    ...rows.map((r) => r.map(cell).join(",")),
    "",
    "# 합계 = 입력 + 출력 (캐시 읽기 제외)",
    `# 출처: ${sources}`,
    `# 수집: ${data.generatedAt} · 시간대: ${data.timeZone ?? "기록 없음"}`,
  ];
  return "﻿" + lines.join("\r\n");
}

/** Starts a browser download of `content` (string or Blob) as `filename`. */
export function download(filename: string, content: string | Blob, type: string): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** `tokens-month-2026-11-30` / `tokens-week-2026-11-30`, from `end`. Add `-claude-code` when only one agent is selected. */
export function exportName(kind: PeriodKind, end: string, agents: string[], allAgents: string[]): string {
  const one = agents.length === 1 && allAgents.length > 1 ? `-${agents[0]}` : "";
  return `tokens-${kind}-${end}${one}`;
}

const SVG_STYLE_PROPS = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-linecap",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "letter-spacing",
  "color",
];

/** Copies computed SVG styles into inline styles, so an image export keeps resolved colors and fonts. Returns a function that restores the originals. */
export function inlineSvgStyles(root: HTMLElement): () => void {
  type Saved = { el: SVGElement; hadAttr: boolean; orig: Map<string, [string, string]> };
  const saved: Saved[] = [];
  for (const svg of root.querySelectorAll("svg")) {
    for (const el of [svg, ...svg.querySelectorAll("*")]) {
      const node = el as SVGElement;
      const orig = new Map<string, [string, string]>();
      for (const prop of SVG_STYLE_PROPS) orig.set(prop, [node.style.getPropertyValue(prop), node.style.getPropertyPriority(prop)]);
      saved.push({ el: node, hadAttr: node.hasAttribute("style"), orig });
      const cs = getComputedStyle(node);
      for (const prop of SVG_STYLE_PROPS) node.style.setProperty(prop, cs.getPropertyValue(prop));
    }
  }
  return () => {
    // Undo only the properties set here, so style changes React made in the meantime stay.
    for (const { el, hadAttr, orig } of saved) {
      for (const [prop, [value, priority]] of orig) {
        if (value) el.style.setProperty(prop, value, priority);
        else el.style.removeProperty(prop);
      }
      if (!hadAttr && el.getAttribute("style") === "") el.removeAttribute("style");
    }
  };
}
