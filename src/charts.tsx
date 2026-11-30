import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  addDays,
  cumulative,
  fmt,
  fmtClock,
  fmtDate,
  parseDay,
  periodLabel,
  valueUntil,
  weekStart,
  type DayPoint,
  type MetricKey,
  type PeriodKind,
  type TokenPeriod,
} from "./usage";

// ---------- shared ----------

export function useWidth<T extends HTMLElement>(initial = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    if (!ref.current) return;
    setW(ref.current.clientWidth);
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Tidy gridline values from 0 up past `max`, about `count` steps. */
function niceTicks(max: number, count = 3): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * pow).find((s) => s >= raw)!;
  const out = [0];
  while (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
  return out;
}

/** Monotone cubic (Fritsch–Carlson): smooth, but never overshoots below zero or above a peak. */
function smoothPath(pts: [number, number][]): string {
  const n = pts.length;
  if (n === 0) return "";
  if (n === 1) return `M${pts[0][0]},${pts[0][1]}`;
  const dx = pts.slice(1).map((p, i) => p[0] - pts[i][0]);
  const slope = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / dx[i]);
  const m = pts.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    if (slope[i - 1] * slope[i] <= 0) return 0;
    const w1 = 2 * dx[i] + dx[i - 1];
    const w2 = dx[i] + 2 * dx[i - 1];
    return (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i]);
  });
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const h = dx[i] / 3;
    d += `C${(x0 + h).toFixed(1)},${(y0 + m[i] * h).toFixed(1)} ${(x1 - h).toFixed(1)},${(y1 - m[i + 1] * h).toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)}`;
  }
  return d;
}

export function Tooltip({ x, y, width, children }: { x: number; y: number; width: number; children: ReactNode }) {
  const flip = x > width - 200;
  return (
    <div className="au-tooltip" style={{ top: y, ...(flip ? { right: width - x + 14 } : { left: x + 14 }) }}>
      {children}
    </div>
  );
}

// ---------- trend: current period vs the one before ----------

const PAD = { top: 28, right: 8, bottom: 28, left: 40 };

