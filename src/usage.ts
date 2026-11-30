// Data shape written by scripts/collect.mjs, plus the period math and copy the component needs.

export type LeakRule = "coldCache" | "modelSwitch" | "compaction" | "upgrade" | "unexplained" | "expectedRebuild" | "proxied";
export const LEAK_RULES: LeakRule[] = ["coldCache", "modelSwitch", "compaction", "upgrade", "unexplained"]; // counted in the leak total
export const OUTSIDE_LEAK: LeakRule[] = ["expectedRebuild", "proxied"]; // counted, but left out of the total
export type LeakStat = { count: number; tokens: number; usd: number };

export type Metrics = {
  sessions: number;
  prompts: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheTokens: number;
  agentMinutes: number;
  activeMinutes: number;
  humanMinutes?: number; // my time at the keyboard, estimated from prompt times
  costUsd?: number; // list-price USD of requests that have a price
  filledTokens?: number; // input + output from the tokscale cache, not from logs
  unpricedTokens?: number; // tokens of requests with no price
  leaks?: Partial<Record<LeakRule, LeakStat>>; // Claude Code only; days with a leak
};

export type UsageData = {
  generatedAt: string;
  timeZone?: string; // IANA zone the days and hours were bucketed in
  sample?: boolean;
  sources?: string[]; // where logs were read: "local" and/or SSH host names
  accounts?: Record<string, number>; // log folders read per agent on this machine
  agents: Record<string, string>; // id -> display name
  models: Record<string, Record<string, number>>;
  pricing?: { source: string | null; unpriced: Record<string, number> }; // models with no price -> tokens, all time
  /** all*Minutes: across every agent, overlaps counted once */
  days: { date: string; agents: Record<string, Metrics>; allActiveMinutes?: number; allHumanMinutes?: number; hourly?: DayHourly }[];
};

/** The same day split into 24 local hours. */
export type Hourly = {
  activeMinutes: number[];
  agentMinutes: number[];
  humanMinutes?: number[];
  prompts: number[];
  sessions: number[];
  tokens: number[];
  costUsd?: number[];
};
export type DayHourly = { agents: Record<string, Hourly>; allActiveMinutes: number[]; allHumanMinutes?: number[] };

export type MetricKey = "activeHours" | "agentHours" | "prompts" | "sessions" | "tokens" | "cost" | "humanHours";

type MetricInfo = {
  label: string;
  unit: string; // spelled-out unit for the hero number
  hint: string;
};

export const METRICS: Record<MetricKey, MetricInfo> = {
  activeHours: {
    label: "활성 시간",
    unit: "시간",
    hint: "에이전트가 실제로 일한 시간. 동시에 돈 세션은 한 번만 세고, 5분 넘는 공백은 뺍니다.",
  },
  agentHours: {
    label: "에이전트 가동",
    unit: "시간",
    hint: "세션마다 일한 시간을 모두 더한 값. 병렬 세션·서브에이전트가 겹쳐 쌓입니다.",
  },
  prompts: {
    label: "프롬프트",
    unit: "회",
    hint: "사람이 직접 보낸 요청 수",
  },
  sessions: {
    label: "세션",
    unit: "개",
    hint: "하루에 열린 대화 세션 수",
  },
  tokens: {
    label: "토큰",
    unit: "토큰",
    hint: "입력 + 출력 토큰 (캐시 읽기 제외)",
  },
  cost: {
    label: "비용",
    unit: "달러",
    hint: "API 정가로 환산한 값. 가격표(scripts/prices.json)에 없는 모델은 빼고, 구독 요금과는 다릅니다.",
  },
  humanHours: {
    label: "내 작업 시간",
    unit: "시간",
    hint: "프롬프트를 보낸 시각으로 추정. 프롬프트마다 2분, 15분 안에 이어진 프롬프트 사이는 계속 일한 것으로 봅니다.",
  },
};

/** Metrics shown as tabs. humanHours only feeds the leverage card. */
export const METRIC_KEYS: MetricKey[] = ["activeHours", "agentHours", "prompts", "sessions", "tokens", "cost"];

