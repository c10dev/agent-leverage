import { toPng } from "html-to-image";
import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarHeatmap, PeriodBars, TodayChart, TrendChart } from "./charts";
import {
  DEFAULT_PERIODS,
  LEAK_RULES,
  METRICS,
  METRIC_KEYS,
  OUTSIDE_LEAK,
  addDays,
  dailySeries,
  dayTotal,
  describeChange,
  fmt,
  fmtClock,
  fmtDate,
  fmtRatio,
  hourlySeries,
  periodLabel,
  periodName,
  resolveRange,
  sum,
  tokenPeriods,
  valueUntil,
  wallClock,
  type Change,
  type LeakRule,
  type LeakStat,
  type MetricKey,
  type PeriodKind,
  type PeriodRange,
  type UsageData,
} from "./usage";
import { CSV_COLUMNS, DEFAULT_CSV_COLUMNS, download, exportName, inlineSvgStyles, tokensCsv, type CsvColumn } from "./exportTokens";
import "./AgentUsage.css";

/** 1 = today, compared with yesterday up to the same time */
const RANGES = [1, 7, 30, 90] as const;
type Range = (typeof RANGES)[number];

// Color follows the agent, never its rank. Unknown agents take the remaining slots in order.
const AGENT_SLOTS: Record<string, string> = { "claude-code": "--series-claude", codex: "--series-codex" };
const SPARE_SLOTS = ["--series-3", "--series-4"];

export type AgentUsageProps = {
  data: UsageData;
  /** Last day of the "current" window. Defaults to the day the data was collected. */
  endDate?: string;
  defaultRange?: Range;
  defaultMetric?: MetricKey;
  /** When set, the footer shows a refresh button that awaits this. */
  onRefresh?: () => Promise<void>;
};

/** The two windows being compared, and how to talk about them. */
type View = {
  today: boolean;
  /** hours elapsed on `end` when it's still in progress, else 24 */
  until: number;
  live: boolean;
  end: string;
  curStart: string;
  prevStart: string;
  range: number;
  curLabel: string; // "최근 30일" / "오늘"
  prevLabel: string; // "이전 30일" / "어제"
  prevShort: string; // "이전" / "어제" — for small captions
  prevPhrase: string; // "이전 30일엔" / "어제 이 시간까지는"
};

function makeView(data: UsageData, range: Range, endDate?: string): View {
  const now = wallClock(data.generatedAt, data.timeZone);
  const end = endDate ?? now.date;
  const live = end === now.date;
  const until = live ? now.hours + now.minutes / 60 : 24;
  const curStart = addDays(end, -(range - 1));
  const today = range === 1;
  return {
    today,
    until: today ? until : 24,
    live,
    end,
    curStart,
    prevStart: addDays(curStart, -range),
    range,
    curLabel: today ? "오늘" : `최근 ${range}일`,
    prevLabel: today ? "어제" : `이전 ${range}일`,
    prevShort: today ? "어제" : "이전",
    prevPhrase: today ? (live ? "어제 이 시간까지는" : "어제는") : `이전 ${range}일엔`,
  };
}

/** Current and previous totals for some agents. Today is cut at the same clock time as yesterday. */
function compare(data: UsageData, v: View, agents: string[], key: MetricKey) {
  if (v.today)
    return {
      cur: valueUntil(hourlySeries(data, agents, key, v.end).total, v.until),
      prev: valueUntil(hourlySeries(data, agents, key, v.prevStart).total, v.until),
    };
  return {
    cur: sum(dailySeries(data, agents, key, v.curStart, v.range)),
    prev: sum(dailySeries(data, agents, key, v.prevStart, v.range)),
  };
}

