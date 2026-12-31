import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { PanelProps, PanelReads } from "@infinitary/contracts";
import {
  askOnce, DAY_QUERY, dayStart, daysOfMonth, FIRST_QUERY, formatTokens, HOURS_QUERY,
  sumOf, tallyOf, tokensOf, type Slot, type Tally,
} from "./tokens";
import { NameLink } from "./nameLink";

const HOUR = 3_600_000;
const EMPTY: Tally = { rows: 0, uncounted: 0, input: null, output: null, cache: null };

/** A bar as the chart draws it, with the words its readout says while it is active. */
type Bar = { slot: Slot; when: string; current: boolean };

const two = (n: number) => String(n).padStart(2, "0");
const hourWords = (start: number) => {
  const a = new Date(start);
  const b = new Date(start + HOUR);
  return `${two(a.getHours())}:00–${two(b.getHours())}:00`;
};
const dayWords = (ms: number) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(ms));
const monthWords = (ms: number) => new Intl.DateTimeFormat("en-US", { month: "long" }).format(new Date(ms));

/** What a sum reads as in the value column: blank while still being read, a dash when unknown. */
function valueOf(sum: ReturnType<typeof sumOf>, pending: boolean): string {
  if (pending) return "";
  if (sum.tokens == null) return "–";
  return `${sum.atLeast ? "≥" : ""}${formatTokens(sum.tokens)}`;
}

/** The small line under a chart: input, output and cache. */
function partsOf(t: Tally): string {
  const parts: string[] = [];
  if (t.input != null) parts.push(`in ${formatTokens(t.input)}`);
  if (t.output != null) parts.push(`out ${formatTokens(t.output)}`);
  if (t.cache != null && t.cache > 0) parts.push(`cache ${formatTokens(t.cache)}`);
  return parts.join(" · ");
}

/** What a number leaves out: a span the host would not read, or requests that kept no token count. */
function atLeastWords(sum: ReturnType<typeof sumOf>): string | undefined {
  if (sum.atLeast) return "At least: part of the record could not be read";
  const n = sum.tally.uncounted;
  return n > 0 ? `${n.toLocaleString("en-US")} ${n === 1 ? "request" : "requests"} kept no token count, as in Usage` : undefined;
}

function slotWords(slot: Slot): string {
  switch (slot.kind) {
    case "future": return "Still to come";
    case "unrecorded": return "Before the app's record began";
    case "unread": return "";
    case "missing": return "Could not be read";
    case "tally": {
      const t = slot.tally;
      if (t.rows === 0) return "No tokens";
      if (tokensOf(t) == null) return "Counts not recorded";
      return partsOf(t);
    }
  }
}

/** One span's chart: its bars, then one line naming the bar the pointer or the arrow keys rest on. */
function Chart({ label, bars, idle, idleLeft, why }: {
  label: string;
  bars: Bar[];
  idle: string;
  idleLeft?: string;
  why?: string;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const active = hovered ?? focused;

  // On a short rail the grown panel is cut at its end: bring the chart and its line into sight,
  // once the rail has given the page its new height.
  const detail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (detail.current?.closest("[data-phone]")) return;
    const show = () => detail.current?.scrollIntoView({ block: "nearest" });
    show();
    window.addEventListener("resize", show);
    return () => window.removeEventListener("resize", show);
  }, []);

  const counts = bars.map(b => (b.slot.kind === "tally" ? tokensOf(b.slot.tally) : null));
  const top = Math.max(0, ...counts.map(c => c ?? 0));
  const reachable = bars.map((b, i) => (b.slot.kind === "future" ? -1 : i)).filter(i => i >= 0);
  const now = bars.findIndex(b => b.current);

  const activeBar = active != null ? bars[active] : undefined;
  const activeSum = activeBar ? sumOf([activeBar.slot]) : undefined;
  const activeValue = activeBar?.slot.kind === "tally" && activeSum ? valueOf(activeSum, false) : "";
  const activeWhy = activeSum ? atLeastWords(activeSum) : undefined;
  const lead = activeBar ? activeBar.when : idleLeft;
  const words = activeBar ? slotWords(activeBar.slot) : idle;

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (reachable.length === 0) return;
    const at = focused == null ? -1 : reachable.indexOf(focused);
    const to = e.key === "ArrowLeft" || e.key === "ArrowUp" ? Math.max(0, at - 1)
      : e.key === "ArrowRight" || e.key === "ArrowDown" ? Math.min(reachable.length - 1, at + 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? reachable.length - 1
      : null;
    if (to == null) return;
    e.preventDefault();
    setFocused(reachable[to]);
  };

  return <div className="tok-detail" ref={detail}>
    <div
      className="tok-chart"
      style={{ gridTemplateColumns: `repeat(${bars.length}, 1fr)` }}
      tabIndex={0}
      role="group"
      aria-label={`${label} by ${label === "Today" ? "hour" : "day"}. Arrow keys step through the bars.`}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(f => f ?? (now >= 0 ? now : reachable[reachable.length - 1] ?? null))}
      onBlur={() => setFocused(null)}
      onMouseLeave={() => setHovered(null)}
    >
      {bars.map((b, i) => {
        const c = counts[i];
        const h = c == null || top === 0 ? 0 : Math.max(2, Math.round((c / top) * 100));
        return <span
          key={i}
          className="tok-slot"
          data-kind={b.slot.kind}
          data-current={b.current || undefined}
          data-active={active === i || undefined}
          data-unknown={b.slot.kind === "tally" && c == null && b.slot.tally.rows > 0 ? true : undefined}
          onMouseEnter={() => setHovered(i)}
          aria-hidden="true"
        >
          {h > 0 && <span className="tok-bar" style={{ height: `${h}%` }} />}
        </span>;
      })}
    </div>
    <div className="tok-readout" aria-live="polite">
      {lead && <span className="tok-when">{lead}</span>}
      {activeValue && <span className="tok-amount" title={activeWhy}>{activeValue}</span>}
      <span className="tok-words">{words}</span>
      {activeWhy && <span className="tok-hidden">{activeWhy}</span>}
    </div>
    {(activeBar ? activeWhy : why) && <div className="tok-why" aria-hidden="true">{activeBar ? activeWhy : why}</div>}
  </div>;
}