export function metricValue(m: Metrics | undefined, key: MetricKey): number {
  if (!m) return 0;
  switch (key) {
    case "activeHours":
      return m.activeMinutes / 60;
    case "agentHours":
      return m.agentMinutes / 60;
    case "prompts":
      return m.prompts;
    case "sessions":
      return m.sessions;
    case "tokens":
      return m.inputTokens + m.outputTokens;
    case "cost":
      return m.costUsd ?? 0;
    case "humanHours":
      return (m.humanMinutes ?? 0) / 60;
  }
}

// --- dates (local, YYYY-MM-DD) ---

export function parseDay(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** Wall-clock date and time of `iso` in `timeZone` (browser local when omitted). */
export function wallClock(iso: string, timeZone?: string): { date: string; hours: number; minutes: number } {
  const parts = (tz?: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(iso));
  let p: Intl.DateTimeFormatPart[];
  try {
    p = parts(timeZone);
  } catch {
    p = parts(undefined);
  }
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "0";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hours: Number(get("hour")), minutes: Number(get("minute")) };
}

export function dayKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addDays(s: string, n: number): string {
  const d = parseDay(s);
  d.setDate(d.getDate() + n);
  return dayKey(d);
}

/** Monday of the week containing `s`. */
export function weekStart(s: string): string {
  const d = parseDay(s);
  return addDays(s, -((d.getDay() + 6) % 7));
}

// --- series ---

export type DayPoint = { date: string; byAgent: Record<string, number>; total: number };

type Day = UsageData["days"][number];

const isAll = (data: UsageData, agents: string[]) => agents.length === Object.keys(data.agents).length;

/** One day's value for the selected agents. */
export function dayTotal(data: UsageData, day: Day | undefined, agents: string[], key: MetricKey): number {
  if (!day) return 0;
  // clock time isn't additive: two agents busy in the same hour is still one hour (for them, and for me)
  if (isAll(data, agents)) {
    if (key === "activeHours" && day.allActiveMinutes != null) return day.allActiveMinutes / 60;
    if (key === "humanHours" && day.allHumanMinutes != null) return day.allHumanMinutes / 60;
  }
  return agents.reduce((s, a) => s + metricValue(day.agents[a], key), 0);
}

/** Daily values for [start, start+len), zero-filled, for the selected agents. */
export function dailySeries(data: UsageData, agents: string[], key: MetricKey, start: string, len: number): DayPoint[] {
  const index = new Map(data.days.map((d) => [d.date, d]));
  return Array.from({ length: len }, (_, i) => {
    const date = addDays(start, i);
    const day = index.get(date);
    const byAgent = Object.fromEntries(agents.map((a) => [a, metricValue(day?.agents[a], key)]));
    return { date, byAgent, total: dayTotal(data, day, agents, key) };
  });
}

export const sum = (pts: DayPoint[]) => pts.reduce((s, p) => s + p.total, 0);

function hourValue(h: Hourly | undefined, key: MetricKey, i: number): number {
  if (!h) return 0;
  switch (key) {
    case "activeHours":
      return h.activeMinutes[i] / 60;
    case "agentHours":
      return h.agentMinutes[i] / 60;
    case "humanHours":
      return (h.humanMinutes?.[i] ?? 0) / 60;
    case "cost":
      return h.costUsd?.[i] ?? 0;
    case "prompts":
    case "sessions":
    case "tokens":
      return h[key][i];
  }
}

export type HourSeries = { total: number[]; byAgent: Record<string, number[]> };

/** One day's 24 hourly values for the selected agents (zeros if the data has no hourly split). */
export function hourlySeries(data: UsageData, agents: string[], key: MetricKey, date: string): HourSeries {
  const h = data.days.find((d) => d.date === date)?.hourly;
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const byAgent = Object.fromEntries(agents.map((a) => [a, hours.map((i) => hourValue(h?.agents[a], key, i))]));
  const union = !h || !isAll(data, agents) ? undefined : key === "activeHours" ? h.allActiveMinutes : key === "humanHours" ? h.allHumanMinutes : undefined;
  const total = union ? union.map((m) => m / 60) : hours.map((i) => agents.reduce((s, a) => s + byAgent[a][i], 0));
  return { total, byAgent };
}