/** `partialLast`: the last day is still in progress (data collected today), so its drop isn't real yet. */
export function TrendChart({ cur, prev, metric, partialLast = false }: { cur: DayPoint[]; prev: DayPoint[]; metric: MetricKey; partialLast?: boolean }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradId = useId();
  const clipId = useId();
  const height = width < 520 ? 200 : 260;
  const n = cur.length;
  const ticks = niceTicks(Math.max(...cur.map((d) => d.total), ...prev.map((d) => d.total)));
  const yMax = ticks[ticks.length - 1];
  const iw = width - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => PAD.top + ih - (v / yMax) * ih;
  const pts = (s: DayPoint[]) => s.map((d, i) => [x(i), y(d.total)] as [number, number]);
  const curLine = smoothPath(pts(cur));
  const area = `${curLine}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`;

  const labelEvery = n <= 7 ? 1 : Math.ceil(n / Math.max(2, Math.floor(iw / 72)));

  const onMove = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left - PAD.left) / iw) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const h = hover !== null ? { c: cur[hover], p: prev[hover] } : null;

  return (
    <div className="au-chart" ref={ref}>
      <svg
        width={width}
        height={height}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label="최근 기간과 이전 기간의 일별 비교"
      >
        <defs>
          <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--ink)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--ink)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? "au-baseline" : "au-gridline"} x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
            <text className="au-axis" x={PAD.left - 10} y={y(t)} dy="0.32em" textAnchor="end">
              {fmt(t, metric)}
            </text>
          </g>
        ))}
        {cur.map((d, i) =>
          (n - 1 - i) % labelEvery === 0 ? (
            <text key={d.date} className="au-axis" x={x(i)} y={height - 8} textAnchor={i === n - 1 ? "end" : i === 0 ? "start" : "middle"}>
              {n <= 7 ? fmtDate(d.date, { weekday: true }) : fmtDate(d.date)}
            </text>
          ) : null,
        )}

        <path d={area} fill={`url(#${gradId})`} className="au-fade" key={`a-${metric}-${n}`} />
        <path d={smoothPath(pts(prev))} className="au-line-prev" />
        {partialLast && n > 1 ? (
          <>
            {/* same curve, split at yesterday: solid up to it, dotted for today-so-far */}
            <clipPath id={`${clipId}-done`}>
              <rect x={0} y={0} width={x(n - 2)} height={height} />
            </clipPath>
            <clipPath id={`${clipId}-today`}>
              <rect x={x(n - 2)} y={0} width={width} height={height} />
            </clipPath>
            <g clipPath={`url(#${clipId}-done)`}>
              <path d={curLine} className="au-line-cur au-draw" pathLength={1} key={`l-${metric}-${n}`} />
            </g>
            <path d={curLine} className="au-line-today" clipPath={`url(#${clipId}-today)`} />
            <circle className="au-dot-today" cx={x(n - 1)} cy={y(cur[n - 1].total)} r="4" />
          </>
        ) : (
          <>
            <path d={curLine} className="au-line-cur au-draw" pathLength={1} key={`l-${metric}-${n}`} />
            {/* the end point anchors the eye on "now" */}
            <circle className="au-dot-cur" cx={x(n - 1)} cy={y(cur[n - 1].total)} r="4" />
          </>
        )}

        {hover !== null && (
          <g>
            <line className="au-crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top - 8} y2={PAD.top + ih} />
            <circle className="au-dot-prev" cx={x(hover)} cy={y(prev[hover].total)} r="4" />
            <circle className="au-dot-cur" cx={x(hover)} cy={y(cur[hover].total)} r="5" />
          </g>
        )}
      </svg>
      {h && (
        <Tooltip x={x(hover!)} y={PAD.top - 8} width={width}>
          <div className="au-tip-date">
            {fmtDate(h.c.date, { long: true, weekday: true })}
            {partialLast && hover === n - 1 && <span className="au-tip-tag">진행 중</span>}
          </div>
          <div className="au-tip-row">
            <i className="au-key au-key-cur" />
            <strong>{fmt(h.c.total, metric)}</strong>
          </div>
          <div className="au-tip-row au-tip-prev">
            <i className="au-key au-key-prev" />
            <strong>{fmt(h.p.total, metric)}</strong>
            <span>{fmtDate(h.p.date, { weekday: true })}</span>
          </div>
        </Tooltip>
      )}
    </div>
  );
}

// ---------- today vs yesterday: running totals through the day ----------