type Span = "today" | "month";

/** One number: its name opens Usage; its count opens its chart while the pointer or focus rests on it, and a press opens or closes it. */
function Total({ span, label, value, why, open, point, onHover, onFocusOpen, onPress }: {
  span: Span;
  label: string;
  value: string;
  why?: string;
  open: boolean;
  point: PanelProps["point"];
  onHover: (span: Span) => void;
  onFocusOpen: (span: Span) => void;
  onPress: (span: Span) => void;
}) {
  return <div
    className="tok-total"
    data-span={span}
    data-open={open || undefined}
    title={why}
    // A tap also enters: only a mouse hovers, so a tap's own press decides.
    onPointerEnter={e => { if (e.pointerType === "mouse") onHover(span); }}
  >
    <NameLink name={label} point={point} />
    <span
      className="tok-count"
      tabIndex={0}
      role="button"
      aria-expanded={open}
      aria-label={`${label}: ${value || "being read"} tokens${why ? `. ${why}` : ""}`}
      // The keyboard's focus only: a press focuses first and would then close what focus opened.
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) onFocusOpen(span); }}
      onClick={() => onPress(span)}
      onKeyDown={e => {
        if (e.key !== "ArrowDown" && e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (e.key !== "ArrowDown") {
          if (!e.repeat) onPress(span);
          return;
        }
        (e.currentTarget.closest(".tok")?.querySelector(".tok-chart") as HTMLElement | null)?.focus();
      }}
    >
      <span className="tok-value">{value}</span>
    </span>
  </div>;
}

