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

/** True only when an operator EXPLICITLY set an off-token (`0`, `false`, `off`,
 *  `no`, case/whitespace-insensitive). Absent/empty reads as NOT-disabled, so
 *  this is the inverse guard for a DEFAULT-ON toggle — a safety feature that
 *  ships on and should turn off only when someone deliberately says so. (Plain
 *  `!truthyEnv(x)` is wrong there: it reads unset as "disabled".) */
export function disabledEnv(value: string | undefined): boolean {
  return value != null && value.trim() !== "" && !truthyEnv(value);
}

// Parse a numeric environment variable. The naive `Number(process.env.X) ?? fallback`
// is a footgun: `??` only fires on `undefined`, but `Number("thirty")` is `NaN`, not
// undefined — so a typo'd value sails through as NaN and every comparison against it is
// silently false (a NaN rate limit disables the brake; a NaN TTL never reloads). And
// `Number(x) || fallback` is wrong wherever `0` is a meaningful value — it rewrites a
// deliberate `0` (deterministic temperature, an operator-disabled limiter) to the default.
// Route every numeric env read through numEnv so ONLY a non-finite parse (NaN/±Infinity,
// i.e. garbage or unset) falls back, and a legitimate 0 or negative survives untouched.
export function numEnv(value: string | undefined, fallback: number): number {
  // A BLANK value is "unset", not zero: `Number("")` is 0, so without this guard a
  // compose pass-through (`${X:-}`) or an empty `X=` line in an env file silently
  // became an explicit 0 — "worker off" for an interval, "model max" for a cap.
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