/** `until`: hours elapsed today (fractional). Yesterday is drawn in full so you can see where it ended up. */
export function TodayChart({ today, yesterday, until, metric }: { today: number[]; yesterday: number[]; until: number; metric: MetricKey }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gradId = useId();
  const height = width < 520 ? 200 : 260;
  const cumT = cumulative(today);
  const cumY = cumulative(yesterday);
  const nowT = valueUntil(today, until);
  const nowY = valueUntil(yesterday, until);
  const ticks = niceTicks(Math.max(cumY[24], nowT));
  const yMax = ticks[ticks.length - 1];
  const iw = width - PAD.left - PAD.right;
  const ih = height - PAD.top - PAD.bottom;
  const x = (h: number) => PAD.left + (h / 24) * iw;
  const y = (v: number) => PAD.top + ih - (v / yMax) * ih;

  const todayPts: [number, number][] = [];
  for (let h = 0; h <= Math.min(24, Math.floor(until)); h++) todayPts.push([x(h), y(cumT[h])]);
  if (until < 24 && until % 1 > 0) todayPts.push([x(until), y(nowT)]);
  const todayLine = smoothPath(todayPts);
  const area = todayPts.length > 1 ? `${todayLine}L${x(until)},${y(0)}L${x(0)},${y(0)}Z` : "";
  const live = until < 24;

  const onMove = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(24, Math.round(((e.clientX - r.left - PAD.left) / iw) * 24))));
  };

  return (
    <div className="au-chart" ref={ref}>
      <svg
        width={width}
        height={height}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label="오늘과 어제의 시간대별 누적 비교"
      >
        <defs>
          <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--ink)" stopOpacity="0.16" />
            <stop offset="100%" stopColor="var(--ink)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? "au-baseline" : "au-gridline"} x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} />
            <text className="au-axis" x={PAD.left - 10} y={y(t)} dy="0.32em" textAnchor="end">
              {fmt(t, metric)}
            </text>
          </g>
        ))}
        {[0, 6, 12, 18, 24].map((h) => (
          <text key={h} className="au-axis" x={x(h)} y={height - 8} textAnchor={h === 0 ? "start" : h === 24 ? "end" : "middle"}>
            {h}시
          </text>
        ))}

        <path d={smoothPath(cumY.map((v, h) => [x(h), y(v)] as [number, number]))} className="au-line-prev" />
        {area && <path d={area} fill={`url(#${gradId})`} className="au-fade" key={`a-${metric}`} />}
        <path d={todayLine} className="au-line-cur au-draw" pathLength={1} key={`l-${metric}`} />

        {live && hover === null && (
          <g className="au-now">
            <line x1={x(until)} x2={x(until)} y1={PAD.top - 8} y2={PAD.top + ih} />
            <text x={x(until)} y={PAD.top - 14} textAnchor={until > 20 ? "end" : until < 4 ? "start" : "middle"}>
              지금 {fmtClock(until)}
            </text>
            {/* the gap between "me now" and "me yesterday at this time" */}
            <line className={`au-gap ${nowT >= nowY ? "is-up" : "is-down"}`} x1={x(until)} x2={x(until)} y1={y(nowY)} y2={y(nowT)} />
            <circle className="au-dot-prev" cx={x(until)} cy={y(nowY)} r="4" />
          </g>
        )}
        <circle className="au-dot-cur" cx={x(until)} cy={y(nowT)} r="5" />

        {hover !== null && (
          <g>
            <line className="au-crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.top - 8} y2={PAD.top + ih} />
            <circle className="au-dot-prev" cx={x(hover)} cy={y(cumY[hover])} r="4" />
            {hover <= until && <circle className="au-dot-cur" cx={x(hover)} cy={y(cumT[hover])} r="5" />}
          </g>
        )}
      </svg>
      {hover !== null && (
        <Tooltip x={x(hover)} y={PAD.top - 8} width={width}>
          <div className="au-tip-date">{hover}시까지 누적</div>
          <div className="au-tip-row">
            <i className="au-key au-key-cur" />
            <strong>{hover <= until ? fmt(cumT[hover], metric) : "–"}</strong>
            <span>오늘</span>
          </div>
          <div className="au-tip-row au-tip-prev">
            <i className="au-key au-key-prev" />
            <strong>{fmt(cumY[hover], metric)}</strong>
            <span>어제</span>
          </div>
        </Tooltip>
      )}
    </div>
  );
}

// ---------- calendar heatmap: every day on record ----------

const GAP = 3;
const LABEL_W = 22;

export function CalendarHeatmap({ days, metric, end }: { days: Map<string, number>; metric: MetricKey; end: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ date: string; x: number; y: number } | null>(null);

  // up to a year, as many weeks as fit at ≥10px, cells stretched to fill the width
  const weeks = Math.max(1, Math.min(53, Math.floor((width - LABEL_W) / (10 + GAP))));
  const cell = (width - LABEL_W) / weeks - GAP;
  const start = addDays(weekStart(end), -(weeks - 1) * 7);
  const height = 18 + 7 * (cell + GAP);

  // 4 levels by quartile of active days, so one huge day doesn't wash out the rest
  const nonzero = [...days.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const q = [0.25, 0.5, 0.75].map((p) => nonzero[Math.floor(p * (nonzero.length - 1))] ?? 0);
  const level = (v: number) => (v <= 0 ? 0 : v <= q[0] ? 1 : v <= q[1] ? 2 : v <= q[2] ? 3 : 4);

  const cells = [];
  const months = [];
  let lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    const monday = addDays(start, w * 7);
    const m = parseDay(monday).getMonth();
    if (m !== lastMonth) {
      if (w < weeks - 1) months.push({ x: LABEL_W + w * (cell + GAP), label: `${m + 1}월` });
      lastMonth = m;
    }
    for (let d = 0; d < 7; d++) {
      const date = addDays(monday, d);
      if (date > end) continue;
      const v = days.get(date) ?? 0;
      const cx = LABEL_W + w * (cell + GAP);
      const cy = 18 + d * (cell + GAP);
      cells.push(
        <rect
          key={date}
          x={cx}
          y={cy}
          width={cell}
          height={cell}
          rx={Math.min(3, cell / 4)}
          className={`au-cell au-l${level(v)}${hover?.date === date ? " is-hover" : ""}`}
          onPointerEnter={() => setHover({ date, x: cx + cell / 2, y: cy })}
          onPointerLeave={() => setHover(null)}
        />,
      );
    }
  }

  return (
    <div className="au-chart" ref={ref}>
      <svg width={width} height={height} role="img" aria-label="일별 활동 캘린더">
        {months.map((m) => (
          <text key={m.x} className="au-axis" x={m.x} y={10}>
            {m.label}
          </text>
        ))}
        {["월", "수", "금"].map((d, i) => (
          <text key={d} className="au-axis" x={0} y={18 + (i * 2) * (cell + GAP) + cell / 2} dy="0.32em">
            {d}
          </text>
        ))}
        {cells}
      </svg>
      {hover && (
        <Tooltip x={hover.x} y={hover.y - 6} width={width}>
          <div className="au-tip-date">{fmtDate(hover.date, { long: true, weekday: true })}</div>
          <div className="au-tip-row">
            <strong>{fmt(days.get(hover.date) ?? 0, metric)}</strong>
          </div>
        </Tooltip>
      )}
    </div>
  );
}

