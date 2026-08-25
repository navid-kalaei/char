/**
 * User demographics (age + gender) — the single source of truth for collecting,
 * validating, and reading the two facts we cannot get any other way.
 *
 * Why we store these ourselves: Discord's OAuth (the `identify email` scope we
 * request) returns username/email/avatar/locale but NO birthday and NO gender —
 * Discord has no gender field at all. Email/password signup obviously carries
 * neither. So both login paths are blind to age/gender, and the only honest
 * answer is to ask the user. Collection happens once at /onboarding (a gate that
 * runs after login, so Discord users are covered too).
 *
 * We store the BIRTHDATE (ISO "YYYY-MM-DD"), never a raw age integer, so the age
 * is always derived fresh and can't silently rot. `gender` is constrained to a
 * known set here so the value stays queryable/aggregatable.
 */

export const GENDER_OPTIONS = [
  { value: "male", label: "Male" },
  { value: "female", label: "Female" },
  { value: "nonbinary", label: "Non-binary" },
  { value: "other", label: "Other" },
  { value: "undisclosed", label: "Prefer not to say" },
] as const;

export type Gender = (typeof GENDER_OPTIONS)[number]["value"];

const GENDER_VALUES = new Set<string>(GENDER_OPTIONS.map((o) => o.value));

export function isValidGender(value: unknown): value is Gender {
  return typeof value === "string" && GENDER_VALUES.has(value);
}

/**
 * Gender theming is PARKED — `GENDER_THEMING_ENABLED` is false, so EVERY user
 * (and every page) gets the house blue. Flip the flag to true to bring it back;
 * nothing else has to move, because this function is the only producer of a
 * `theme-*` class in the whole app and `app-shell.tsx` is its only caller.
 *
 * Deliberately parked rather than deleted: the map below and the `.theme-*`
 * blocks in globals.css stay, so reactivation is a one-line flip rather than a
 * rewrite. `demographics.test.ts` guards both halves — that this returns ""
 * today, and that the parked map + token blocks still exist.
 *
 * The flag is EXPORTED because it governs the whole feature, not just this
 * function: app-theme-shell.tsx hides the admin theme picker behind it too
 * (nothing to preview while no user can be themed). One flip brings back both.
 *
 * A code const, not an env flag, on purpose: this is a product decision, not a
 * per-deploy one, and a `NEXT_PUBLIC_*` would drag in a Dockerfile ARG, a
 * compose build arg and a check:env rule for nothing.
 *
 * When enabled, it maps a user's gender to an accent-theme class defined in
 * globals.css. Only the accent hue shifts — backgrounds/text stay on the shared
 * dark base — so the app stays cohesive and readable. Male and undisclosed both
 * fall through to "" (the house blue): undisclosed gives no signal, so we infer
 * none. The returned class is applied to the authenticated-app subtree by the
 * app shell; public pages keep the default blue.
 */
// ponytail: parked, not deleted — see the doc comment above.
export const GENDER_THEMING_ENABLED = false;

export function genderThemeClass(gender: string | null | undefined): string {
  if (!GENDER_THEMING_ENABLED) return "";
  switch (gender) {
    case "female":
      return "theme-rose";
    case "nonbinary":
      return "theme-amethyst";
    case "other":
      return "theme-teal";
    default:
      return "";
  }
}

export function genderLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  return GENDER_OPTIONS.find((o) => o.value === value)?.label ?? value;
}

/**
 * Whether an authenticated user still owes something at /onboarding: BOTH
 * demographics (birthdate + gender) and — since the community layer landed — a
 * claimed `@handle`. A null user (logged out) never needs onboarding.
 *
 * This is the single predicate behind the gate; it must be enforced at EVERY
 * authenticated entry point, not just one route group: `(app)/layout.tsx` covers
 * the app sections, and `(public)/page.tsx` (Discover at `/`, the post-auth
 * landing) covers the public landing — otherwise a freshly signed-up user lands
 * on `/` and slips past the age/demographics gate.
 *
 * Handle-missing joins this predicate ON PURPOSE (community architecture §2)
 * rather than getting a gate of its own: extending the one predicate makes the
 * one-time handle prompt inherit all four existing mounts, so there is no fifth
 * place to forget. `handle` rides `session.user` because it is declared as an
 * `input: false` additionalField in auth.ts — readable, unwritable by clients.
 * /onboarding itself decides WHICH step is owed.
 */
