import { useEffect, useState } from "react";
import type { PanelProps, PanelReads, SqlAnswer } from "@infinitary/contracts";
import { monthDay, spendOf, usd } from "./budget";
import { NameLink } from "./nameLink";
import { askOnce } from "./tokens";

// Everything the app has paid TypeSafe for Jev, as its own record prices each request.
const JEV_QUERY = `
  SELECT COUNT(*) AS records, COUNT(cost) AS priced, SUM(cost) AS cost, MIN(at) AS since
  FROM v_usage_v1
  WHERE provider = 'typesafe'`;

// The query reads the whole record, so it runs every ten minutes, not on every event in the app.
const EVERY_MS = 10 * 60_000;

// Zita keeps no record of its Jev spend that a panel could read. Its notes and session files hold one test:
// 18,902 input tokens of jev-1.16.0 at $0.021 per million. Change this by hand when Zita uses Jev again.
const ZITA = { usd: 0.000397, on: "Dec 20" };

const amount = (value: number) => (value > 0 && value < 0.01 ? "<$0.01" : usd(value));

/** What Jev has cost so far, Infinitary and Zita together. Not TypeSafe's balance: its API gives that to no ordinary key. */
export function JevRow({ reads, point, now }: { reads: PanelReads; point: PanelProps["point"]; now: number }) {
  const [answer, setAnswer] = useState<SqlAnswer | null>(null);
  const turn = Math.floor(now / EVERY_MS);
  useEffect(() => {
    const q = askOnce(reads, JEV_QUERY, []);
    // A refused read keeps the last number rather than blanking it.
    void q.answer.then(a => { if (!("refused" in a)) setAnswer(a); });
    return q.cancel;
  }, [reads, turn]);
  if (!answer || "refused" in answer) return null;
  const spend = spendOf(answer);
  const since = answer.rows[0]?.since;
  const total = spend ? `${spend.partial ? "≥" : ""}${amount(spend.usd + ZITA.usd)}` : "–";
  const note = `Spent on Jev${typeof since === "number" ? ` since ${monthDay(since)}` : ""}, Infinitary and Zita together, estimated at TypeSafe's list price. Zita's part is one test on ${ZITA.on}, not read live.`;
  return <div className="wl-row wl-jev" role="group" title={note} aria-label={`Jev: ${total}. ${note}`}>
    <span className="wl-name"><NameLink name="Jev" point={point} /></span>
    <span className="wl-value">{total}</span>
  </div>;
}