/** Running total through `until` hours (fractional: 14.5 = up to 14:30). */
export function valueUntil(hours: number[], until: number): number {
  let v = 0;
  for (let i = 0; i < 24 && i < until; i++) v += hours[i] * Math.min(1, until - i);
  return v;
}

/** Cumulative curve: point i = total through hour i (i = 0…24). */
export function cumulative(hours: number[]): number[] {
  const out = [0];
  for (const v of hours) out.push(out[out.length - 1] + v);
  return out;
}

// --- change copy ---

export type Change = {
  dir: "up" | "down" | "flat" | "new" | "none";
  /** small badge text; the arrow beside it carries the direction */
  short: string;
  /** hero: big figure + the words after it, e.g. "1.9배" + "늘었어요" */
  big: string;
  suffix: string;
};

/** How `cur` compares with `prev`. */
export function describeChange(cur: number, prev: number): Change {
  if (prev === 0)
    return cur > 0
      ? { dir: "new", short: "신규", big: "처음", suffix: "써봤어요" }
      : { dir: "none", short: "–", big: "–", suffix: "기록이 없어요" };
  const ratio = cur / prev;
  const pct = Math.round((ratio - 1) * 100);
  if (pct === 0) return { dir: "flat", short: "0%", big: "0%", suffix: "그대로예요" };
  if (ratio >= 2) {
    const x = ratio >= 10 ? Math.round(ratio).toLocaleString("ko-KR") : ratio.toFixed(1);
    return { dir: "up", short: `${x}배`, big: `${x}배`, suffix: "늘었어요" };
  }
  const dir = Math.abs(pct) < 3 ? "flat" : pct > 0 ? "up" : "down";
  return { dir, short: `${Math.abs(pct)}%`, big: `${Math.abs(pct)}%`, suffix: pct > 0 ? "늘었어요" : "줄었어요" };
}

// --- formatting ---

const compact = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 1 });
const plain1 = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });
const plain0 = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const isHours = (key: MetricKey) => key === "activeHours" || key === "agentHours" || key === "humanHours";

/** Compact value for axes, chips and tooltips: "12.5h", "4,347", "7.7억". */
export function fmt(v: number, key: MetricKey): string {
  if (isHours(key)) return `${plain1.format(v)}h`;
  if (key === "cost") return v < 100 ? `$${usd2.format(v)}` : `$${usd0.format(v)}`;
  return v >= 10000 ? compact.format(v) : plain0.format(v);
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** 14.5 → "오후 2:30" */
export function fmtClock(hours: number): string {
  const h = Math.floor(hours) % 24;
  const m = Math.floor((hours - Math.floor(hours)) * 60);
  return `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${String(m).padStart(2, "0")}`;
}

/** 3.04 → "3.0배" */
export function fmtRatio(r: number): string {
  return `${r >= 10 ? Math.round(r).toLocaleString("ko-KR") : r.toFixed(1)}배`;
}

export function fmtDate(s: string, opts: { weekday?: boolean; long?: boolean } = {}): string {
  const d = parseDay(s);
  const base = opts.long ? `${d.getMonth() + 1}월 ${d.getDate()}일` : `${d.getMonth() + 1}/${d.getDate()}`;
  return opts.weekday ? `${base} (${WEEKDAYS[d.getDay()]})` : base;
}

// --- token totals by day / week / month ---

export type PeriodKind = "day" | "week" | "month";

/** How many periods the card shows by default. */
export const DEFAULT_PERIODS: Record<PeriodKind, number> = { day: 30, week: 26, month: 24 };

export type AgentTokens = {
  input: number; // sum of inputTokens
  output: number; // sum of outputTokens
  cache: number; // sum of cacheTokens (cache reads; not in the total)
  cost: number; // sum of costUsd ?? 0
  filled: number; // sum of filledTokens ?? 0
};

export type TokenPeriod = {
  key: string; // day: "2026-11-30", week: Monday "2026-11-23", month: "2026-11"
  start: string; // first calendar day of the period
  last: string; // last calendar day of the period (Sunday, or month end)
  from: string; // first day counted = max(start, first day in data)
  to: string; // last day counted = min(last, end)
  days: number; // calendar days from..to, inclusive
  activeDays: number; // days in from..to whose total > 0
  inProgress: boolean; // to === end && (to < last || live): the period holds `end` and is not over yet
  clipped: boolean; // from > start (data begins inside this period)
  byAgent: Record<string, AgentTokens>; // only the selected agents, every one present (zeros allowed)
  total: number; // sum over agents of input + output
  topDays: { date: string; total: number }[]; // up to 3 days with total > 0, largest first
  /** previous period, for comparison. null when there is no fair comparison. */
  compare: { value: number; label: string; sameSpan: boolean } | null;
  noCompare: "clipped" | "prevClipped" | "noPrev" | null; // why compare is null
};

const dayDiff = (a: string, b: string) => {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86400000);
};