export function AgentUsage({ data, endDate, defaultRange = 30, defaultMetric = "activeHours", onRefresh }: AgentUsageProps) {
  const [range, setRange] = useState<Range>(defaultRange);
  const [metric, setMetric] = useState<MetricKey>(defaultMetric);
  const [agentFilter, setAgentFilter] = useState("all");
  const [refreshState, setRefreshState] = useState<"idle" | "busy" | "error">("idle");
  const refreshClick = async () => {
    if (!onRefresh) return;
    setRefreshState("busy");
    try {
      await onRefresh();
      setRefreshState("idle");
    } catch {
      setRefreshState("error");
    }
  };

  const allAgents = Object.keys(data.agents);
  const color = (a: string) => {
    const spare = allAgents.filter((x) => !AGENT_SLOTS[x]);
    return `var(${AGENT_SLOTS[a] ?? SPARE_SLOTS[spare.indexOf(a) % SPARE_SLOTS.length]})`;
  };
  const agents = agentFilter === "all" ? allAgents : [agentFilter];
  const view = makeView(data, range, endDate);

  const tabs = useMemo(
    () =>
      METRIC_KEYS.map((key) => {
        const { cur, prev } = compare(data, view, agents, key);
        return { key, cur, prev, change: describeChange(cur, prev) };
      }),
    [data, agentFilter, range, endDate],
  );
  const active = tabs.find((t) => t.key === metric)!;
  const unpricedModels = Object.keys(data.pricing?.unpriced ?? {});

  const history = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of data.days) m.set(d.date, dayTotal(data, d, agents, metric));
    return m;
  }, [data, agentFilter, metric]);

  return (
    <section className="au-root" aria-label="AI 에이전트 사용량">
      <div className="au-inner">
        <header className="au-header">
          <div>
            <p className="au-eyebrow">AI 에이전트 사용량</p>
            <h1 className="au-title">{view.curLabel}</h1>
            <p className="au-period">
              {view.today ? (
                <>
                  {fmtDate(view.end, { long: true, weekday: true })}
                  {view.live && ` ${fmtClock(view.until)}까지`}
                  <span className="au-sep" aria-hidden>
                    ·
                  </span>
                  어제의 나와 {view.live ? "같은 시간까지" : "하루 전체를"} 비교
                </>
              ) : (
                <>
                  {fmtDate(view.curStart, { long: true })} – {fmtDate(view.end, { long: true })}
                  <span className="au-sep" aria-hidden>
                    ·
                  </span>
                  이전 {fmtDate(view.prevStart, { long: true })} – {fmtDate(addDays(view.curStart, -1), { long: true })}와 비교
                </>
              )}
            </p>
          </div>
          <div className="au-controls">
            <Segmented
              label="기간"
              value={String(range)}
              options={RANGES.map((r) => ({ value: String(r), label: r === 1 ? "오늘" : `${r}일` }))}
              onChange={(v) => setRange(Number(v) as Range)}
            />
            <Segmented
              label="에이전트"
              value={agentFilter}
              options={[
                { value: "all", label: "전체" },
                ...allAgents.map((a) => ({ value: a, label: data.agents[a], dot: color(a) })),
              ]}
              onChange={setAgentFilter}
            />
          </div>
        </header>

        {/* Each number has one home: values live in the tabs, the change lives in the hero,
            the previous value lives in the hero sentence. */}
        <div className="au-card au-hero">
          <div className="au-tabs" role="tablist" aria-label="지표">
            {tabs.map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={metric === t.key}
                className="au-tab"
                onClick={() => setMetric(t.key)}
                title={METRICS[t.key].hint}
              >
                <span className="au-tab-label">{METRICS[t.key].label}</span>
                <span className="au-tab-value">
                  {fmt(t.cur, t.key)}
                  <Arrow change={t.change} />
                </span>
              </button>
            ))}
          </div>

          <div className="au-hero-body">
            <div className="au-hero-main">
              <p className="au-kicker">
                {view.prevLabel}
                {view.today && view.live ? " 같은 시간" : ""} 대비 {METRICS[metric].label}
              </p>
              <HeroChange change={active.change} />
              <p className="au-hero-sentence">
                {view.prevPhrase} <b>{fmt(active.prev, metric)}</b>
              </p>
            </div>
            {view.today ? (
              <TodayStats data={data} view={view} agents={agents} metric={metric} />
            ) : (
              <PeriodStats data={data} view={view} agents={agents} metric={metric} />
            )}
          </div>

          <div className="au-chart-head">
            <Legend
              items={[
                { label: view.curLabel, kind: "line" },
                { label: view.prevLabel, kind: "dash" },
              ]}
            />
          </div>
          {view.today ? (
            <TodayChart
              today={hourlySeries(data, agents, metric, view.end).total}
              yesterday={hourlySeries(data, agents, metric, view.prevStart).total}
              until={view.until}
              metric={metric}
            />
          ) : (
            <TrendChart
              cur={dailySeries(data, agents, metric, view.curStart, range)}
              prev={dailySeries(data, agents, metric, view.prevStart, range)}
              metric={metric}
              partialLast={view.live}
            />
          )}
        </div>

        <LeverageCard data={data} view={view} agents={agents} color={color} single={agentFilter !== "all" ? agentFilter : null} />

        <div className="au-grid">
          <ShareCard data={data} view={view} metric={metric} color={color} focus={agentFilter} />
          <ModelsCard data={data} agents={agents} color={color} />
        </div>

        <LeakCard data={data} view={view} agents={agents} />

        <TokenCard data={data} end={view.end} live={view.live} agents={agents} color={color} />

        <div className="au-card">
          <div className="au-card-head">
            <div>
              <h2>활동 기록</h2>
              <p className="au-card-sub">하루하루의 {METRICS[metric].label} · 진할수록 많이 쓴 날</p>
            </div>
            <HeatLegend />
          </div>
          <CalendarHeatmap days={history} metric={metric} end={view.end} />
        </div>

        <DataTable data={data} view={view} agents={agents} metric={metric} />

        <footer className="au-footer">
          {data.sample ? "샘플 데이터" : data.sources?.map((s) => (s === "local" ? "이 컴퓨터" : s)).join(" + ")}
          {!data.sample &&
            (() => {
              const multi = Object.entries(data.accounts ?? {}).filter(([, n]) => n >= 2);
              return multi.length ? ` (${multi.map(([id, n]) => `${data.agents[id] ?? id} 계정 ${n}개`).join(", ")})` : null;
            })()}
          <span className="au-sep" aria-hidden>
            ·
          </span>
          {new Date(data.generatedAt).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: data.timeZone })} 수집
          {onRefresh && (
            <>
              <span className="au-sep" aria-hidden>
                ·
              </span>
              <button
                type="button"
                className="au-refresh"
                disabled={refreshState === "busy"}
                aria-busy={refreshState === "busy"}
                title={refreshState === "error" ? "수집에 실패했어요" : undefined}
                onClick={refreshClick}
              >
                {refreshState === "busy" ? "수집 중…" : refreshState === "error" ? "실패 · 다시 시도" : "새로고침"}
              </button>
            </>
          )}
          {unpricedModels.length > 0 && (
            <span title={unpricedModels.join(", ")}>
              <span className="au-sep" aria-hidden>
                ·
              </span>
              가격 없는 모델 {unpricedModels.length}개는 비용에서 뺐어요
            </span>
          )}
        </footer>
      </div>
    </section>
  );
}

// ---------- hero ----------

function useAnimatedNumber(target: number, ms = 650) {
  const [v, setV] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      current.current = target;
      setV(target);
      return;
    }
    // start from wherever the previous animation got to, so rapid clicks stay smooth
    const from = current.current;
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / ms);
      const next = from + (target - from) * (1 - (1 - p) ** 3);
      current.current = next;
      setV(next);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

