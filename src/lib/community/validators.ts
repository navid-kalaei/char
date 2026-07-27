/**
 * Community-layer input schemas. This module is the **client-safe seam**
 * (fragility rule 11): pure zod + string constants, no server imports, so the
 * handle-claim route, the onboarding form, and any later profile editor all
 * validate against ONE declaration instead of hand-retyped copies.
 *
 * Contract: `docs/roadmap/community/architecture.md` §2.
 */

import { z } from "zod";

/** Handle syntax: lowercase letters, digits and underscore, 3–20 chars. */
export const HANDLE_MIN = 3;
export const HANDLE_MAX = 20;
const HANDLE_RE = /^[a-z0-9_]+$/;

// The user-facing rejections. Exported so the form's inline states and the
// route's 400 body say the same sentence (single-source strings, rule 3).
export const HANDLE_LENGTH_ERROR = `Handles are ${HANDLE_MIN}–${HANDLE_MAX} characters.`;
export const HANDLE_CHARS_ERROR = "No spaces or symbols — letters, numbers and _ only.";
export const HANDLE_RESERVED_ERROR = "That handle is reserved. Pick another.";

/**
 * Handles that must never be claimed. Two groups:
 *
 *  1. **Route names** — every current top-level path segment plus the community
 *     routes of §7. Note that `/u/[handle]` namespaces profiles under `/u/`, so a
 *     handle can't actually collide with a route; this is belt-and-braces against
 *     a future flat URL and against confusing links. The 1–2 char namespaces
 *     (`/c/ /u/ /s/ /p/ /t/`) can't be handles anyway (3-char minimum).
 *  2. **Impersonation words** — the identities the platform itself renders
 *     (`admin`, `anonymous` and `deleted` are literal attribution strings in the
 *     tombstone/anonymous variants of the attribution chip, §6).
 *
 * Compared against the NORMALIZED (lowercased) handle, so `Admin` is caught too.
 */
export const RESERVED_HANDLES: readonly string[] = [
  // community routes (§7)
  "gallery",
  "img",
  "favorites",
  "inbox",
  // current top-level routes / route groups
  "api",
  "admin",
  "chat",
  "chats",
  "characters",
  "connection",
  "import",
  "library",
  "lorebooks",
  "login",
  "logout",
  "onboarding",
  "personas",
  "settings",
  "signup",
  "signin",
  "start",
  "terms",
  "privacy",
  "eighteen_plus",
  "two_factor",
  "forgot_password",
  "reset_password",
  // identities the platform renders itself
  "anonymous",
  "deleted",
  "moderator",
  "moderation",
  "support",
  "help",
  "system",
  "root",
  "official",
  "char",
  "charchat",
  "staff",
  "everyone",
  "here",
  "null",
  "undefined",
];

const RESERVED = new Set(RESERVED_HANDLES);

/**
 * Normalize a raw handle input the way the schema does: trim + lowercase. Exported
 * so the client can display the canonical form (and build the profile-URL preview)
 * without re-implementing the rule.
 */
export function normalizeHandle(input: string): string {
  return input.trim().toLowerCase();
}

/**
 * The one handle schema. Accepts mixed case (lowercase-normalized per §2) and
 * outputs the canonical handle, so callers never have to remember to lowercase.
 * Order matters: length is checked before charset so "ab" reads as too-short
 * rather than as a charset complaint.
 */
export const HandleSchema = z
  .string()
  .transform(normalizeHandle)
  .superRefine((value, ctx) => {
    if (value.length < HANDLE_MIN || value.length > HANDLE_MAX) {
      ctx.addIssue({ code: "custom", message: HANDLE_LENGTH_ERROR });
      return;
    }
    if (!HANDLE_RE.test(value)) {
      ctx.addIssue({ code: "custom", message: HANDLE_CHARS_ERROR });
      return;
    }
    if (RESERVED.has(value)) {
      ctx.addIssue({ code: "custom", message: HANDLE_RESERVED_ERROR });
    }
  });