const periodStart = (s: string, kind: PeriodKind) => (kind === "day" ? s : kind === "week" ? weekStart(s) : `${s.slice(0, 7)}-01`);

function periodLast(start: string, kind: PeriodKind): string {
  if (kind === "day") return start;
  if (kind === "week") return addDays(start, 6);
  const d = parseDay(start);
  return dayKey(new Date(d.getFullYear(), d.getMonth() + 1, 0));
}

function nextPeriodStart(start: string, kind: PeriodKind): string {
  return addDays(periodLast(start, kind), 1);
}

const PREV_LABEL: Record<PeriodKind, { whole: string; same: string }> = {
  day: { whole: "전날", same: "어제 같은 시간까지" },
  week: { whole: "지난주", same: "지난주 같은 요일까지" },
  month: { whole: "지난달", same: "지난달 같은 기간" },
};

/**
 * Periods from the one containing data.days[0].date through the one containing `end`, oldest first.
 * Empty periods are included with zeros. At most `max` periods, the most recent ones (default 30 days / 26 weeks / 24 months).
 * `until`: hours elapsed on `end` when live (fractional), else 24.
 */
export function tokenPeriods(
  data: UsageData,
  agents: string[],
  kind: PeriodKind,
  end: string,
  live: boolean,
  until: number,
  max: number = DEFAULT_PERIODS[kind],
): TokenPeriod[] {
  if (data.days.length === 0) return [];
  const firstDay = data.days.reduce((m, d) => (d.date < m ? d.date : m), data.days[0].date);
  const index = new Map(data.days.map((d) => [d.date, d]));
  const dayValue = (date: string) => dayTotal(data, index.get(date), agents, "tokens");
  const starts: string[] = [];
  const lastStart = periodStart(end, kind);
  for (let s = periodStart(firstDay, kind); s <= lastStart; s = nextPeriodStart(s, kind)) starts.push(s);
  // one extra period at the front, so the first bar shown still gets its comparison
  const shown = max > 0 ? starts.slice(-(max + 1)) : starts;

  const out: TokenPeriod[] = [];
  for (const start of shown) {
    const last = periodLast(start, kind);
    const from = start < firstDay ? firstDay : start;
    const to = last < end ? last : end;
    const days = Math.max(0, dayDiff(from, to) + 1);
    const byAgent: Record<string, AgentTokens> = Object.fromEntries(agents.map((a) => [a, { input: 0, output: 0, cache: 0, cost: 0, filled: 0 }]));
    const perDay: { date: string; total: number }[] = [];
    for (let i = 0; i < days; i++) {
      const date = addDays(from, i);
      const day = index.get(date);
      if (!day) continue;
      for (const a of agents) {
        const m = day.agents[a];
        if (!m) continue;
        const t = byAgent[a];
        t.input += m.inputTokens;
        t.output += m.outputTokens;
        t.cache += m.cacheTokens;
        t.cost += m.costUsd ?? 0;
        t.filled += m.filledTokens ?? 0;
      }
      perDay.push({ date, total: dayValue(date) });
    }
    out.push({
      key: kind === "month" ? start.slice(0, 7) : start,
      start,
      last,
      from,
      to,
      days,
      activeDays: perDay.filter((d) => d.total > 0).length,
      inProgress: to === end && (to < last || live),
      clipped: from > start,
      byAgent,
      total: Object.values(byAgent).reduce((s, t) => s + t.input + t.output, 0),
      topDays: perDay
        .filter((d) => d.total > 0)
        .sort((x, y) => y.total - x.total)
        .slice(0, 3),
      compare: null,
      noCompare: null,
    });
  }

  const hoursOnEnd = until;
  for (let i = 0; i < out.length; i++) {
    const cur = out[i];
    const prev = out[i - 1];
    if (cur.clipped) cur.noCompare = "clipped";
    else if (!prev) cur.noCompare = "noPrev";
    else if (prev.clipped) cur.noCompare = "prevClipped";
    if (cur.noCompare) continue;
    if (!cur.inProgress) {
      cur.compare = { value: prev.total, label: PREV_LABEL[kind].whole, sameSpan: false };
      continue;
    }
    // same elapsed stretch: the first n-1 days of the period before, plus its n-th day up to the same clock time
    const n = cur.days;
    if (prev.days < n) {
      cur.compare = { value: prev.total, label: kind === "day" ? "전날" : kind === "month" ? "지난달 전체" : "지난주 전체", sameSpan: false };
      continue;
    }
    const nth = addDays(prev.start, n - 1);
    const hourly = index.get(nth)?.hourly;
    const nthValue = live && hourly ? valueUntil(hourlySeries(data, agents, "tokens", nth).total, hoursOnEnd) : dayValue(nth);
    const value = sum(dailySeries(data, agents, "tokens", prev.start, n - 1)) + nthValue;
    cur.compare = { value, label: PREV_LABEL[kind].same, sameSpan: true };
  }
  return max > 0 && out.length > max ? out.slice(1) : out;
}

