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
 * Map a user's gender to an accent-theme class (defined in globals.css). Only the
 * accent hue shifts — backgrounds/text stay on the shared dark base — so the app
 * stays cohesive and readable. Male and undisclosed both fall through to "" (the
 * house blue): undisclosed gives no signal, so we infer none. The returned class
 * is applied to the authenticated-app subtree in (app)/layout.tsx; public pages
 * keep the default blue.
 */
export function genderThemeClass(gender: string | null | undefined): string {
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
 * Whether an authenticated user still owes the /onboarding demographics gate —
 * we don't yet have BOTH birthdate and gender. A null user (logged out) never
 * needs onboarding. This is the single predicate behind the gate; it must be
 * enforced at EVERY authenticated entry point, not just one route group:
 * `(app)/layout.tsx` covers the app sections, and `(public)/page.tsx` (Discover
 * at `/`, the post-auth landing) covers the public landing — otherwise a freshly
 * signed-up user lands on `/` and slips past the age/demographics gate.
 */
export function needsOnboarding(
  user: { birthdate?: string | null; gender?: string | null } | null | undefined
): boolean {
  return !!user && (!user.birthdate || !user.gender);
}

// The age at which a user counts as an adult and may access NSFW / "After Dark"
// content. Signup itself is open to all ages (we collect age, we don't block on
// it) — this threshold only gates mature content, enforced server-side. Adjust
// here if the product decision changes.
const ADULT_AGE = 18;
// A sane upper bound to reject typos / garbage dates (e.g. year 1850).
const MAX_AGE = 120;

/**
 * True when the stored birthdate makes the user an adult (>= ADULT_AGE). A
 * missing/unknown/malformed birthdate is treated as NOT adult, so mature content
 * stays gated unless we positively know the user is old enough. This is the
 * single source of truth for the NSFW age gate.
 */
export function isAdultBirthdate(birthdate: string | null | undefined): boolean {
  const age = ageFromBirthdate(birthdate);
  return age != null && age >= ADULT_AGE;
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

/**
 * Validate a submitted birthdate: well-formed ISO date, a real calendar date,
 * not in the future, and within a sane age range. Signup is open to all ages —
 * there is deliberately NO minimum-age rejection here; age only gates mature
 * content downstream (see isAdultBirthdate). Returns the normalized value and
 * derived age on success.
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
  return { ok: true, birthdate: input, age };
}