/**
 * Validate a handle and get the canonical value or the first user-facing error.
 * The form and the route both go through this rather than reading zod issues.
 */
export type HandleCheck = { ok: true; handle: string } | { ok: false; error: string };

export function checkHandle(input: unknown): HandleCheck {
  if (typeof input !== "string") return { ok: false, error: HANDLE_LENGTH_ERROR };
  const parsed = HandleSchema.safeParse(input);
  if (parsed.success) return { ok: true, handle: parsed.data };
  return { ok: false, error: parsed.error.issues[0]?.message ?? HANDLE_CHARS_ERROR };
}

/**
 * Alternatives to offer when a handle is taken (wireframe §01 "Taken · with
 * suggestion"). Pure and deterministic — the caller filters these by actual
 * availability, so a stale suggestion is impossible and there is no randomness to
 * make the response untestable. Candidates that would break the schema (too long
 * after suffixing, reserved) are dropped, so every returned string is claimable
 * syntax-wise.
 */
export function handleSuggestions(input: string): string[] {
  // ponytail: fixed candidate list, so a fully-taken family (yuki, yuki_, realyuki…)
  // can return fewer than 3 — or none. Generate-and-probe in a loop if that shows up
  // in practice; the caller already filters by real availability.
  const base = normalizeHandle(input).replace(/[^a-z0-9_]/g, "");
  if (!base) return [];
  const clip = (s: string) => s.slice(0, HANDLE_MAX);
  const candidates = [
    `${base}_`,
    `real${base}`,
    `${base}1`,
    `${base}_1`,
    `the${base}`,
    `${base}_hq`,
  ].map(clip);
  return [...new Set(candidates)].filter(
    (c) => c !== base && HandleSchema.safeParse(c).success
  );
}

// ── API response shapes (ONE declaration, rule 11 — the route builds them and
//    the form parses them; neither hand-retypes the other's payload) ──────────

/** GET /api/community/handle?handle=… */
export const HandleAvailabilitySchema = z.object({
  available: z.boolean(),
  error: z.string().optional(),
  suggestions: z.array(z.string()).optional(),
});
export type HandleAvailability = z.infer<typeof HandleAvailabilitySchema>;

/** POST /api/community/handle */
export const HandleClaimedSchema = z.object({ handle: z.string() });

/** POST /api/community/personas/[id]/publish */
export const PersonaPublishedSchema = z.object({
  publicId: z.string().min(1),
  seq: z.number().int().min(1),
  /** Canonical public path, built by personaUrl() — clients navigate, never rebuild. */
  url: z.string().min(1),
});
export type PersonaPublished = z.infer<typeof PersonaPublishedSchema>;

/** POST /api/community/profile/avatar */
export const ProfileAvatarSetSchema = z.object({
  /** The picked image's public serving path, or null after a clear. */
  avatarUrl: z.string().nullable(),
});
export type ProfileAvatarSet = z.infer<typeof ProfileAvatarSetSchema>;

// ── profile bio (columns land dormant in slice 1a; UI ships in slice 3) ──────

/** ~160 chars, one line — the profile headline, not a blog. */
export const BIO_MAX = 160;
export const BIO_LINK_MAX = 200;

export const BioSchema = z.string().trim().max(BIO_MAX, `Keep your bio under ${BIO_MAX} characters.`);

/** One outbound URL. http(s) only — no javascript:/data: smuggling into a link. */
export const BioLinkSchema = z
  .string()
  .trim()
  .max(BIO_LINK_MAX)
  .refine(
    (v) => v === "" || /^https?:\/\/\S+$/i.test(v),
    "Enter a full URL starting with http:// or https://"
  );

// ── display name (the existing, mutable `user.name` — no new column, §2) ─────

export const DISPLAY_NAME_MAX = 40;

/** Spaces and emoji are fine here; it's a label, never an identifier. */
export const DisplayNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a display name, or leave it blank to keep your current one.")
  .max(DISPLAY_NAME_MAX, `Keep your display name under ${DISPLAY_NAME_MAX} characters.`);
