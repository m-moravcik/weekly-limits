import type { PanelReads, SqlAnswer, SqlParam, SqlValue } from "@infinitary/contracts";

// Tokens as the app's own record counts them (v_usage_v1): one row per model
// request (Pi) or turn (Claude). The headline counts exactly what Settings ->
// Usage counts in tokens: input + output + cache read + cache write, summed
// over every request in the span (crew, first mate and other work), with each
// local day as Usage counts it. A span whose requests recorded no count at
// all is unknown, never zero.

/** What one hour or one day of the record holds. */
export type Tally = {
  /** Rows in the record. */
  rows: number;
  /** Rows that recorded no token count at all; Usage adds nothing for them. */
  uncounted: number;
  input: number | null;
  output: number | null;
  /** Cache reads plus cache writes. */
  cache: number | null;
};

/** One bar: a tally, a span before the record began, a span still to come, one not read yet, or one the host would not read. */
export type Slot =
  | { kind: "tally"; tally: Tally }
  | { kind: "unrecorded" }
  | { kind: "future" }
  | { kind: "unread" }
  | { kind: "missing" };

const COLUMNS = `COUNT(*) AS n,
  SUM(CASE WHEN input IS NULL AND output IS NULL AND cache_read IS NULL AND cache_write IS NULL THEN 1 ELSE 0 END) AS u,
  SUM(input) AS i, SUM(output) AS o,
  SUM(cache_read) AS cr, SUM(cache_write) AS cw`;

/** Today, hour by hour since local midnight. */
export const HOURS_QUERY = `SELECT CAST((at - ?) / 3600000 AS INTEGER) AS h, ${COLUMNS}
  FROM v_usage_v1 WHERE at >= ? AND at < ? GROUP BY 1`;

/**
 * One finished day. A whole month in one query runs past the host's 250 ms cap
 * once the record holds a few weeks, so each past day is its own small query.
 */
export const DAY_QUERY = `SELECT ${COLUMNS} FROM v_usage_v1 WHERE at >= ? AND at < ?`;

/** When the record begins: days before it were never recorded, not empty. */
export const FIRST_QUERY = `SELECT MIN(at) AS a FROM v_usage_v1`;

const num = (v: SqlValue | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function tallyOf(row: Record<string, SqlValue> | undefined): Tally {
  const cr = num(row?.cr);
  const cw = num(row?.cw);
  return {
    rows: num(row?.n) ?? 0,
    uncounted: num(row?.u) ?? 0,
    input: num(row?.i),
    output: num(row?.o),
    cache: cr == null && cw == null ? null : (cr ?? 0) + (cw ?? 0),
  };
}

/**
 * Input + output + cache, as Usage adds them; null when no row recorded any
 * count. Nothing recorded is nothing spent.
 */
export function tokensOf(t: Tally): number | null {
  if (t.rows === 0) return 0;
  if (t.input == null && t.output == null && t.cache == null) return null;
  return (t.input ?? 0) + (t.output ?? 0) + (t.cache ?? 0);
}

const add = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : a + b);

/**
 * Several slots summed as Usage sums them. Only a span the host would not
 * read makes the sum a lower bound; requests with no count add nothing, as in Usage.
 */
export function sumOf(slots: Slot[]): { tally: Tally; tokens: number | null; atLeast: boolean } {
  let tally: Tally = { rows: 0, uncounted: 0, input: null, output: null, cache: null };
  let tokens: number | null = 0;
  let unread = false;
  let uncounted = false;
  let known = false;
  for (const s of slots) {
    if (s.kind === "unread" || s.kind === "missing") unread = true;
    if (s.kind !== "tally") continue;
    const t = s.tally;
    tally = {
      rows: tally.rows + t.rows,
      uncounted: tally.uncounted + t.uncounted,
      input: add(tally.input, t.input),
      output: add(tally.output, t.output),
      cache: add(tally.cache, t.cache),
    };
    const own = tokensOf(t);
    if (own == null) uncounted = true;
    else { tokens = (tokens ?? 0) + own; known = true; }
  }
  if (!known && (unread || uncounted)) tokens = null;
  return { tally, tokens, atLeast: unread && tokens != null && tokens > 0 };
}

/** Counts the way people say them: 940, 12.4k, 1.2M, 3.4B. */
export function formatTokens(n: number): string {
  const short = (v: number, unit: string) => `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}${unit}`;
  if (n < 1000) return String(Math.round(n));
  if (n < 999_500) return short(n / 1e3, "k");
  if (n < 999_500_000) return short(n / 1e6, "M");
  return short(n / 1e9, "B");
}

/**
 * Asks once: subscribes, keeps the first answer and lets go, so the query does
 * not run again on every event in the app. A canceled ask never answers.
 */
export function askOnce(reads: PanelReads, sql: string, params: SqlParam[]): { answer: Promise<SqlAnswer>; cancel: () => void } {
  let stop: (() => void) | undefined;
  let done = false;
  const answer = new Promise<SqlAnswer>(resolve => {
    stop = reads.subscribe("sql", { sql, params }, value => {
      if (done) return;
      done = true;
      resolve(value);
      queueMicrotask(() => stop?.());
    });
  });
  return { answer, cancel: () => { done = true; stop?.(); } };
}

/**
 * One small read per span, in turn: one read over the whole record runs past the host's 250 ms cap.
 * The span's bounds follow `params`. A refused span sets `failed`; the others are still read.
 */
export function askSpans(reads: PanelReads, sql: string, params: SqlParam[], spans: [number, number][]) {
  let stop: (() => void) | undefined;
  let done = false;
  const answer = (async () => {
    const rows: Record<string, SqlValue>[] = [];
    let failed = false;
    for (const span of spans) {
      // A canceled read never answers, as askOnce does not.
      if (done) await new Promise<never>(() => {});
      const q = askOnce(reads, sql, [...params, ...span]);
      stop = q.cancel;
      const a = await q.answer;
      if ("refused" in a) failed = true;
      else rows.push(...a.rows);
    }
    return { rows, failed };
  })();
  return { answer, cancel: () => { done = true; stop?.(); } };
}

/** Local midnight of the day holding `ms`, and the days after it, DST-safe. */
export function dayStart(ms: number, plusDays = 0): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + plusDays);
  return d.getTime();
}

export function monthStart(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(1);
  return d.getTime();
}

/** Every day of the month holding `ms`, as [start, end) in local time. */
export function daysOfMonth(ms: number): { start: number; end: number }[] {
  const first = monthStart(ms);
  const out: { start: number; end: number }[] = [];
  for (let start = first; new Date(start).getMonth() === new Date(first).getMonth(); start = dayStart(start, 1)) {
    out.push({ start, end: dayStart(start, 1) });
  }
  return out;
}
