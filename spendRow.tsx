import { useEffect, useState } from "react";
import type { PanelProps, PanelQuotaProvider, PanelReads, SqlValue } from "@infinitary/contracts";
import { monthDay, spendFrom, usd } from "./budget";
import { NameLink } from "./nameLink";
import { askOnce, askSpans, FIRST_QUERY } from "./tokens";
import { pickedName } from "./usage";

const SPEND_ON_QUERY = `
  SELECT COUNT(*) AS records, COUNT(cost) AS priced, SUM(cost) AS cost, MIN(at) AS since
  FROM v_usage_v1
  WHERE provider = ? AND at >= ? AND at < ?`;

// The sum reads the whole record, week by week, so it runs every ten minutes, not on every event in the app.
const EVERY_MS = 10 * 60_000;
const SPAN_MS = 7 * 86_400_000;

const amount = (value: number) => (value > 0 && value < 0.01 ? "<$0.01" : usd(value));

type Read = { provider: string; failed: boolean; rows: Record<string, SqlValue>[] };

/** Everything the app's record holds as spent on one provider. */
export function SpendRow({ provider, kept, quota, reads, point, now }: { provider: string; kept?: string; quota: PanelQuotaProvider[]; reads: PanelReads; point: PanelProps["point"]; now: number }) {
  const [read, setRead] = useState<Read | null>(null);
  const turn = Math.floor(now / EVERY_MS);
  useEffect(() => {
    let live = true;
    const first = askOnce(reads, FIRST_QUERY, []);
    let cancel = first.cancel;
    // A refused read keeps this provider's last number rather than blanking it.
    const keep = (next: Read) => setRead(last => (next.failed && last?.provider === provider && !last.failed ? last : next));
    void first.answer.then(async a => {
      if (!live) return;
      if ("refused" in a) return keep({ provider, failed: true, rows: [] });
      const from = a.rows[0]?.a;
      const end = (turn + 1) * EVERY_MS;
      const spans: [number, number][] = [];
      if (typeof from === "number") for (let at = from; at < end; at += SPAN_MS) spans.push([at, at + SPAN_MS]);
      const q = askSpans(reads, SPEND_ON_QUERY, [provider], spans);
      cancel = q.cancel;
      const { rows, failed } = await q.answer;
      if (live) keep({ provider, failed, rows });
    });
    return () => { live = false; cancel(); };
  }, [reads, provider, turn]);
  if (read?.provider !== provider) return null;
  const sum = (key: string) => read.rows.reduce((total, r) => total + Number(r[key] ?? 0), 0);
  // A sum with a week missing is not the whole spend, so it is not shown as one.
  const spend = read.failed ? undefined : spendFrom(sum("records"), sum("priced"), sum("cost"));
  const since = read.rows.map(r => r.since).filter((v): v is number => typeof v === "number");
  const name = pickedName(provider, quota, kept);
  const total = spend ? `${spend.partial ? "≥" : ""}${amount(spend.usd)}` : "–";
  const note = spend
    ? `Spent on ${name}${since.length ? ` since ${monthDay(Math.min(...since))}` : ""}, estimated at its list price from the app's usage record, not the provider's bill.`
    : `What was spent on ${name} could not be read from the app's usage record.`;
  return <div className="wl-row wl-spend" role="group" title={note} aria-label={`${name}: ${total}. ${note}`}>
    <span className="wl-name"><NameLink name={name} point={point} /></span>
    <span className="wl-value">{total}</span>
  </div>;
}
