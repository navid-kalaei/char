import { displayNowMs } from "@/lib/now";

/**
 * Relative timestamps for chat lists. Default ("5m ago", "just now") suits
 * roomy rows; `suffix: false` gives the compact form ("5m", "now") for tight
 * slots like the history rail's fixed-width timestamp column. Past a week,
 * both fall back to a short date ("May 31"). A FUTURE `ts` (a row written on
 * the real clock after a pinned display instant — see `displayNowMs`) reads
 * "just now"/"now", which is stable.
 */
export function formatRelativeTime(
  ts: number,
  opts?: { suffix?: boolean }
): string {
  const suffix = opts?.suffix ?? true;
  const ago = suffix ? " ago" : "";
  const diff = displayNowMs() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return suffix ? "just now" : "now";
  if (m < 60) return `${m}m${ago}`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h${ago}`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d${ago}`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}
