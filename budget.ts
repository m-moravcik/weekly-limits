import type { PanelQuotaWindow, SqlAnswer } from "@infinitary/contracts";

// One budget period's priced spend for one account, from the app's own usage record.
export const SPEND_QUERY = `
  SELECT COUNT(*) AS records, COUNT(cost) AS priced, SUM(cost) AS cost
  FROM v_usage_v1
  WHERE account_label = ? AND at >= ? AND at < ?`;

/** The budget's current calendar period, from the window the app reads it into. */
export function budgetPeriod(w: PanelQuotaWindow) {
  if (w.resetsAtMs == null || !w.windowSeconds || w.windowSeconds <= 0) return undefined;
  return { start: w.resetsAtMs - w.windowSeconds * 1000, end: w.resetsAtMs };
}

export function periodName(w: PanelQuotaWindow) {
  const days = (w.windowSeconds ?? 0) / 86400;
  return days >= 27 ? "Monthly" : days >= 6 ? "Weekly" : days >= 0.9 ? "Daily" : "Budget";
}

export type Spend = { usd: number; partial: boolean };

/**
 * The period's spend, or undefined when it is not known. As the app counts a budget:
 * no records is nothing spent; records with none priced is unknown, never zero; unpriced
 * records beside priced ones leave the sum a lower bound.
 */
export function spendOf(answer: SqlAnswer | null): Spend | undefined {
  if (!answer || "refused" in answer) return undefined;
  const row = answer.rows[0];
  return spendFrom(Number(row?.records ?? 0), Number(row?.priced ?? 0), typeof row?.cost === "number" ? row.cost : undefined);
}

export function spendFrom(records: number, priced: number, cost: number | undefined): Spend | undefined {
  if (records === 0) return { usd: 0, partial: false };
  if (priced === 0 || cost === undefined) return undefined;
  return { usd: Math.max(0, cost), partial: priced < records };
}

/**
 * The budget amount, worked out from the app's own reading: left% = 100 * (budget - spend) / budget,
 * so budget = spend / used share. Only while something is spent and something is left;
 * at nothing spent or the whole budget spent the reading does not fix the amount.
 */
export function budgetAmount(spend: Spend | undefined, w: PanelQuotaWindow) {
  if (!spend || spend.usd <= 0 || w.percentRemaining == null || !Number.isFinite(w.percentRemaining)) return undefined;
  const usedShare = (100 - w.percentRemaining) / 100;
  if (usedShare <= 0 || usedShare >= 1) return undefined;
  return spend.usd / usedShare;
}

export function usd(value: number, whole = false) {
  const cents = Math.round(value * 100) / 100;
  const digits = whole && Math.abs(cents - Math.round(cents)) < 0.005 ? 0 : 2;
  return `$${cents.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function monthDay(ms: number) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(ms));
}