/** The change, big — "↑ 1.9배 늘었어요". Counts up when it's a number. */
function HeroChange({ change }: { change: Change }) {
  const m = change.big.match(/^([\d,.]+)(.*)$/);
  const target = m ? Number(m[1].replace(/,/g, "")) : 0;
  const shown = useAnimatedNumber(target);
  const decimals = m?.[1].includes(".") ? 1 : 0;
  const num = m
    ? shown.toLocaleString("ko-KR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + m[2]
    : change.big;
  return (
    <p className="au-hero-number" aria-label={`${change.big} ${change.suffix}`}>
      {(change.dir === "up" || change.dir === "down") && (
        <span className={`au-hero-arrow au-change-${change.dir}`} aria-hidden>
          {change.dir === "down" ? "↓" : "↑"}
        </span>
      )}
      <span aria-hidden>{num}</span>
      <span className="au-hero-unit" aria-hidden>
        {change.suffix}
      </span>
    </p>
  );
}

function Stats({ items }: { items: { label: string; value: string; note?: string }[] }) {
  return (
    <dl className="au-stats">
      {items.map((it) => (
        <div key={it.label}>
          <dt>{it.label}</dt>
          <dd>
            {it.value}
            {it.note && <small>{it.note}</small>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PeriodStats({ data, view, agents, metric }: { data: UsageData; view: View; agents: string[]; metric: MetricKey }) {
  const cur = dailySeries(data, agents, metric, view.curStart, view.range);
  const peak = cur.reduce((best, d) => (d.total > best.total ? d : best), cur[0]);
  const activeDays = cur.filter((d) => d.total > 0).length;
  return (
    <Stats
      items={[
        { label: "하루 평균", value: fmt(sum(cur) / view.range, metric) },
        peak.total > 0
          ? { label: "가장 많았던 날", value: fmt(peak.total, metric), note: fmtDate(peak.date, { weekday: true }) }
          : { label: "가장 많았던 날", value: "–" },
        { label: "사용한 날", value: String(activeDays), note: `/ ${view.range}일` },
      ]}
    />
  );
}

function TodayStats({ data, view, agents, metric }: { data: UsageData; view: View; agents: string[]; metric: MetricKey }) {
  const today = hourlySeries(data, agents, metric, view.end).total;
  const yesterday = hourlySeries(data, agents, metric, view.prevStart).total;
  const elapsed = today.slice(0, Math.ceil(view.until));
  const peakHour = elapsed.reduce((best, v, i) => (v > elapsed[best] ? i : best), 0);
  const usedHours = elapsed.filter((v) => v > 0).length;
  return (
    <Stats
      items={[
        { label: "어제 하루 전체", value: fmt(valueUntil(yesterday, 24), metric) },
        elapsed[peakHour] > 0
          ? { label: "가장 바빴던 시간", value: `${peakHour}시`, note: fmt(elapsed[peakHour], metric) }
          : { label: "가장 바빴던 시간", value: "–" },
        { label: "사용한 시간대", value: String(usedHours), note: `/ ${elapsed.length}시간` },
      ]}
    />
  );
}

// ---------- small pieces ----------

function Segmented(props: {
  label: string;
  value: string;
  options: { value: string; label: string; dot?: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <div className="au-seg" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button key={o.value} role="radio" aria-checked={props.value === o.value} onClick={() => props.onChange(o.value)}>
          {o.dot && <i className="au-dot" style={{ background: o.dot }} aria-hidden />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

const ARROW: Record<Change["dir"], string> = { up: "↑", down: "↓", flat: "→", new: "↑", none: "" };

/** Direction only — how much it changed is told once, in the hero. */
function Arrow({ change }: { change: Change }) {
  if (change.dir === "none") return null;
  return (
    <span className={`au-arrow au-change-${change.dir}`} title={change.short} aria-label={change.short}>
      {ARROW[change.dir]}
    </span>
  );
}

function ChangeText({ change }: { change: Change }) {
  return (
    <span className={`au-change au-change-${change.dir}`}>
      {ARROW[change.dir]} {change.short}
    </span>
  );
}

function Legend({ items }: { items: { label: string; kind: "line" | "dash" }[] }) {
  return (
    <ul className="au-legend">
      {items.map((it) => (
        <li key={it.label}>
          <i className={`au-key au-key-${it.kind === "line" ? "cur" : "prev"}`} aria-hidden />
          {it.label}
        </li>
      ))}
    </ul>
  );
}

function HeatLegend() {
  return (
    <div className="au-heat-legend" aria-hidden>
      적음
      {[0, 1, 2, 3, 4].map((l) => (
        <i key={l} className={`au-cell-key au-l${l}`} />
      ))}
      많음
    </div>
  );
}

// ---------- leverage: agent hours per hour of mine ----------

function LeverageCard(props: { data: UsageData; view: View; agents: string[]; color: (a: string) => string; single: string | null }) {
  const { data, view, agents, color, single } = props;
  const ratio = (sel: string[]) => {
    const agent = compare(data, view, sel, "agentHours");
    const human = compare(data, view, sel, "humanHours");
    return {
      agent: agent.cur,
      human: human.cur,
      cur: human.cur > 0 ? agent.cur / human.cur : null,
      prev: human.prev > 0 ? agent.prev / human.prev : null,
    };
  };
  const r = ratio(agents);
  const perAgent = single ? [] : Object.keys(data.agents).map((a) => ({ a, ...ratio([a]) }));
  const change = r.cur !== null && r.prev !== null ? describeChange(r.cur, r.prev) : null;
  const agentColor = single ? color(single) : "color-mix(in srgb, var(--ink) 32%, var(--surface))";

  // One bar of my time, then the agents' time drawn as that many copies of it.
  const scale = Math.max(r.agent, r.human) || 1;
  const copies = r.cur && r.cur >= 1 && r.cur <= 24 ? r.cur : null;

  return (
    <div className="au-card au-leverage">
      <div className="au-lev-head">
        <div>
          <h2>레버리지</h2>
          <p className="au-card-sub">내가 일한 1시간 동안 에이전트들이 일한 시간</p>
        </div>
        <div className="au-lev-figure">
          <p className="au-lev-ratio">
            {r.cur !== null ? (
              <>
                {fmtRatio(r.cur).replace("배", "")}
                <span className="au-hero-unit">배</span>
              </>
            ) : (
              "–"
            )}
          </p>
          <p className="au-lev-compare">
            {change && <Arrow change={change} />} {view.prevPhrase} <b>{r.prev !== null ? fmtRatio(r.prev) : "기록 없음"}</b>
          </p>
        </div>
      </div>

      {r.cur !== null && (
        <div className="au-lev-bars" key={`${view.range}-${single}`}>
          <span className="au-lev-label">나</span>
          <div className="au-lev-track">
            <span className="au-lev-me" style={{ width: `${(r.human / scale) * 100}%` }} />
          </div>
          <span className="au-lev-val">{fmt(r.human, "humanHours")}</span>

          <span className="au-lev-label">에이전트</span>
          <div className="au-lev-track">
            {copies ? (
              Array.from({ length: Math.ceil(copies) }, (_, i) => (
                <span
                  key={i}
                  className="au-lev-copy"
                  style={{
                    width: `calc(${((Math.min(1, copies - i) * r.human) / scale) * 100}% - 3px)`,
                    background: agentColor,
                    animationDelay: `${i * 60}ms`,
                  }}
                />
              ))
            ) : (
              <span className="au-lev-copy" style={{ width: `${(r.agent / scale) * 100}%`, background: agentColor }} />
            )}
          </div>
          <span className="au-lev-val">{fmt(r.agent, "agentHours")}</span>
        </div>
      )}

      <div className="au-lev-foot">
        {perAgent.length > 0 && (
          <ul className="au-lev-agents">
            {perAgent.map((p) => (
              <li key={p.a}>
                <i className="au-dot" style={{ background: color(p.a) }} aria-hidden />
                {data.agents[p.a]} <b>{p.cur !== null ? fmtRatio(p.cur) : "–"}</b>
              </li>
            ))}
          </ul>
        )}
        <p className="au-lev-note" title={METRICS.humanHours.hint}>
          내 작업 시간은 프롬프트를 보낸 시각으로 추정해요 · 프롬프트마다 2분, 15분 안에 이어지면 계속 일한 걸로
        </p>
      </div>
    </div>
  );
}

// ---------- cache leaks: context that was already cached and got written again ----------

const LEAK_LABELS: Record<LeakRule, string> = {
  coldCache: "캐시 만료 (긴 공백)",
  modelSwitch: "모델 전환",
  compaction: "압축 뒤 다시 쓰기",
  upgrade: "버전 변경",
  unexplained: "원인 불명",
  expectedRebuild: "",
  proxied: "",
};

type LeakSums = Partial<Record<LeakRule, LeakStat>>;

/** Leak stats per rule, summed over the days [start, start+len). */
function leakTotals(data: UsageData, start: string, len: number): LeakSums {
  const last = addDays(start, len - 1);
  const out: LeakSums = {};
  for (const d of data.days) {
    if (d.date < start || d.date > last) continue;
    for (const [rule, s] of Object.entries(d.agents["claude-code"]?.leaks ?? {}) as [LeakRule, LeakStat][]) {
      const to = (out[rule] ??= { count: 0, tokens: 0, usd: 0 });
      to.count += s.count;
      to.tokens += s.tokens;
      to.usd += s.usd;
    }
  }
  return out;
}

const leakUsd = (t: LeakSums) => LEAK_RULES.reduce((s, r) => s + (t[r]?.usd ?? 0), 0);

function LeakCard({ data, view, agents }: { data: UsageData; view: View; agents: string[] }) {
  const anyLeaks = data.days.some((d) => d.agents["claude-code"]?.leaks);
  if (!agents.includes("claude-code") || !anyLeaks) return null;

  // Today shows the whole day so far. Comparing it with all of yesterday would always read as a drop.
  const cur = leakTotals(data, view.curStart, view.range);
  const prev = leakTotals(data, view.prevStart, view.range);
  const curUsd = leakUsd(cur);
  const cost = sum(dailySeries(data, ["claude-code"], "cost", view.curStart, view.range));
  const change = view.today ? null : describeChange(curUsd, leakUsd(prev));
  const rows = LEAK_RULES.filter((r) => (cur[r]?.count ?? 0) > 0).map((r) => ({ rule: r, ...cur[r]! }));
  const top = Math.max(...rows.map((r) => r.usd), 0);
  const countOf = (rules: LeakRule[]) => rules.reduce((n, r) => n + (cur[r]?.count ?? 0), 0);

  return (
    <div className="au-card au-leaks">
      <div className="au-card-head">
        <div>
          <h2>캐시 누수</h2>
          <p className="au-card-sub">이미 캐시에 있던 맥락을 다시 쓴 몫 · {view.curLabel}</p>
        </div>
        <div className="au-leak-total">
          <b>{fmt(curUsd, "cost")}</b>
          <small>{cost > 0 ? `비용의 ${Math.round((curUsd / cost) * 100)}%` : "비용 기록 없음"}</small>
          {change && change.dir !== "none" && (
            <span className="au-leak-change">
              <ChangeText change={change} />
            </span>
          )}
        </div>
      </div>
      {rows.length > 0 ? (
        <ul className="au-leak-rows">
          {rows.map((r) => (
            <li key={r.rule}>
              <span className="au-leak-name">{LEAK_LABELS[r.rule]}</span>
              <span className="au-leak-track">
                <span style={{ width: `${top > 0 ? (r.usd / top) * 100 : 0}%` }} />
              </span>
              <span className="au-leak-num au-leak-count">{r.count.toLocaleString("ko-KR")}회</span>
              <span className="au-leak-num">{fmt(r.tokens, "tokens")}</span>
              <b className="au-leak-num">{fmt(r.usd, "cost")}</b>
            </li>
          ))}
        </ul>
      ) : (
        <p className="au-leak-note">이 기간엔 누수가 없어요</p>
      )}
      {countOf(OUTSIDE_LEAK) > 0 && (
        <p className="au-leak-note">
          누수에서 뺀 것: 캐시가 살아 있을 때 압축 뒤 다시 짓기 {countOf(["expectedRebuild"])}회 · 프록시 경로 {countOf(["proxied"])}회
        </p>
      )}
    </div>
  );
}

// ---------- tokens by month / week ----------

const CSV_STORAGE_KEY = "au-tok-csv-columns";

/** Saved CSV column choice. Unreadable or unknown values fall back to the defaults. */
function loadCsvColumns(): CsvColumn[] {
  try {
    const v = JSON.parse(localStorage.getItem(CSV_STORAGE_KEY) ?? "null");
    const known = CSV_COLUMNS.map((c) => c.key);
    if (Array.isArray(v)) {
      const cols = known.filter((k) => v.includes(k));
      if (cols.length > 0) return cols;
    }
  } catch {
    // ignore: use the defaults
  }
  return DEFAULT_CSV_COLUMNS;
}

function TokenCard(props: { data: UsageData; end: string; live: boolean; agents: string[]; color: (a: string) => string }) {
  const { data, end, live, agents, color } = props;
  const [kind, setKind] = useState<PeriodKind>("month");
  const [selectedKey, setSelectedKey] = useState("");
  const [imageState, setImageState] = useState<"idle" | "busy" | "error">("idle");
  const rootRef = useRef<HTMLDivElement>(null);
  const printPending = useRef(false);
  const now = wallClock(data.generatedAt, data.timeZone);
  const until = live ? now.hours + now.minutes / 60 : 24;
  const [range, setRange] = useState<PeriodRange>(null);
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvCols, setCsvCols] = useState<CsvColumn[]>(loadCsvColumns);
  const csvBtn = useRef<HTMLButtonElement>(null);
  const csvPanel = useRef<HTMLDivElement>(null);
  const all = useMemo(() => tokenPeriods(data, agents, kind, end, live, until, 0), [data, agents.join(","), kind, end, live, until]);

  // a closed card leaves no panel behind, and a new unit or agent filter changes what the panel would export
  useEffect(() => setCsvOpen(false), [kind, agents.join(",")]);

  useEffect(() => {
    if (!csvOpen) return;
    csvPanel.current?.querySelector("input")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setCsvOpen(false);
      csvBtn.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!csvPanel.current?.contains(t) && !csvBtn.current?.contains(t)) setCsvOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [csvOpen]);

  if (all.length === 0 || all.every((p) => p.total === 0)) return null;

  const lastIdx = all.length - 1;
  const [fromIdx, toIdx] = resolveRange(all, range, DEFAULT_PERIODS[kind]);
  const periods = all.slice(fromIdx, toIdx + 1);
  // Choosing the last period as the end keeps the range open at the end, so new periods join it.
  const endKey = (key: string) => (key === all[lastIdx].key ? null : key);
  const setFrom = (key: string) => {
    const i = all.findIndex((p) => p.key === key);
    setRange({ from: key, to: i > toIdx ? endKey(key) : range ? range.to : null });
  };
  const setTo = (key: string) => {
    const i = all.findIndex((p) => p.key === key);
    setRange({ from: i < fromIdx ? key : range ? range.from : all[fromIdx].key, to: endKey(key) });
  };

  const fileName = exportName(kind, periods, agents, Object.keys(data.agents));
  const toggleCsv = (c: CsvColumn) => {
    const next = CSV_COLUMNS.map((x) => x.key).filter((k) => (k === c ? !csvCols.includes(k) : csvCols.includes(k)));
    setCsvCols(next);
    try {
      localStorage.setItem(CSV_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // storage can be blocked; the choice then lasts for this visit only
    }
  };
  const exportCsv = () => {
    download(`${fileName}.csv`, tokensCsv(data, periods, kind, agents, live, csvCols), "text/csv;charset=utf-8");
    setCsvOpen(false);
    csvBtn.current?.focus();
  };
  const exportImage = async () => {
    const el = rootRef.current;
    if (!el) return;
    setImageState("busy");
    const restore = inlineSvgStyles(el);
    try {
      const url = await toPng(el, {
        pixelRatio: 2,
        backgroundColor: getComputedStyle(el).backgroundColor,
        filter: (node) => !(node instanceof HTMLElement && (node.classList.contains("au-tok-export") || node.classList.contains("au-tok-csv"))),
      });
      download(`${fileName}.png`, await (await fetch(url)).blob(), "image/png");
      setImageState("idle");
    } catch {
      setImageState("error");
    } finally {
      restore();
    }
  };
  // The print dialog is the PDF path: only this card prints, with the table open and the file name preset.
  const exportPdf = () => {
    const el = rootRef.current;
    if (!el || printPending.current) return;
    printPending.current = true;
    const root = document.documentElement;
    const details = el.querySelector("details");
    const wasOpen = details?.open ?? false;
    const title = document.title;
    const mq = window.matchMedia("print");
    const onMq = (e: MediaQueryListEvent) => {
      if (!e.matches) cleanup();
    };
    let done = false;
    const cleanup = () => {
      if (done) return;
      done = true;
      window.removeEventListener("afterprint", cleanup);
      window.removeEventListener("focus", cleanup);
      mq.removeEventListener("change", onMq);
      root.classList.remove("au-print-tokens");
      el.classList.remove("au-print-target");
      if (details) details.open = wasOpen;
      document.title = title;
      printPending.current = false;
    };
    root.classList.add("au-print-tokens");
    el.classList.add("au-print-target");
    if (details) details.open = true;
    document.title = fileName;
    window.addEventListener("afterprint", cleanup);
    mq.addEventListener("change", onMq);
    try {
      window.print();
    } catch {
      cleanup();
      return;
    }
    // some browsers return from print() at once: the first focus after the dialog closes is the fallback
    if (!done) window.addEventListener("focus", cleanup, { once: true });
  };

  const found = periods.findIndex((p) => p.key === selectedKey);
  const selIndex = found >= 0 ? found : periods.length - 1;
  const sel = periods[selIndex];
  const firstDay = data.days.reduce((m, d) => (d.date < m ? d.date : m), data.days[0].date);
  const label = periodLabel(sel, kind, sel === periods[0]);
  // a day's basis shows its busiest hours instead of busiest days
  // a day that is not in data.days had no usage (the collector writes only active days, with hourly)
  const dayRec = kind === "day" ? data.days.find((d) => d.date === sel.start) : undefined;
  const hours = kind !== "day" ? null : !dayRec ? new Array<number>(24).fill(0) : dayRec.hourly ? hourlySeries(data, agents, "tokens", sel.start).total : null;
  const busyHours = (hours ?? [])
    .map((v, hour) => ({ hour, v }))
    .filter((h) => h.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 3);
  const usedHours = (hours ?? []).filter((v) => v > 0).length;
  const elapsedHours = sel.inProgress ? Math.min(24, Math.floor(until) + 1) : 24;
  const multi = agents.length > 1;
  const name = (a: string) => data.agents[a] ?? a;
  const rows = agents.map((a) => ({ a, ...sel.byAgent[a] }));
  const sumOf = (f: (t: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const input = sumOf((r) => r.input);
  const output = sumOf((r) => r.output);
  const cache = sumOf((r) => r.cache);
  const cost = sumOf((r) => r.cost);
  const filled = rows.filter((r) => r.filled > 0);
  const inPct = input + output > 0 ? (input / (input + output)) * 100 : 0;
  const tz = data.timeZone;
  const sources = data.sample ? "샘플 데이터" : (data.sources ?? []).map((s) => (s === "local" ? "이 컴퓨터" : s === "tokscale" ? "tokscale 캐시" : s)).join(" + ");
  const stamp = (timeZone?: string) =>
    new Date(data.generatedAt).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone });
  let collected: string;
  try {
    collected = stamp(data.timeZone);
  } catch {
    collected = stamp(undefined);
  }

  return (
    <div className="au-card au-tok" ref={rootRef}>
      <div className="au-card-head">
        <div>
          <h2>토큰 사용량</h2>
          <p className="au-card-sub">입력 + 출력 · 캐시 읽기 제외 · {kind === "day" ? "하루 단위" : kind === "week" ? "월요일 시작 주" : "달력 월"}</p>
        </div>
        <div className="au-tok-tools">
          <div className="au-tok-export" role="group" aria-label="내보내기">
            <button
              type="button"
              ref={csvBtn}
              aria-label="CSV로 내보내기"
              aria-expanded={csvOpen}
              aria-controls="au-tok-csv-panel"
              onClick={() => setCsvOpen((o) => !o)}
            >
              CSV
            </button>
            <button type="button" aria-label="PDF로 내보내기" onClick={exportPdf}>
              PDF
            </button>
            <button
              type="button"
              aria-label="이미지로 내보내기"
              disabled={imageState === "busy"}
              title={imageState === "error" ? "이미지를 만들지 못했어요" : undefined}
              onClick={exportImage}
            >
              이미지
            </button>
          </div>
          <Segmented
            label="단위"
            value={kind}
            options={[
              { value: "day", label: "일별" },
              { value: "week", label: "주별" },
              { value: "month", label: "월별" },
            ]}
            onChange={(v) => {
              setKind(v as PeriodKind);
              setRange(null);
              setSelectedKey("");
            }}
          />
          {csvOpen && (
            <div className="au-tok-csv" id="au-tok-csv-panel" role="dialog" aria-label="CSV 열" ref={csvPanel}>
              <h3>CSV 열</h3>
              <ul>
                {CSV_COLUMNS.map((c) => (
                  <li key={c.key}>
                    <label>
                      <input type="checkbox" checked={csvCols.includes(c.key)} onChange={() => toggleCsv(c.key)} />
                      {c.label}
                    </label>
                  </li>
                ))}
              </ul>
              <div className="au-tok-csv-foot">
                <button type="button" onClick={exportCsv}>
                  내려받기
                </button>
                <small>{periods.length}개 기간</small>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="au-tok-range">
        <span>기간</span>
        <select aria-label="시작" value={all[fromIdx].key} onChange={(e) => setFrom(e.target.value)}>
          {all.map((p) => (
            <option key={p.key} value={p.key}>
              {periodName(p, kind)}
            </option>
          ))}
        </select>
        <span aria-hidden>–</span>
        <select aria-label="끝" value={all[toIdx].key} onChange={(e) => setTo(e.target.value)}>
          {all.map((p) => (
            <option key={p.key} value={p.key}>
              {periodName(p, kind)}
            </option>
          ))}
        </select>
        <button type="button" aria-pressed={range !== null && range.from === null && range.to === null} onClick={() => setRange({ from: null, to: null })}>
          전체
        </button>
        <button type="button" aria-pressed={range === null} onClick={() => setRange(null)}>
          최근
        </button>
      </div>

      {multi && (
        <ul className="au-legend au-tok-legend">
          {agents.map((a) => (
            <li key={a}>
              <i className="au-dot" style={{ background: color(a) }} aria-hidden />
              {name(a)}
            </li>
          ))}
        </ul>
      )}
      <PeriodBars periods={periods} kind={kind} agents={agents} color={color} agentName={name} selected={sel.key} live={live} onSelect={setSelectedKey} />

      <div className="au-tok-basis">
        <div className="au-tok-basis-head">
          <h3>산출 근거 · {label}</h3>
          <p>
            {sel.from === sel.to ? fmtDate(sel.from, { long: true }) : `${fmtDate(sel.from, { long: true })} – ${fmtDate(sel.to, { long: true })}`}
          </p>
        </div>
        <div className="au-tok-cells">
          <section className="au-tok-cell">
            <h4>계산식</h4>
            <p className="au-tok-big">{fmt(sel.total, "tokens")}</p>
            <p className="au-tok-line">
              입력 {fmt(input, "tokens")} + 출력 {fmt(output, "tokens")}
            </p>
            <div className="au-tok-ratio" aria-hidden>
              <span className="au-tok-ratio-in" style={{ width: `${inPct}%` }} />
              <span className="au-tok-ratio-out" />
            </div>
            <p className="au-tok-note">합계에서 뺀 캐시 읽기 {fmt(cache, "tokens")}</p>
            {agents.includes("claude-code") && <p className="au-tok-note">Claude Code 입력에는 캐시 쓰기가 들어가요</p>}
          </section>

          {multi && (
            <section className="au-tok-cell">
              <h4>에이전트</h4>
              <ul className="au-tok-list">
                {rows.map((r) => (
                  <li key={r.a}>
                    <span className="au-tok-name">
                      <i className="au-dot" style={{ background: color(r.a) }} aria-hidden />
                      {name(r.a)}
                    </span>
                    <b>{fmt(r.input + r.output, "tokens")}</b>
                    <span className="au-tok-pct">{sel.total > 0 ? `${Math.round(((r.input + r.output) / sel.total) * 100)}%` : "–"}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="au-tok-cell">
            <h4>비교</h4>
            {sel.compare ? (
              <>
                <p className="au-tok-line">
                  <ChangeText change={describeChange(sel.total, sel.compare.value)} />
                  <span className="au-tok-gap">
                    {sel.compare.label} {fmt(sel.compare.value, "tokens")}
                  </span>
                </p>
                {sel.compare.sameSpan && (
                  <p className="au-tok-note">
                    {kind === "day"
                      ? "오늘 진행 중 · 어제 같은 시간까지와 비교해요"
                      : `${live ? `${sel.days}일째 진행 중` : `${fmtDate(sel.to, { long: true })}까지`} · 같은 기간끼리 비교해요`}
                  </p>
                )}
              </>
            ) : (
              <p className="au-tok-note">
                {sel.noCompare === "clipped"
                  ? `기록이 ${fmtDate(sel.from, { long: true })}에 시작돼 비교하지 않아요`
                  : sel.noCompare === "prevClipped"
                    ? `${kind === "day" ? "전날은" : kind === "week" ? "지난주는" : "지난달은"} 기록이 ${fmtDate(firstDay, { long: true })}에 시작돼 비교하지 않아요`
                    : "비교할 이전 기간이 없어요"}
              </p>
            )}
          </section>

          <section className="au-tok-cell">
            <h4>{kind === "day" ? "시간" : "날짜"}</h4>
            {kind === "day" ? (
              <>
                <p className="au-tok-sub">많이 쓴 시간</p>
                {hours ? (
                  <>
                    {busyHours.length > 0 ? (
                      <ul className="au-tok-list">
                        {busyHours.map((h) => (
                          <li key={h.hour}>
                            <span className="au-tok-name">{h.hour}시</span>
                            <b>{fmt(h.v, "tokens")}</b>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="au-tok-note">–</p>
                    )}
                    <p className="au-tok-line">
                      사용한 시간대 {usedHours} / {elapsedHours}시간
                    </p>
                  </>
                ) : (
                  <p className="au-tok-note">시간별 기록 없음</p>
                )}
              </>
            ) : (
              <>
                <p className="au-tok-line">
                  사용한 날 {sel.activeDays} / {sel.days}일
                </p>
                <p className="au-tok-line">하루 평균 {fmt(sel.days > 0 ? sel.total / sel.days : 0, "tokens")}</p>
                <p className="au-tok-sub">많이 쓴 날</p>
                {sel.topDays.length > 0 ? (
                  <ul className="au-tok-list">
                    {sel.topDays.map((d) => (
                      <li key={d.date}>
                        <span className="au-tok-name">{fmtDate(d.date, { weekday: true })}</span>
                        <b>{fmt(d.total, "tokens")}</b>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="au-tok-note">–</p>
                )}
              </>
            )}
          </section>

          {cost > 0 && (
            <section className="au-tok-cell">
              <h4>비용</h4>
              <p className="au-tok-big au-tok-mid">{fmt(cost, "cost")}</p>
              <p className="au-tok-note">Claude Code 요청을 API 정가로 환산 · 구독 요금 아님</p>
            </section>
          )}

          <section className="au-tok-cell">
            <h4>출처</h4>
            {sources && <p className="au-tok-line">{sources}</p>}
            {filled.map((r) => (
              <p key={r.a} className="au-tok-note">
                {name(r.a)} 토큰 중 {fmt(r.filled, "tokens")} ({Math.round((r.filled / (r.input + r.output)) * 100)}%)는 로그가 아니라 tokscale 캐시에서 채웠어요
              </p>
            ))}
            <p className="au-tok-note">{tz ? `${tz} 기준 날짜` : "시간대 기록 없음 · 브라우저 시간대로 표시"}</p>
            <p className="au-tok-note">{collected} 수집</p>
          </section>
        </div>
      </div>

      <details className="au-table">
        <summary>표로 보기</summary>
        <div className="au-table-scroll">
          <table>
            <thead>
              <tr>
                <th>기간</th>
                {multi && agents.map((a) => <th key={a}>{name(a)}</th>)}
                <th>합계</th>
                <th>입력</th>
                <th>출력</th>
                <th>캐시 읽기</th>
              </tr>
            </thead>
            <tbody>
              {[...periods].reverse().map((p) => {
                const ps = agents.map((a) => p.byAgent[a]);
                return (
                  <tr key={p.key}>
                    <td>
                      {periodName(p, kind)}
                      {p.inProgress ? (live ? " (진행 중)" : " (일부)") : ""}
                    </td>
                    {multi && ps.map((t, i) => <td key={agents[i]}>{fmt(t.input + t.output, "tokens")}</td>)}
                    <td>{fmt(p.total, "tokens")}</td>
                    <td>{fmt(ps.reduce((s, t) => s + t.input, 0), "tokens")}</td>
                    <td>{fmt(ps.reduce((s, t) => s + t.output, 0), "tokens")}</td>
                    <td>{fmt(ps.reduce((s, t) => s + t.cache, 0), "tokens")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

// ---------- agent share: who did the work, now vs before ----------

function ShareCard(props: { data: UsageData; view: View; metric: MetricKey; color: (a: string) => string; focus: string }) {
  const { data, view, metric, color, focus } = props;
  const rows = Object.keys(data.agents).map((a) => {
    const { cur, prev } = compare(data, view, [a], metric);
    return { a, cur, prev, change: describeChange(cur, prev) };
  });
  const totCur = rows.reduce((s, r) => s + r.cur, 0);
  const totPrev = rows.reduce((s, r) => s + r.prev, 0);
  const dim = (a: string) => focus !== "all" && focus !== a;

  const bar = (label: string, key: "cur" | "prev", total: number) => (
    <div className="au-share-row">
      <span className="au-share-label">{label}</span>
      <div className="au-share-bar">
        {total > 0 ? (
          rows
            .filter((r) => r[key] > 0)
            .map((r) => (
              <span
                key={r.a}
                className={dim(r.a) ? "is-dim" : ""}
                style={{ flexGrow: r[key], background: color(r.a) }}
                title={`${data.agents[r.a]} ${Math.round((r[key] / total) * 100)}%`}
              />
            ))
        ) : (
          <span className="au-share-empty">기록 없음</span>
        )}
      </div>
    </div>
  );

  return (
    <div className="au-card">
      <div className="au-card-head">
        <div>
          <h2>에이전트 비중</h2>
          <p className="au-card-sub">{METRICS[metric].label} 기준, 누가 일을 했나</p>
        </div>
      </div>
      <div className="au-share">
        {bar(view.prevShort, "prev", totPrev)}
        {bar(view.today ? "오늘" : "최근", "cur", totCur)}
      </div>
      <ul className="au-agents">
        {rows.map((r) => (
          <li key={r.a} className={dim(r.a) ? "is-dim" : ""}>
            <span className="au-agent-name">
              <i className="au-dot" style={{ background: color(r.a) }} aria-hidden />
              {data.agents[r.a]}
            </span>
            <span className="au-agent-share">{totCur > 0 ? `${Math.round((r.cur / totCur) * 100)}%` : "–"}</span>
            <span className="au-agent-val">
              <b>{fmt(r.cur, metric)}</b>
              <small>
                {view.prevShort} {fmt(r.prev, metric)}
              </small>
            </span>
            <ChangeText change={r.change} />
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- models ----------

function ModelsCard({ data, agents, color }: { data: UsageData; agents: string[]; color: (a: string) => string }) {
  const rows = agents
    .flatMap((a) => Object.entries(data.models[a] ?? {}).map(([model, n]) => ({ a, model, n })))
    .sort((x, y) => y.n - x.n);
  const top = rows.slice(0, 6);
  const rest = rows.slice(6);
  const total = rows.reduce((s, r) => s + r.n, 0) || 1;
  const restN = rest.reduce((s, r) => s + r.n, 0);

  return (
    <div className="au-card">
      <div className="au-card-head">
        <div>
          <h2>모델</h2>
          <p className="au-card-sub">응답 수 기준 · 전체 기간</p>
        </div>
      </div>
      <ol className="au-models">
        {top.map((r) => (
          <li key={`${r.a}/${r.model}`}>
            <span className="au-model-name" title={`${data.agents[r.a]} · ${r.model}`}>
              <i className="au-dot" style={{ background: color(r.a) }} aria-hidden />
              {r.model}
            </span>
            <span className="au-model-pct">{Math.round((r.n / total) * 100)}%</span>
            <span className="au-model-track">
              <span style={{ width: `${(r.n / top[0].n) * 100}%`, background: color(r.a) }} />
            </span>
          </li>
        ))}
        {restN > 0 && (
          <li className="au-models-rest">
            <span className="au-model-name">그 외 {rest.length}개 모델</span>
            <span className="au-model-pct">{Math.round((restN / total) * 100)}%</span>
          </li>
        )}
      </ol>
    </div>
  );
}

// ---------- table view ----------

function DataTable({ data, view, agents, metric }: { data: UsageData; view: View; agents: string[]; metric: MetricKey }) {
  let rows: { key: string; label: string; byAgent: number[]; total: number; prev: number }[];
  if (view.today) {
    const t = hourlySeries(data, agents, metric, view.end);
    const y = hourlySeries(data, agents, metric, view.prevStart);
    rows = Array.from({ length: Math.ceil(view.until) }, (_, h) => ({
      key: String(h),
      label: `${h}시`,
      byAgent: agents.map((a) => t.byAgent[a][h]),
      total: t.total[h],
      prev: y.total[h],
    }));
  } else {
    const cur = dailySeries(data, agents, metric, view.curStart, view.range);
    const prev = dailySeries(data, agents, metric, view.prevStart, view.range);
    rows = cur.map((d, i) => ({
      key: d.date,
      label: fmtDate(d.date, { weekday: true }),
      byAgent: agents.map((a) => d.byAgent[a]),
      total: d.total,
      prev: prev[i].total,
    }));
  }

  return (
    <details className="au-table">
      <summary>표로 보기</summary>
      <div className="au-table-scroll">
        <table>
          <thead>
            <tr>
              <th>{view.today ? "시간" : "날짜"}</th>
              {agents.map((a) => (
                <th key={a}>{data.agents[a]}</th>
              ))}
              {agents.length > 1 && <th>합계</th>}
              <th>{view.today ? "어제 같은 시간" : "이전 기간 같은 날"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>{r.label}</td>
                {r.byAgent.map((v, i) => (
                  <td key={agents[i]}>{fmt(v, metric)}</td>
                ))}
                {agents.length > 1 && <td>{fmt(r.total, metric)}</td>}
                <td>{fmt(r.prev, metric)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