/** Today's and the month's tokens, read from the app's record as the panel's clock moves. */
export function useTokens(reads: PanelReads, now: number) {
  const today = dayStart(now);
  const tomorrow = dayStart(now, 1);
  const hourKey = Math.floor(now / HOUR);

  // When the record begins: days before it are not recorded, not empty.
  const [first, setFirst] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const q = askOnce(reads, FIRST_QUERY, []);
    void q.answer.then(a => {
      if (!live || "refused" in a) return;
      const at = a.rows[0]?.a;
      setFirst(typeof at === "number" ? at : null);
    });
    return () => { live = false; q.cancel(); };
  }, [reads, today]);

  // Today by the hour, asked again each minute as `now` moves. A live read would run it again on
  // every event in the app, which kept the record's process busy around the clock.
  const [hours, setHours] = useState<Map<number, Tally> | null>(null);
  useEffect(() => setHours(null), [today]);
  useEffect(() => {
    const q = askOnce(reads, HOURS_QUERY, [today, today, tomorrow]);
    void q.answer.then(a => {
      if ("refused" in a) return;
      setHours(new Map(a.rows.map(r => [Number(r.h), tallyOf(r)])));
    });
    return q.cancel;
  }, [reads, today, tomorrow, now]);

  // The month's finished days, one small query each, read again once an hour for late records.
  const month = useMemo(() => daysOfMonth(today), [today]);
  const [days, setDays] = useState<Map<number, Slot>>(new Map());
  useEffect(() => {
    if (first === undefined) return;
    let live = true;
    let cancel: (() => void) | undefined;
    const todo = month.filter(d => d.end <= today && first != null && d.end > first);
    void (async () => {
      for (const d of todo) {
        if (!live) return;
        const q = askOnce(reads, DAY_QUERY, [d.start, d.end]);
        cancel = q.cancel;
        const a = await q.answer;
        if (!live) return;
        setDays(prev => {
          const next = new Map(prev);
          if (!("refused" in a)) next.set(d.start, { kind: "tally", tally: tallyOf(a.rows[0]) });
          else if (!prev.has(d.start)) next.set(d.start, { kind: "missing" });
          return next;
        });
      }
    })();
    return () => { live = false; cancel?.(); };
  }, [reads, month, today, first, hourKey]);

  const hourCount = Math.round((tomorrow - today) / HOUR);
  const currentHour = Math.floor((now - today) / HOUR);
  const hourBars: Bar[] = Array.from({ length: hourCount }, (_, h) => {
    const start = today + h * HOUR;
    const slot: Slot = h > currentHour ? { kind: "future" }
      : first != null && start + HOUR <= first ? { kind: "unrecorded" }
      : hours == null ? { kind: "unread" }
      : { kind: "tally", tally: hours.get(h) ?? EMPTY };
    return { slot, when: hourWords(start), current: h === currentHour };
  });
  const todaySum = sumOf(hourBars.map(b => b.slot));
  const todayPending = hourBars.some(b => b.slot.kind === "unread");

  const dayBars: Bar[] = month.map(d => {
    const slot: Slot = d.start >= tomorrow ? { kind: "future" }
      : d.start === today ? (todayPending ? { kind: "unread" } : { kind: "tally", tally: todaySum.tally })
      : first === undefined ? { kind: "unread" }
      : first == null || d.end <= first ? { kind: "unrecorded" }
      : days.get(d.start) ?? { kind: "unread" };
    return { slot, when: d.start === today ? `${dayWords(d.start)}, today` : dayWords(d.start), current: d.start === today };
  });
  const monthSum = sumOf(dayBars.map(b => b.slot));
  const monthPending = dayBars.some(b => b.slot.kind === "unread");
  // A month the record began in says so, since its earlier days have no bars.
  const recordFrom = first != null && first > month[0].start ? `Since ${dayWords(first)}` : undefined;

  const todayValue = valueOf(todaySum, todayPending);
  const monthValue = valueOf(monthSum, monthPending);
  const monthName = monthWords(today);

  return {
    /** The record holds something: the row has numbers to show even with no quota reading. */
    available: typeof first === "number",
    todayValue, monthValue, monthName, hourBars, dayBars, todaySum, monthSum, todayPending, monthPending, recordFrom,
  };
}

/** The panel's last row: today and the month. A name opens Usage; a count opens its chart, on rest or on a press. */
export function TokensRow({ tokens, point }: { tokens: ReturnType<typeof useTokens>; point: PanelProps["point"] }) {
  const { todayValue, monthValue, monthName, hourBars, dayBars, todaySum, monthSum, todayPending, monthPending, recordFrom } = tokens;

  // Resting, the row is two numbers; the chart of the one the pointer is on, or focus or a press opened, shows under them.
  const [hoverOpen, setHoverOpen] = useState<Span | null>(null);
  const [keptOpen, setKeptOpen] = useState<Span | null>(null);
  const open = hoverOpen ?? keptOpen;
  const press = (span: Span) => setKeptOpen(kept => (kept === span ? null : span));

  return <div
    className="tok"
    onMouseLeave={() => setHoverOpen(null)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setKeptOpen(null); }}
  >
    <div className="tok-totals">
      <Total span="today" label="Today" value={todayValue} why={atLeastWords(todaySum)} open={open === "today"} point={point} onHover={setHoverOpen} onFocusOpen={setKeptOpen} onPress={press} />
      <Total span="month" label={monthName} value={monthValue} why={atLeastWords(monthSum)} open={open === "month"} point={point} onHover={setHoverOpen} onFocusOpen={setKeptOpen} onPress={press} />
    </div>
    {open === "today" && <Chart
      key="today"
      label="Today"
      bars={hourBars}
      idleLeft="Today"
      idle={todayPending ? "" : partsOf(todaySum.tally) || "No tokens yet today"}
      why={atLeastWords(todaySum)}
    />}
    {open === "month" && <Chart
      key="month"
      label={monthName}
      bars={dayBars}
      idleLeft={recordFrom ?? monthName}
      idle={monthPending ? "" : partsOf(monthSum.tally) || "No tokens this month"}
      why={atLeastWords(monthSum)}
    />}
  </div>;
}
