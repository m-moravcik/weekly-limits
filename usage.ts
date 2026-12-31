import type { PanelQuotaProvider, PanelQuotaWindow } from "@infinitary/contracts";

// The app's spending-budget window: one per pay-per-use account with a budget, left = budget less spend.
export const isBudget = (w: PanelQuotaWindow) => w.id === "budget";

// The Fable model's own weekly limit has no row of its own; only an account's detail shows it.
const isFable = (w: PanelQuotaWindow) => /fable/i.test(w.id) || /fable/i.test(w.label);

export const weekly = (w: PanelQuotaWindow) => !isBudget(w) && !isFable(w) && (w.windowSeconds != null
  ? w.windowSeconds >= 6 * 86400 && w.windowSeconds <= 8 * 86400
  : w.id === "seven_day" || w.id === "weekly" || /weekly/i.test(w.label));

const own = (w: PanelQuotaWindow) => !w.id.startsWith("model:") && !isFable(w);
const fiveHour = (w: PanelQuotaWindow) => own(w) && !isBudget(w) && (w.windowSeconds != null
  ? w.windowSeconds === 5 * 3600 : w.id === "five_hour");

/** A short pause does not change the weekly ranking. Never round a little remaining quota down to zero. */
export function exhaustedFiveHour(p: PanelQuotaProvider, now: number) {
  if (p.status === "auth_required" || (!p.stale && p.status !== "ok")) return;
  const w = p.windows.find(fiveHour);
  if (w?.percentRemaining !== 0) return;
  // Only carry a stale zero forward to a known reset, never beyond it.
  if (w.resetsAtMs == null ? p.stale : w.resetsAtMs <= now) return;
  return w;
}

/** What an account's detail shows, in this order; a limit its reading does not carry is left out. */
export function detailWindows(p: PanelQuotaProvider) {
  return [
    { name: "Weekly", window: p.windows.find(w => own(w) && weekly(w)) },
    { name: "5-hour", window: p.windows.find(w => own(w) && w.windowSeconds === 5 * 3600) },
    { name: "Fable", window: p.windows.find(isFable) },
  ].filter((entry): entry is { name: string; window: PanelQuotaWindow } => entry.window != null);
}

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));

function usedPercent(remaining: number | undefined) {
  return remaining != null && Number.isFinite(remaining) ? 100 - clampPercent(remaining) : undefined;
}

const paceColors = {
  ahead: "var(--warn)",
  on_pace: "var(--accent)",
  behind: "var(--ok)",
  unknown: "var(--idle)",
};

export function usageReading(w: PanelQuotaWindow, stale: boolean, now: number) {
  const used = usedPercent(w.percentRemaining);
  // In used mode the pace marker follows the elapsed, not remaining, share of the window.
  const elapsed = w.pace && w.pace !== "unknown" && w.resetsAtMs != null && w.windowSeconds && w.windowSeconds > 0
    ? clampPercent(100 - (w.resetsAtMs - now) / (w.windowSeconds * 1000) * 100)
    : undefined;
  return {
    used,
    elapsed,
    barColor: stale ? "var(--idle)" : used != null && used >= 90 ? "var(--danger)" : paceColors[w.pace ?? "unknown"],
    valueColor: stale || used == null ? "var(--fg-3)" : used > 80 ? "var(--danger)" : used > 50 ? "var(--warn)" : "var(--fg-1)",
  };
}

/** An account with the name the person typed for it in this panel. */
export type NamedAccount = PanelQuotaProvider & { givenName?: string };

/**
 * The place a Claude account is known by ("Account 2"): all the app says about which one it is.
 * A typed name is kept by it, so it moves to another account when one is added or removed.
 */
export const claudePlace = (p: PanelQuotaProvider) =>
  p.provider === "claude" && /^Account \d+$/.test(p.accountLabel ?? "") ? p.accountLabel : undefined;

export function withNames(providers: PanelQuotaProvider[], names: Record<string, string>): NamedAccount[] {
  return providers.map(p => {
    const place = claudePlace(p);
    return place && names[place] ? { ...p, givenName: names[place] } : p;
  });
}

export function accountName(provider: NamedAccount) {
  if (provider.givenName) return { text: provider.givenName, named: true };
  return provider.accountLabel ? { text: provider.accountLabel, named: false } : undefined;
}

/**
 * A recorded provider as a person knows it. A custom connection is recorded by an internal id, so it
 * takes the name its quota reading or the record gives it, else the model it served.
 */
export function providerName(provider: string, quota: PanelQuotaProvider[], account?: string, model?: string) {
  if (!/^fm-custom-[0-9a-f]{16}$/.test(provider)) return provider;
  return quota.find(p => p.provider === provider)?.label ?? account ?? (model ? `Custom · ${model}` : "Custom connection");
}

/**
 * The chosen provider's name, as it was picked: the record alone can name one connection after
 * different models, so the picked name is kept. A rename in the quota reading wins over it.
 */
