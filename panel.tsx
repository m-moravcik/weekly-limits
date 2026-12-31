import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Disclosure, MicroLabel } from "@infinitary/ui";
import type { PanelProps, PanelQuotaProvider, PanelQuotaSnapshot, PanelQuotaWindow, PanelReads, SqlAnswer } from "@infinitary/contracts";
import { accountName, detailWindows, exhaustedFiveHour, isBudget, ranked, rowName, urgency, usageReading, usedSummary, weekly, withNames, type NamedAccount } from "./usage";
import { budgetAmount, budgetPeriod, monthDay, periodName, SPEND_QUERY, spendOf, usd } from "./budget";
import { NameLink } from "./nameLink";
import { SpendRow } from "./spendRow";
import { Options, useSettings } from "./options";
import { askOnce } from "./tokens";
import { TokensRow, useTokens } from "./tokensRow";
import styles from "./limits.css";

// The phone draws a panel with its text enlarged and no side padding; it alone sets this factor.
const phoneScale = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--inf-text-scale")) || 0;

// The reset's weekday and 24-hour clock time, as "Sun 14:00".
function dayTime(ms: number) {
  const parts = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${get("weekday")} ${get("hour")}:${get("minute")}`;
}
function duration(ms: number) {
  const mins = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(mins / 1440), h = Math.floor(mins % 1440 / 60), m = mins % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

/** Keep the reading together when a long name needs its own line. Only account names open Usage. */
function Named({ name, title, point, budget, children, ...row }: { name: string; title?: string; point?: PanelProps["point"]; budget?: boolean; children: ReactNode; "aria-label": string; "aria-describedby"?: string; rest?: string; focusable: boolean }) {
  return <div className="wl-row" data-budget={budget || undefined} role={point ? "group" : "img"} aria-label={row["aria-label"]} aria-describedby={row["aria-describedby"]} title={row.rest} tabIndex={row.focusable ? 0 : undefined}>
    <span className="wl-name" title={title}>{point ? <NameLink name={name} point={point} /> : <MicroLabel>{name}</MicroLabel>}</span>
    {budget ? children : <span className="wl-reading">{children}</span>}
  </div>;
}

function Bar({ used, elapsed, color, stale }: { used?: number; elapsed?: number; color: string; stale: boolean }) {
  return <span className="wl-meter">
    {used != null && <span className="wl-fill" style={{ width: `${used}%`, background: color, opacity: stale ? 0.4 : 1 }} />}
    {elapsed != null && <span className="wl-elapsed" style={{ left: `${elapsed}%` }} />}
  </span>;
}

/** How old a stale reading is, short enough for the reset's place. */
function oldness(measuredAt: number | undefined, now: number) {
  if (!measuredAt) return "old";
  const mins = Math.max(0, Math.floor((now - measuredAt) / 60000));
  return mins < 60 ? `${mins}m old` : mins < 1440 ? `${Math.floor(mins / 60)}h old` : `${Math.floor(mins / 1440)}d old`;
}

/** What a stale account says in full where its row has room only for the age. */
const asOf = (measuredAt: number | undefined, now: number) => measuredAt ? `as of ${duration(now - measuredAt)} ago` : "as of unknown time";

/** The moment a limit runs out at its pace so far, or that it lasts: why an account sits where it does in the list. */
function outlookOf(w: PanelQuotaWindow, now: number) {
  const { tier, runsOutAt } = urgency(w, now);
  return runsOutAt != null ? `Runs out about ${dayTime(runsOutAt)} at this pace` : tier === 1 && w.resetsAtMs != null && w.windowSeconds ? "Lasts until reset at this pace" : undefined;
}

type RowNaming = { name: string; spoken: string; nameTitle?: string; point?: PanelProps["point"] };

/** One weekly limit. The one its account's detail shows is handed `detailId` and leaves its hover words to the detail. */
function WeeklyRow({ window: w, stale, measuredAt, now, name, spoken, nameTitle, point, detailId }: RowNaming & { window: PanelQuotaWindow; stale: boolean; measuredAt?: number; now: number; detailId?: string }) {
  const { used, elapsed, barColor, valueColor } = usageReading(w, stale, now);
  const value = used == null ? "–" : `${Math.round(used)}%`;
  const reset = w.resetsAtMs != null ? dayTime(w.resetsAtMs) : undefined;
  // The reading's own reset words may use a 12-hour clock; the time the panel formats wins when it has one.
  const resetLabel = reset ? `Resets ${reset}` : w.resetText;
  const hint = [resetLabel, stale ? undefined : outlookOf(w, now)].filter(Boolean).join(" · ") || undefined;
  const description = `${spoken}, ${w.label}: ${used == null ? "usage unavailable" : `${value} used`}${stale ? `, ${asOf(measuredAt, now)}` : ""}${hint ? ` · ${hint}` : ""}`;
  return <Named name={name} title={nameTitle} point={point} aria-label={description} aria-describedby={detailId} rest={detailId ? undefined : hint} focusable={hint != null || detailId != null}>
    <Bar used={used} elapsed={elapsed} color={barColor} stale={stale} />
    <span className="wl-value" style={{ color: valueColor }}>{value}</span>
    {stale
      ? <span className="wl-reset" data-stale title={detailId ? undefined : asOf(measuredAt, now)}>{oldness(measuredAt, now)}</span>
      : <span className="wl-reset" title={reset && !detailId ? `in ${duration(w.resetsAtMs! - now)}` : undefined}>{reset}</span>}
  </Named>;
}

// A pay-per-use account's spending budget: this period's estimated spend in dollars, against the app's own budget reading.
function BudgetRow({ window: w, account, stale, measuredAt, reads, now, spoken, nameTitle }: Omit<RowNaming, "name" | "point"> & { window: PanelQuotaWindow; account?: string; stale: boolean; measuredAt?: number; reads: PanelReads; now: number }) {
  const period = budgetPeriod(w);
  const [answer, setAnswer] = useState<SqlAnswer | null>(null);
  useEffect(() => setAnswer(null), [account, period?.start, period?.end]);
  // Asked again each minute as `now` moves, never on every event in the app.
  useEffect(() => {
    if (!account || !period) return;
    const q = askOnce(reads, SPEND_QUERY, [account, period.start, period.end]);
    // A refused read keeps the last good answer for this account and period.
    void q.answer.then(next => setAnswer(last => ("refused" in next && last && !("refused" in last) ? last : next)));
    return q.cancel;
  }, [reads, account, period?.start, period?.end, now]);
  const spend = spendOf(answer);
  const amount = budgetAmount(spend, w);
  const { used, elapsed, barColor, valueColor } = usageReading(w, false, now);
  const name = periodName(w);
  const usedText = used == null ? "budget use unknown" : `${Math.round(used)}% of the budget used`;
  const spent = spend && `${spend.partial ? "at least " : ""}${usd(spend.usd)}`;
  const reset = w.resetsAtMs != null ? monthDay(w.resetsAtMs) : undefined;
  const note = "Estimated at the connection's prices from the app's usage record, not the provider's balance or bill.";
  const description = `${spoken}, ${name === "Budget" ? name : `${name} budget`}: ${spent ? `${spent} spent${amount ? ` of ${usd(amount, true)}` : ""}, ` : ""}${usedText}${reset ? `, resets ${reset}` : ""}. ${spend ? note : ""}`.trim();
  return <Named budget name={name} title={nameTitle} aria-label={description} rest={`${usedText}${spend ? ` · ${note}` : ""}`} focusable>
    <Bar used={used} elapsed={elapsed} color={barColor} stale={false} />
    <span className="wl-value" style={{ color: valueColor }}>
      {spend
        ? <>{spend.partial ? "≥" : ""}{usd(spend.usd)}<span className="wl-quiet">{amount ? ` of ${usd(amount, true)}` : " spent"}</span></>
        : used == null ? "–" : `${Math.round(used)}%`}
    </span>
    {stale
      ? <span className="wl-reset" data-stale title={asOf(measuredAt, now)}>{oldness(measuredAt, now)}</span>
      : <span className="wl-reset" title={reset ? `in ${duration(w.resetsAtMs! - now)}` : undefined}>{reset}</span>}
  </Named>;
}

/** An account's detail is open while the mouse rests on it or the keyboard is in it, or from a tap until the next one. */
function useDetailOpen() {
  const account = useRef<HTMLElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mouse = useRef(false);
  const [hovered, setHovered] = useState(false);
  const [kept, setKept] = useState<"focus" | "tap" | null>(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!kept) return;
    const away = (e: PointerEvent) => { if (!account.current?.contains(e.target as Node)) setKept(null); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [kept]);
  return {
    open: hovered || kept != null,
    kept: kept != null,
    handlers: {
      ref: account,
      // A short rest, so a pointer on its way elsewhere opens nothing. A tap also enters: its own press decides.
      onPointerEnter: (e: React.PointerEvent) => { if (e.pointerType !== "touch") timer.current = setTimeout(() => setHovered(true), 150); },
      onPointerLeave: () => { clearTimeout(timer.current); setHovered(false); },
      onPointerDown: (e: React.PointerEvent) => { mouse.current = e.pointerType === "mouse"; },
      // The name keeps its own press, which opens Usage.
      onClick: (e: React.MouseEvent) => { if (!mouse.current && !(e.target as Element).closest(".wl-press")) setKept(was => was === "tap" ? null : "tap"); },
      onFocus: (e: React.FocusEvent) => { if (e.target.matches(":focus-visible")) setKept("focus"); },
      onBlur: (e: React.FocusEvent) => { if (!e.currentTarget.contains(e.relatedTarget)) setKept(was => was === "focus" ? null : was); },
    },
  };
}

/**
 * The weekly limit, the 5-hour window and Fable: what is used, what is left and when each resets.
 * Drawn over the panel from the account's own row down, so no row moves; it slides up to stay
 * in the part of the panel the rail shows, and only a panel shorter than it grows, at its end.
 */
function AccountDetail({ id, name, limits, stale, measuredAt, kept, now }: { id: string; name: string; limits: ReturnType<typeof detailWindows>; stale: boolean; measuredAt?: number; kept: boolean; now: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const detail = box.current, panel = detail?.closest<HTMLElement>(".wl");
    if (!detail || !panel) return;
    const height = detail.offsetHeight;
    if (height > panel.offsetHeight) panel.style.minHeight = `${height}px`;
    const place = (seen: DOMRectReadOnly) => {
      const row = detail.parentElement!.getBoundingClientRect().top;
      setTop(Math.max(seen.top, Math.min(row, seen.bottom - height)) - row);
    };
    place(panel.getBoundingClientRect());
    // The rail scrolls around the panel's page, so only an intersection says which part is in sight.
    const watch = new IntersectionObserver(([entry]) => {
      watch.disconnect();
      if (entry.intersectionRect.height > 0) place(entry.intersectionRect);
    });
    watch.observe(panel);
    return () => { watch.disconnect(); panel.style.minHeight = ""; };
  }, [limits.length]);
  const week = limits.find(limit => limit.name === "Weekly")?.window;
  const note = stale ? asOf(measuredAt, now) : week && outlookOf(week, now);
  return <div ref={box} className="wl-detail" id={id} role="tooltip" data-kept={kept || undefined} style={{ top }}>
    <div className="wl-detail-head"><MicroLabel>{name}</MicroLabel>{note && <span className="wl-detail-note" data-stale={stale || undefined}>{note}</span>}</div>
    {limits.map(({ name: limit, window: w }) => {
      const { used, valueColor } = usageReading(w, stale, now);
      // A share read before a reset that has passed says nothing about now.
      const passed = w.resetsAtMs != null && w.resetsAtMs <= now;
      const percent = used != null && !passed ? Math.round(used) : undefined;
      return <div key={limit} className="wl-detail-row">
        <MicroLabel>{limit}</MicroLabel>
        <span className="wl-value" style={{ color: percent != null ? valueColor : "var(--fg-3)" }}>{percent != null
          ? <>{percent}% used <span className="wl-quiet">· {100 - percent}% left</span></>
          : "–"}</span>
        <span className="wl-detail-reset">{passed ? "reset passed" : w.resetsAtMs != null
          ? <><span>resets {dayTime(w.resetsAtMs)}</span> <span className="wl-quiet">in {duration(w.resetsAtMs - now)}</span></>
          : w.resetText ?? "no reset time"}</span>
      </div>;
    })}
  </div>;
}

function Account({ provider: p, usedUp, multiple, reads, point, now }: { provider: NamedAccount; usedUp: boolean; multiple: boolean; reads: PanelReads; point: PanelProps["point"]; now: number }) {
  const name = rowName(p, multiple);
  const nameTitle = accountName(p)?.named ? p.accountLabel : undefined;
  const windows = p.windows.filter(weekly).sort((a, b) => Number(a.id.startsWith("model:")) - Number(b.id.startsWith("model:")));
  const budgets = p.windows.filter(isBudget);
  const pause = exhaustedFiveHour(p, now);
  const signIn = p.status === "auth_required";
  const note = signIn ? `Sign in again${p.detail ? ` · ${p.detail}` : ""}`
    : windows.length === 0 && budgets.length === 0 ? p.detail || (p.status === "ok" ? "No weekly window in this reading" : p.status === "not_measured" ? "Usage isn't readable on this account's sign-in." : "Not read this time")
    : undefined;
  // One weekly window and nothing else: the account is that one row.
  const single = windows.length === 1 && budgets.length === 0 && !note;
  const row = { spoken: name, nameTitle };
  // A used-up account stays as it is: only one with something left has a detail.
  const limits = usedUp ? [] : detailWindows(p);
  const detail = useDetailOpen();
  const detailId = useId();
  return <section className="wl-account" {...(limits.length > 0 ? detail.handlers : undefined)}>
    {!single && <div className="wl-name" title={nameTitle}><NameLink name={name} point={point} /></div>}
    {windows.map((w, i) => <WeeklyRow key={`${w.id}-${i}`} {...row} nameTitle={single ? nameTitle : undefined} point={single ? point : undefined} name={single ? name : w.label} window={w} stale={p.stale} measuredAt={p.measuredAt} now={now} detailId={limits.some(limit => limit.window === w) ? detailId : undefined} />)}
    {budgets.map((w, i) => <BudgetRow key={`${w.id}-${i}`} {...row} window={w} account={p.accountLabel} stale={p.stale} measuredAt={p.measuredAt} reads={reads} now={now} />)}
    {pause && <div className="wl-pause" data-stale={p.stale || undefined}>
      <span>5h used up{p.stale ? ` · ${oldness(p.measuredAt, now)}` : ""}</span>
      <span>{pause.resetsAtMs != null ? `Resets ${dayTime(pause.resetsAtMs)}` : pause.resetText || "Reset time unknown"}</span>
    </div>}
    {note && <div className="wl-note">{note}{p.stale ? ` · ${asOf(p.measuredAt, now)}` : ""}</div>}
    {limits.length > 0 && detail.open && <AccountDetail id={detailId} name={name} limits={limits} stale={p.stale} measuredAt={p.measuredAt} kept={detail.kept} now={now} />}
  </section>;
}

export default function Panel({ reads, rail, point, store, asks }: PanelProps) {
  const [snapshot, setSnapshot] = useState<PanelQuotaSnapshot>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => reads.subscribe("quota.snapshot", setSnapshot), [reads]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer); }, []);
  const settings = useSettings(store);
  const [options, setOptions] = useState(false);
  useEffect(() => asks.subscribe(button => { if (button === "options") setOptions(open => !open); }), [asks]);
  const read = snapshot?.providers ?? [];
  const providers = withNames(read, settings.names);
  const tokens = useTokens(reads, now);
  const shows = providers.length > 0 || tokens.available;
  useEffect(() => {
    if (!rail) return;
    rail.show(shows, snapshot ? "No AI accounts signed in" : "No quota reading yet");
    // Folded: the nearest limit, then today's tokens.
    const parts = [...(usedSummary(providers, now) ?? []), ...(tokens.todayValue ? [{ text: `Today ${tokens.todayValue}` }] : [])];
    rail.summarize(parts.length ? parts : null);
  }, [snapshot, shows, rail, now, tokens.todayValue, settings.names]);
  if (!shows) return null;
  // Accounts with something left stay open, soonest to run out first; used-up ones fold away until a click.
  const list = ranked(providers, now);
  const usedUp = list.filter(entry => entry.usedUp);
  const account = ({ provider: p, usedUp }: { provider: NamedAccount; usedUp: boolean }, index: number) =>
    <Account key={`${p.provider}:${p.accountLabel ?? p.label}:${index}`} provider={p} usedUp={usedUp} multiple={providers.filter(other => other.provider === p.provider).length > 1} reads={reads} point={point} now={now} />;
  return <div className="wl" data-phone={phoneScale() > 0 || undefined}>
    <style>{styles}</style>
    {options && <Options settings={settings} providers={read} reads={reads} onClose={() => setOptions(false)} />}
    {list.filter(entry => !entry.usedUp).map(account)}
    {usedUp.length > 0 && <div className="wl-used"><Disclosure label="Used up" count={usedUp.length}>
      <div className="wl-used-list">{usedUp.map(account)}</div>
    </Disclosure></div>}
    <div className="wl-tokens" data-ruled={providers.length > 0 || undefined}>
      {settings.spendProvider && <SpendRow provider={settings.spendProvider} kept={settings.spendName ?? undefined} quota={read} reads={reads} point={point} now={now} />}
      <TokensRow tokens={tokens} point={point} />
    </div>
  </div>;
}