export function needsOnboarding(
  user:
    | { birthdate?: string | null; gender?: string | null; handle?: string | null }
    | null
    | undefined
): boolean {
  return !!user && (!user.birthdate || !user.gender || !user.handle);
}

// The minimum age to use Char at all. Char is an adults-only (18+) platform:
// signup/onboarding rejects younger birthdates (validateBirthdate) and existing
// accounts below the floor are locked out (isMinor → /eighteen-plus). Adjust
// here if the product decision changes.
const ADULT_AGE = 18;
// A sane upper bound to reject typos / garbage dates (e.g. year 1850).
const MAX_AGE = 120;

/**
 * True when the stored birthdate makes the user an adult (>= ADULT_AGE). A
 * missing/unknown/malformed birthdate is treated as NOT adult, so we never
 * positively claim adulthood without knowing it. This is the single source of
 * truth for the platform-wide 18+ invariant.
 */
export function isAdultBirthdate(birthdate: string | null | undefined): boolean {
  const age = ageFromBirthdate(birthdate);
  return age != null && age >= ADULT_AGE;
}

/**
 * True when the user has POSITIVELY told us they are under 18 — a stored
 * birthdate below the floor. Deliberately distinct from !isAdultBirthdate: a
 * missing birthdate means "demographics not collected yet", which is
 * needsOnboarding's job, not a lockout. Gates must check isMinor FIRST (a minor
 * missing gender must hit the /eighteen-plus exit page, not the onboarding
 * form, whose API would reject them anyway).
 */
export function isMinor(
  user: { birthdate?: string | null } | null | undefined
): boolean {
  return !!user?.birthdate && !isAdultBirthdate(user.birthdate);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Compute whole-year age from an ISO birthdate. Returns null for missing or
 * malformed input. Pure (no Date.now in a way that breaks determinism — it does
 * read the clock, which is correct for a derived age).
 */
export function ageFromBirthdate(birthdate: string | null | undefined): number | null {
  if (!birthdate || !ISO_DATE.test(birthdate)) return null;
  const dob = new Date(`${birthdate}T00:00:00Z`);
  if (Number.isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  return age;
}

export type BirthdateCheck =
  | { ok: true; birthdate: string; age: number }
  | { ok: false; error: string };

// The user-facing rejection for an under-18 birthdate. Exported so the
// onboarding form and the Better Auth field validator show the same sentence.
export const UNDERAGE_ERROR = "Char is only available to users 18 and older.";

/**
 * Validate a submitted birthdate: well-formed ISO date, a real calendar date,
 * not in the future, within a sane age range, and — Char being an 18+-only
 * platform — at least ADULT_AGE years ago. This is the single validation seam
 * for every birthdate write path (onboarding route + the Better Auth field
 * validator in auth.ts). Returns the normalized value and derived age on
 * success.
 */
export function validateBirthdate(input: unknown): BirthdateCheck {
  if (typeof input !== "string" || !ISO_DATE.test(input)) {
    return { ok: false, error: "Enter your date of birth." };
  }
  const dob = new Date(`${input}T00:00:00Z`);
  if (Number.isNaN(dob.getTime())) {
    return { ok: false, error: "That isn't a valid date." };
  }
  // Reject roundtrip mismatches (e.g. 2024-02-30 → Mar 1) — real calendar date only.
  if (dob.toISOString().slice(0, 10) !== input) {
    return { ok: false, error: "That isn't a valid date." };
  }
  if (dob.getTime() > Date.now()) {
    return { ok: false, error: "Date of birth can't be in the future." };
  }
  const age = ageFromBirthdate(input);
  if (age == null || age > MAX_AGE) {
    return { ok: false, error: "Enter a valid date of birth." };
  }
  if (age < ADULT_AGE) {
    return { ok: false, error: UNDERAGE_ERROR };
  }
  return { ok: true, birthdate: input, age };
}