// ---------- token totals by month / week: stacked bars, one per period ----------

const BAR_PAD = { top: 24, right: 8, bottom: 36, left: 40 };

export function PeriodBars(props: {
  periods: TokenPeriod[];
  kind: PeriodKind;
  agents: string[];
  color: (agent: string) => string;
  agentName: (agent: string) => string;
  selected: string;
  live: boolean;
  onSelect: (key: string) => void;
}) {
  const { periods, kind, agents, color, agentName, selected, live, onSelect } = props;
  const partial = live ? "진행 중" : "일부";
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const slots = useRef<(HTMLDivElement | null)[]>([]);
  const height = width < 520 ? 180 : 220;
  const n = periods.length;
  const totals = periods.map((p) => p.total);
  const ticks = niceTicks(Math.max(0, ...totals));
  const yMax = ticks[ticks.length - 1];
  const iw = width - BAR_PAD.left - BAR_PAD.right;
  const ih = height - BAR_PAD.top - BAR_PAD.bottom;
  const slotW = n > 0 ? iw / n : iw;
  const barW = Math.min(28, slotW * 0.6);
  const y = (v: number) => BAR_PAD.top + ih - (v / yMax) * ih;
  const cx = (i: number) => BAR_PAD.left + slotW * (i + 0.5);
  const labelEvery = Math.ceil(n / Math.max(2, Math.floor(iw / 72)));

  const pick = (i: number) => {
    onSelect(periods[i].key);
    slots.current[i]?.focus();
  };
  const onKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(periods[i].key);
    } else if (e.key === "ArrowLeft" && i > 0) {
      e.preventDefault();
      pick(i - 1);
    } else if (e.key === "ArrowRight" && i < n - 1) {
      e.preventDefault();
      pick(i + 1);
    }
  };

  /** Segments stack from the baseline in `agents` order. Only the topmost one has rounded corners. */
  const bar = (p: TokenPeriod, i: number) => {
    const x0 = cx(i) - barW / 2;
    const vals = agents.map((a) => p.byAgent[a].input + p.byAgent[a].output);
    const topAgent = vals.reduce((t, v, k) => (v > 0 ? k : t), -1);
    let cum = 0;
    const marks = vals.map((v, k) => {
      if (v <= 0) return null;
      const top = y(cum + v);
      const bottom = y(cum) - (cum > 0 ? 2 : 0);
      cum += v;
      const h = bottom - top;
      if (h <= 0) return null;
      const fill = { fill: color(agents[k]), fillOpacity: p.inProgress ? 0.45 : 1 };
      if (k !== topAgent) return <rect key={agents[k]} x={x0} y={top} width={barW} height={h} style={fill} />;
      const r = Math.min(4, h, barW / 2);
      const d = `M${x0},${bottom}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + barW - r}Q${x0 + barW},${top} ${x0 + barW},${top + r}V${bottom}Z`;
      return <path key={agents[k]} d={d} style={fill} />;
    });
    let outline = null;
    if (p.inProgress && cum > 0) {
      const top = y(cum);
      const r = Math.min(4, y(0) - top, barW / 2);
      const d = `M${x0},${y(0)}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + barW - r}Q${x0 + barW},${top} ${x0 + barW},${top + r}V${y(0)}Z`;
      outline = <path d={d} className="au-tok-outline" />;
    }
    return (
      <g key={p.key} className="au-tok-bar" style={{ opacity: p.key === selected ? 1 : 0.4 }}>
        {marks}
        {outline}
      </g>
    );
  };

  const hp = hover !== null ? periods[hover] : null;
  const first = periods[0];

  return (
    <div className="au-chart au-tok-chart" ref={ref}>
      <svg width={width} height={height}>
        {ticks.map((t) => (
          <g key={t}>
            <line className={t === 0 ? "au-baseline" : "au-gridline"} x1={BAR_PAD.left} x2={width - BAR_PAD.right} y1={y(t)} y2={y(t)} />
            <text className="au-axis" x={BAR_PAD.left - 10} y={y(t)} dy="0.32em" textAnchor="end">
              {fmt(t, "tokens")}
            </text>
          </g>
        ))}
        {periods.map((p, i) => (
          <g key={p.key}>
            {bar(p, i)}
            {(n - 1 - i) % labelEvery === 0 && (
              <text
                className="au-axis"
                x={i === n - 1 ? cx(i) + barW / 2 : i === 0 ? cx(i) - barW / 2 : cx(i)}
                y={height - 22}
                textAnchor={i === n - 1 ? "end" : i === 0 ? "start" : "middle"}
              >
                {periodLabel(p, kind, i === 0)}
              </text>
            )}
            {p.inProgress && p.total > 0 && (
              <text className="au-axis" x={Math.min(cx(i), width - BAR_PAD.right - 14)} y={y(p.total) - 6} textAnchor="middle">
                {partial}
              </text>
            )}
          </g>
        ))}
        {first?.clipped && (
          <text className="au-axis" x={cx(0) - barW / 2} y={height - 6} textAnchor="start">
            기록 시작 {fmtDate(first.from)}
          </text>
        )}
        {periods.map((p, i) =>
          p.key === selected ? <rect key={p.key} className="au-tok-pick" x={cx(i) - barW / 2} y={y(0) - 1} width={barW} height={2} /> : null,
        )}
      </svg>
      {periods.map((p, i) => (
        <div
          key={p.key}
          ref={(el) => {
            slots.current[i] = el;
          }}
          className="au-tok-slot"
          role="button"
          tabIndex={0}
          aria-pressed={p.key === selected}
          aria-label={`${periodLabel(p, kind, i === 0)} ${fmt(p.total, "tokens")}${p.inProgress ? ` ${partial}` : ""}`}
          style={{ left: BAR_PAD.left + slotW * i, width: slotW, height }}
          onClick={() => onSelect(p.key)}
          onKeyDown={(e) => onKey(e, i)}
          onPointerEnter={() => setHover(i)}
          onPointerLeave={() => setHover(null)}
        />
      ))}
      {hp && hover !== null && (
        <Tooltip x={cx(hover)} y={BAR_PAD.top - 8} width={width}>
          <div className="au-tip-date">
            {hp.from === hp.to ? fmtDate(hp.from) : `${fmtDate(hp.from)}–${fmtDate(hp.to)}`}
            {hp.inProgress && <span className="au-tip-tag">{partial}</span>}
          </div>
          {hp.clipped && <div className="au-tip-date">기록 시작 {fmtDate(hp.from)}</div>}
          {agents.map((a) => (
            <div key={a} className="au-tip-row">
              <i className="au-dot" style={{ background: color(a) }} aria-hidden />
              <span>{agentName(a)}</span>
              <strong>{fmt(hp.byAgent[a].input + hp.byAgent[a].output, "tokens")}</strong>
            </div>
          ))}
          <div className="au-tip-row">
            <span>합계</span>
            <strong>{fmt(hp.total, "tokens")}</strong>
          </div>
        </Tooltip>
      )}
    </div>
  );
}
