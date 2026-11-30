import { periodName, type PeriodKind, type TokenPeriod, type UsageData } from "./usage";

const NO_COMPARE = { clipped: "잘린 기간", prevClipped: "지난 기간이 잘림", noPrev: "이전 기간 없음" } as const;

const cell = (v: string | number) => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export type CsvColumn = "dates" | "status" | "total" | "input" | "output" | "cache" | "cost" | "compare" | "agents";
export const CSV_COLUMNS: { key: CsvColumn; label: string }[] = [
  { key: "dates", label: "시작일·종료일" },
  { key: "status", label: "상태" },
  { key: "total", label: "합계" },
  { key: "input", label: "입력" },
  { key: "output", label: "출력" },
  { key: "cache", label: "캐시 읽기" },
  { key: "cost", label: "비용" },
  { key: "compare", label: "비교" },
  { key: "agents", label: "에이전트별 입력·출력·보충" },
];
export const DEFAULT_CSV_COLUMNS: CsvColumn[] = CSV_COLUMNS.map((c) => c.key).filter((k) => k !== "agents");

/** CSV text (UTF-8, starts with a BOM so Excel reads Korean). Newest period first, one row per period. The period column is always first. */
export function tokensCsv(
  data: UsageData,
  periods: TokenPeriod[],
  kind: PeriodKind,
  agents: string[],
  live: boolean,
  columns: CsvColumn[],
): string {
  const name = (a: string) => data.agents[a] ?? a;
  const has = (c: CsvColumn) => columns.includes(c);
  const head = [
    "기간",
    ...(has("dates") ? ["시작일", "종료일"] : []),
    ...(has("status") ? ["상태"] : []),
    ...(has("agents") ? agents.flatMap((a) => [`${name(a)} 입력`, `${name(a)} 출력`, `${name(a)} tokscale 보충`]) : []),
    ...(has("total") ? ["합계"] : []),
    ...(has("input") ? ["입력"] : []),
    ...(has("output") ? ["출력"] : []),
    ...(has("cache") ? ["캐시 읽기"] : []),
    ...(has("cost") ? ["비용(USD)"] : []),
    ...(has("compare") ? ["비교 기준", "비교 값"] : []),
  ];
  const rows = [...periods].reverse().map((p) => {
    const ts = agents.map((a) => p.byAgent[a]);
    const sumOf = (f: (t: (typeof ts)[number]) => number) => ts.reduce((s, t) => s + f(t), 0);
    const status = (p.inProgress ? (live ? "진행 중" : "일부") : "완료") + (p.clipped ? ` · 기록 시작 ${p.from}` : "");
    return [
      periodName(p, kind),
      ...(has("dates") ? [p.from, p.to] : []),
      ...(has("status") ? [status] : []),
      ...(has("agents") ? ts.flatMap((t) => [t.input, t.output, t.filled]) : []),
      ...(has("total") ? [p.total] : []),
      ...(has("input") ? [sumOf((t) => t.input)] : []),
      ...(has("output") ? [sumOf((t) => t.output)] : []),
      ...(has("cache") ? [sumOf((t) => t.cache)] : []),
      ...(has("cost") ? [sumOf((t) => t.cost).toFixed(4)] : []),
      ...(has("compare")
        ? [p.compare ? p.compare.label : p.noCompare ? NO_COMPARE[p.noCompare] : "", p.compare ? Math.round(p.compare.value) : ""]
        : []),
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
  return "\uFEFF" + lines.join("\r\n");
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

/** `tokens-month-2026-07_2026-11` / `tokens-week-2026-07-13_2026-11-30`, from the first and last period. Add `-claude-code` when only one agent is selected. */
export function exportName(kind: PeriodKind, periods: TokenPeriod[], agents: string[], allAgents: string[]): string {
  const one = agents.length === 1 && allAgents.length > 1 ? `-${agents[0]}` : "";
  return `tokens-${kind}-${periods[0].key}_${periods[periods.length - 1].key}${one}`;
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
