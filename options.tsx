import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Input, MicroLabel } from "@infinitary/ui";
import type { PanelQuotaProvider, PanelReads, PanelStore, StoreValue } from "@infinitary/contracts";
import { claudePlace, pickedName, providerName } from "./usage";
import { askSpans, dayStart } from "./tokens";

const PROVIDERS_QUERY = `
  SELECT provider, MAX(account_label) AS account, MAX(model) AS model
  FROM v_usage_v1 WHERE cost IS NOT NULL AND at >= ? AND at < ? GROUP BY provider`;
const PROVIDER_DAYS = 30;

type Recorded = { account?: string; model?: string };

/** One stored value, shown as set at once and re-read when another window writes it. */
function useStored<T extends StoreValue>(store: PanelStore, key: string, empty: T) {
  const [value, setValue] = useState<T>(empty);
  useEffect(() => {
    let live = true;
    const read = () => void store.get(key).then(stored => { if (live) setValue((stored ?? empty) as T); });
    read();
    const stop = store.subscribe(changed => { if (changed === key) read(); });
    return () => { live = false; stop(); };
  }, [store, key]);
  const save = useCallback((next: T) => {
    setValue(next);
    void (next === empty ? store.delete(key) : store.set(key, next));
  }, [store, key]);
  return [value, save] as const;
}

const NO_NAMES: Record<string, string> = {};

/** What the person set in this panel: account names by place, and the provider whose spend has a row (none is off). */
export function useSettings(store: PanelStore) {
  const [names, setNames] = useStored<Record<string, string>>(store, "names", NO_NAMES);
  const [spendProvider, setSpendProvider] = useStored<string | null>(store, "spendProvider", null);
  const [spendName, setSpendName] = useStored<string | null>(store, "spendName", null);
  return { names, setNames, spendProvider, setSpendProvider, spendName, setSpendName };
}

/** The field keeps its own words while typed in: the store's echo of an earlier key must not rewrite them. */
function NameField({ place, name, onName }: { place: string; name: string; onName: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="wl-option">
    <MicroLabel>{place}</MicroLabel>
    <Input value={draft ?? name} maxLength={24} placeholder="Name" wordHint aria-label={`Name for Claude ${place}`}
      onChange={e => { setDraft(e.target.value); onName(e.target.value.trim()); }}
      onBlur={() => setDraft(null)} />
  </label>;
}

/** Names for the Claude accounts and the optional spend row, opened from the panel's header button. */
export function Options({ settings, providers, reads, onClose }: {
  settings: ReturnType<typeof useSettings>;
  providers: PanelQuotaProvider[];
  reads: PanelReads;
  onClose: () => void;
}) {
  const { names, setNames, spendProvider, setSpendProvider, spendName, setSpendName } = settings;
  const places = providers.map(claudePlace).filter((place): place is string => place != null)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const [recorded, setRecorded] = useState<Map<string, Recorded>>(new Map());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const now = Date.now();
    const days = Array.from({ length: PROVIDER_DAYS }, (_, i): [number, number] => [dayStart(now, -i), dayStart(now, 1 - i)]);
    const q = askSpans(reads, PROVIDERS_QUERY, [], days);
    void q.answer.then(({ rows, failed }) => {
      if (!live) return;
      const found = new Map<string, Recorded>();
      for (const r of rows) {
        if (typeof r.provider !== "string") continue;
        const was = found.get(r.provider);
        found.set(r.provider, {
          account: was?.account ?? (typeof r.account === "string" ? r.account : undefined),
          model: was?.model ?? (typeof r.model === "string" ? r.model : undefined),
        });
      }
      setRecorded(found);
      setFailed(failed);
    });
    return () => { live = false; q.cancel(); };
  }, [reads]);
  // The chosen one stays listed before the record is read, and if the record no longer holds it.
  const ids = [...new Set([...(spendProvider ? [spendProvider] : []), ...recorded.keys()])].sort();
  // The chosen one is named first, so it keeps the name it was picked under and the others avoid it.
  const chosen = spendProvider ? pickedName(spendProvider, providers, spendName ?? undefined) : undefined;
  const taken = new Set(chosen ? [chosen] : []);
  const choices = ids.map(id => {
    if (id === spendProvider && chosen) return { id, name: chosen };
    const base = providerName(id, providers, recorded.get(id)?.account, recorded.get(id)?.model);
    let name = base;
    for (let nth = 2; taken.has(name); nth++) name = `${base} (${nth})`;
    taken.add(name);
    return { id, name };
  });
  const pick = (id: string) => {
    setSpendProvider(id || null);
    setSpendName(choices.find(choice => choice.id === id)?.name ?? null);
  };

  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
    box.current?.querySelector<HTMLElement>("input, select")?.focus();
  }, []);

  const rename = (place: string, name: string) => {
    const { [place]: _was, ...others } = names;
    const next = name ? { ...others, [place]: name } : others;
    setNames(Object.keys(next).length ? next : NO_NAMES);
  };

  return <div ref={box} className="wl-options" role="group" aria-label="Panel options" onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
    {places.length > 0 && <>
      <MicroLabel>Claude account names</MicroLabel>
      {places.map(place => <NameField key={place} place={place} name={names[place] ?? ""} onName={name => rename(place, name)} />)}
      <p className="wl-hint">A name follows the account's place in the list, not the account. After adding or removing a Claude account, check the names.</p>
    </>}
    <label className="wl-option">
      <MicroLabel>Spend row</MicroLabel>
      <select value={spendProvider ?? ""} aria-label="Provider whose spend gets a row" onChange={e => pick(e.target.value)}>
        <option value="">Off</option>
        {choices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
    <p className="wl-hint">{failed ? "Part of the usage record could not be read, so this list may miss a provider." : `Lists providers with priced use in the last ${PROVIDER_DAYS} days.`}</p>
    <Button variant="ghost" size="sm" onClick={onClose}>Done</Button>
  </div>;
}
