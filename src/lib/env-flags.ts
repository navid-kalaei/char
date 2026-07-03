// Parse a boolean-intent environment variable. The naive `Boolean(process.env.X)`
// is a footgun for flags because `Boolean("0") === true` — so `X=0` (intending
// "off") silently reads as ON. Route every on/off env toggle through truthyEnv
// so "0", "false", "off", "" and unset all mean OFF.
//
// Presence checks (a URL or secret that is either set or not) do NOT belong here —
// for those, non-empty-string IS the signal and `Boolean(...)`/`!= null` is correct.

/** True when an env var reads as an affirmative toggle. Treats undefined, "",
 *  "0", "false", "off", and "no" (case/whitespace-insensitive) as false; every
 *  other non-empty value as true. */
export function truthyEnv(value: string | undefined): boolean {
  if (value == null) return false;
  const v = value.trim().toLowerCase();
  if (v === "" || v === "0" || v === "false" || v === "off" || v === "no") return false;
  return true;
}