export function pickedName(provider: string, quota: PanelQuotaProvider[], kept?: string) {
  const own = quota.find(p => p.provider === provider)?.label;
  // A kept "name (2)" still belongs to the reading's "name".
  return kept && (!own || kept.startsWith(`${own} (`)) && providerName(provider, []) !== provider ? kept : providerName(provider, quota);
}

/** An account as a row names it: "Claude 7" for a numbered one, with the account only where it tells two apart. */
export function rowName(provider: PanelQuotaProvider, multiple: boolean) {
  const account = accountName(provider);
  if (!account || !(account.named || multiple)) return provider.label;
  const numbered = /^Account (\d+)$/.exec(account.text)?.[1];
  return numbered ? `${provider.label} ${numbered}` : `${provider.label} · ${account.text}`;
}

/**
 * How soon a window runs out, as a sortable key (lower first):
 * 0 runs out before its reset at its pace so far, by the moment it runs out;
 * 1 lasts until its reset, by how much of it would be used by then, most first;
 * 2 usage unread; 3 used up, by the moment it comes back.
 */
export type Urgency = { tier: 0 | 1 | 2 | 3; value: number; runsOutAt?: number };

export function urgency(w: PanelQuotaWindow, now: number): Urgency {
  const used = usedPercent(w.percentRemaining);
  if (used == null) return { tier: 2, value: 0 };
  // A used-up reading whose reset has already passed says nothing about now.
  if (Math.round(used) >= 100) return w.resetsAtMs != null && w.resetsAtMs <= now ? { tier: 2, value: 0 } : { tier: 3, value: w.resetsAtMs ?? Infinity };
  const windowMs = w.windowSeconds && w.windowSeconds > 0 ? w.windowSeconds * 1000 : undefined;
  if (w.resetsAtMs == null || windowMs == null) return { tier: 1, value: -used };
  const elapsedMs = windowMs - (w.resetsAtMs - now);
  if (used <= 0 || elapsedMs <= 0) return { tier: 1, value: -used };
  const runsOutAt = now + (100 - used) * elapsedMs / used;
  if (runsOutAt < w.resetsAtMs) return { tier: 0, value: runsOutAt, runsOutAt };
  return { tier: 1, value: -used * windowMs / elapsedMs };
}

const compare = (a: Urgency, b: Urgency) => a.tier - b.tier || a.value - b.value;

/** The windows this panel shows for one account: the weekly limits, then any spending budget. */
export const shownWindows = (p: PanelQuotaProvider) => [...p.windows.filter(weekly), ...p.windows.filter(isBudget)];

/**
 * An account's place in the list: its most urgent window. A used-up limit that covers
 * every model blocks the whole account, so the account goes last until that limit resets;
 * a used-up model limit leaves the account's other limits to rank it.
 */
function accountUrgency(p: PanelQuotaProvider, now: number): Urgency {
  const keys = shownWindows(p).map(w => ({ w, key: urgency(w, now) }));
  const blocking = keys.filter(k => k.key.tier === 3 && !k.w.id.startsWith("model:"));
  if (blocking.length) return { tier: 3, value: Math.max(...blocking.map(k => k.key.value)) };
  const open = keys.filter(k => k.key.tier !== 3);
  const ranked = (open.length ? open : keys).map(k => k.key).sort(compare);
  return ranked[0] ?? { tier: 2, value: 0 };
}

/** The accounts in order: the one that runs out soonest first, used-up ones last, each marked whether it is used up. */
export function ranked(providers: PanelQuotaProvider[], now: number) {
  return providers
    .map((provider, index) => ({ provider, index, key: accountUrgency(provider, now) }))
    .sort((a, b) => compare(a.key, b.key) || a.index - b.index)
    .map(({ provider, key }) => ({ provider, usedUp: key.tier === 3 }));
}

export const byUrgency = (providers: PanelQuotaProvider[], now: number) => ranked(providers, now).map(entry => entry.provider);

// The collapsed header names the account at the top of the list: the one that runs out soonest.
export function usedSummary(providers: PanelQuotaProvider[], now: number) {
  let top: { provider: PanelQuotaProvider; used: number } | undefined;
  for (const provider of byUrgency(providers.filter(p => !p.stale), now)) {
    const window = provider.windows.filter(weekly)
      .map(w => ({ used: usedPercent(w.percentRemaining), key: urgency(w, now) }))
      .filter(entry => entry.used != null)
      .sort((a, b) => compare(a.key, b.key))[0];
    if (window) { top = { provider, used: window.used! }; break; }
  }
  if (!top) return null;
  const { provider, used } = top;
  const repeated = providers.filter(p => p.provider === provider.provider).length > 1;
  const account = accountName(provider);
  const numbered = /^Account \d+$/.test(account?.text ?? "");
  const name = account?.named ? account.text : numbered ? rowName(provider, repeated) : repeated ? (provider.accountLabel?.split("@")[0] || provider.label) : provider.label;
  // The app refuses the whole summary when one part is over 32 characters; a cut must not split a surrogate pair.
  const text = `${Math.round(used)}% used · ${name}`.slice(0, 32).replace(/[\uD800-\uDBFF]$/, "");
  return [{ text, strong: used > 80 }];
}
