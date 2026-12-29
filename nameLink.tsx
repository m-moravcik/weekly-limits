import { MicroLabel } from "@infinitary/ui";
import type { PanelProps } from "@infinitary/contracts";

/** A name that opens Usage in Settings on a click, a tap, Enter or Space. */
export function NameLink({ name, point }: { name: string; point: PanelProps["point"] }) {
  const openUsage = () => void point.openSettings("usage");
  return <span
    className="wl-press"
    role="button"
    tabIndex={0}
    aria-label={`${name}: open Usage in Settings`}
    onClick={openUsage}
    onKeyDown={e => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      if (!e.repeat) openUsage();
    }}
  ><MicroLabel>{name}</MicroLabel></span>;
}