/** day: "11/30", month: "11월" ("2026년 1월" when the month is January or the first one shown), week: "11/23 주". Used for axis and headings. */
export function periodLabel(p: TokenPeriod, kind: PeriodKind, first: boolean): string {
  const d = parseDay(p.start);
  if (kind === "day") return `${d.getMonth() + 1}/${d.getDate()}`;
  if (kind === "week") return `${d.getMonth() + 1}/${d.getDate()} 주`;
  return first || d.getMonth() === 0 ? `${d.getFullYear()}년 ${d.getMonth() + 1}월` : `${d.getMonth() + 1}월`;
}

/** Period name that always has the year: "2026년 11월", "2026년 11/23 주". Used where the year must be clear (lists, tables, files). */
export function periodName(p: TokenPeriod, kind: PeriodKind): string {
  const d = parseDay(p.start);
  if (kind === "day") return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
  return kind === "week" ? `${d.getFullYear()}년 ${d.getMonth() + 1}/${d.getDate()} 주` : `${d.getFullYear()}년 ${d.getMonth() + 1}월`;
}

/** `null`: the default range (latest periods). `from: null`: start at the first period. `to: null`: end at the last period, even when new ones appear. */
export type PeriodRange = { from: string | null; to: string | null } | null;

/** [fromIndex, toIndex] in `all` for `range`; `def` = DEFAULT_PERIODS[kind]. Keys that are gone snap to the nearest period. */
export function resolveRange(all: TokenPeriod[], range: PeriodRange, def: number): [number, number] {
  const last = all.length - 1;
  if (last < 0) return [0, 0];
  if (range === null) return [Math.max(0, all.length - def), last];
  let from = 0;
  if (range.from !== null) {
    const i = all.findIndex((p) => p.key >= range.from!);
    from = i >= 0 ? i : last;
  }
  let to = last;
  if (range.to !== null) {
    to = 0;
    for (let i = last; i >= 0; i--) {
      if (all[i].key <= range.to) {
        to = i;
        break;
      }
    }
  }
  return [Math.min(from, to), to];
}
