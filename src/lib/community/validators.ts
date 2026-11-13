/**
 * Community-layer input schemas. This module is the **client-safe seam**
 * (fragility rule 11): pure zod + string constants, no server imports, so the
 * handle-claim route, the onboarding form, and any later profile editor all
 * validate against ONE declaration instead of hand-retyped copies.
 *
 * Contract: `docs/architecture/community.md` §2.
 */

import { z } from "zod";
import { PricePointSchema } from "@/lib/community/character-pricing";
import {
  CHARACTER_ORIGIN,
  COMMENT_SORTS,
  COMMENT_TARGET_KINDS,
  COMMUNITY_TARGET_KINDS,
  FAVORITE_TARGET_KINDS,
  GALLERY_SORTS,
  PERSONA_REMOVAL_DEPTHS,
  DEFAULT_PROFILE_IMAGE_SORT,
  PROFILE_IMAGE_SORTS,
  PUBLISHED_CHAT_SORTS,
  STORY_INDEX_SORTS,
  DEFAULT_STORY_INDEX_SORT,
  REACTION_EMOJI,
  REACTION_TARGET_KINDS,
  reactionsFor,
  REPORT_REASONS,
  USER_REPORT_REASONS,
  LEGAL_HOLD_REASONS,
  TAG_SEGMENTS,
  tagKey,
  type CommentSort,
  type FavoriteTargetKind,
  type GallerySort,
  type ImageOrigin,
  type ProfileImageSort,
  type PublishedChatSort,
  type StoryIndexSort,
  type TagSegment,
} from "@/lib/community/types";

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

/** POST /api/community/profile — bio + link travel together (see updateBio). */
export const BioUpdateSchema = z.object({ bio: BioSchema, bioLink: BioLinkSchema });
export type BioUpdate = z.infer<typeof BioUpdateSchema>;

// ── reactions & reports (slice 3b — the shared social tables, §4) ────────────

/** A reaction target — the GET re-read's path, and the half of the toggle body
 *  that says WHAT is reacted to. Kept unrefined so both can build on it (zod 4
 *  cannot `.omit` a refined schema). */
export const ReactionTargetSchema = z.object({
  targetKind: z.enum(REACTION_TARGET_KINDS),
  targetId: z.string().min(1).max(128),
});

/** POST /api/community/reactions. Every field is a closed union derived from
 *  `types.ts`, so a client can't invent a kind, an emoji, or a target shape —
 *  and the emoji must be one this KIND offers (`reactionsFor`: the negatives
 *  are story-message only). The DB CHECK enforces the same rule underneath. */
export const ReactionToggleSchema = ReactionTargetSchema.extend({
  emoji: z.enum(REACTION_EMOJI),
}).superRefine((body, ctx) => {
  if (!reactionsFor(body.targetKind).includes(body.emoji)) {
    ctx.addIssue({
      code: "custom",
      path: ["emoji"],
      message: "That reaction isn't available here.",
    });
  }
});

/** The reaction-bar response — counts only, plus the VIEWER's own picks (§4
 *  decision 17: never who reacted). One declaration, parsed by the client. */
export const ReactionStateSchema = z.object({
  // `partialRecord`, NOT `record`: zod 4 makes an enum-keyed record EXHAUSTIVE,
  // so a plain z.record here rejects every real payload — the resting state has
  // counts only for the emoji someone actually picked. (Caught in the browser,
  // not by tsc: the schema types fine and only fails at runtime parse.)
  counts: z.partialRecord(z.enum(REACTION_EMOJI), z.number().int().nonnegative()),
  mine: z.array(z.enum(REACTION_EMOJI)),
});

/** Free text is only ever offered behind "Other" (wireframe §04) — a report is
 *  a signal, not a message thread, so the cap is small on purpose. */
export const REPORT_NOTE_MAX = 500;

/** POST /api/community/reports. Reports accept ALL seven community target
 *  kinds and only the USER reasons — the reserved `upload` kind and the
 *  `csam_hash_match` reason are written by the platform, never accepted here. */
export const ReportSchema = z.object({
  targetKind: z.enum(COMMUNITY_TARGET_KINDS),
  targetId: z.string().min(1).max(128),
  reason: z.enum(USER_REPORT_REASONS),
  note: z.string().trim().max(REPORT_NOTE_MAX).optional(),
});

// ── chat publishing (slice 4a — §3.2) ────────────────────────────────────────

export const CHAT_TITLE_MAX = 120;
export const CHAT_DESCRIPTION_MAX = 500;

export const ChatTitleSchema = z
  .string()
  .trim()
  .min(1, "Give your story a title.")
  .max(CHAT_TITLE_MAX, `Keep the title under ${CHAT_TITLE_MAX} characters.`);

export const ChatDescriptionSchema = z
  .string()
  .trim()
  .max(CHAT_DESCRIPTION_MAX, `Keep the description under ${CHAT_DESCRIPTION_MAX} characters.`);

/** POST /api/community/chats — publish one chat. `chatId` is the PRIVATE chat
 *  id; the server re-derives everything else (gates, transcript, persona pin)
 *  from the session + stored rows, never from the body. */
export const ChatPublishSchema = z.object({
  chatId: z.string().min(1).max(128),
  title: ChatTitleSchema,
  description: ChatDescriptionSchema.optional().default(""),
  anonymous: z.boolean().optional().default(false),
  /** Also publish the chat's character in this request when it isn't public
   *  yet (the modal's one-button flow). The studio opt-in rides along because
   *  it is the character publish's own consent checkbox. */
  publishCharacter: z.object({ allowImageGeneration: z.boolean() }).optional(),
});

/** PATCH /api/community/chats/[id] — the two mutable fields (decision 20). */
export const ChatMetaUpdateSchema = z.object({
  title: ChatTitleSchema,
  description: ChatDescriptionSchema.optional().default(""),
});

/** POST /api/community/chats response. */
export const ChatPublishedSchema = z.object({
  publicId: z.string().min(1),
  /** Canonical public path, built by publishedChatUrl() — clients navigate, never rebuild. */
  url: z.string().min(1),
});
export type ChatPublished = z.infer<typeof ChatPublishedSchema>;

// ── forking (slice 4b — §3.2 "Fork") ─────────────────────────────────────────

/**
 * POST /api/community/chats/[id]/fork. `seq` is the frozen 1-based branch point;
 * OMIT it for "fork from the end" (the two entry points are one server path —
 * the only difference is whether a branch point was named). The upper bound is
 * the source's own `message_count`, checked server-side; this cap just keeps a
 * nonsense number out of the query.
 */
export const ChatForkSchema = z.object({
  seq: z.number().int().min(1).max(1_000_000).optional(),
});

/** The fork response: where the forker's new PRIVATE chat lives. */
export const ChatForkedSchema = z.object({
  chatId: z.string().min(1),
  /** Canonical private chat path — clients navigate, never rebuild. */
  url: z.string().min(1),
  /** How many messages were carried over (what the confirm promised). */
  carriedMessages: z.number().int().min(1),
});
export type ChatForked = z.infer<typeof ChatForkedSchema>;

// ── character publishing (slice 5a — §3.1) ───────────────────────────────────

/**
 * POST /api/community/characters/[id]/publish. Everything CONTENT-shaped — the
 * card, its tags, the avatar — is re-derived server-side from the lineage named
 * in the path; the client can't be believed about any of it. The one field the
 * creator legitimately authors is the studio opt-in (slice 4): STICKY — absent
 * means "keep the current value", so an update publish never silently flips it.
 */
export const CharacterPublishSchema = z.object({
  /** The private character to publish, by its humane SHORT ref. It rides the
   *  BODY because publishing is a POST to the published collection — the row it
   *  addresses does not exist yet, so there is no path to put it in (§14.3). */
  characterRef: z.string().min(1),
  allowImageGeneration: z.boolean().optional(),
  /** The LIST price (a ladder rung, µUSD) or `null` for free. STICKY like the
   *  opt-in: absent keeps the current price. Honoured only for a caller who
   *  may price (`mayPriceCharacters`) — anyone else sending it is a 403. */
  priceMicro: PricePointSchema.nullable().optional(),
});

/** The publish response: where the character's public page lives. */
export const CharacterPublishedSchema = z.object({
  publicId: z.string().min(1),
  /** The version this publish became — 1 on a first publish (§3.1). */
  seq: z.number().int().min(1),
  /** Canonical `/c/[id]/[slug]` path; clients navigate, never rebuild it. */
  url: z.string().min(1),
});
export type CharacterPublished = z.infer<typeof CharacterPublishedSchema>;

// ── remix (slice 5b — §3.1, Epic H) ──────────────────────────────────────────

/**
 * POST /api/community/remix — `publicId` is the ORIGINAL's catalog id (this is
 * an action on public content, unlike publish, which names one of the caller's
 * own lineages). No version parameter: a remix always pins the version the
 * remixer is looking at, resolved server-side (H1).
 */
// `RemixSchema` is gone: the remixed character is identity and rides the path
// now (§10 A1, `/api/community/characters/[id]/remix`), so there is no body to
// validate. Same for `UsePersonaSchema` below.

/** The remix response: where the remixer's new PRIVATE copy lives. */
export const RemixedSchema = z.object({
  lineageId: z.string().min(1),
  name: z.string().min(1),
  /** Canonical editor path; clients navigate, never rebuild it. */
  lineageRef: z.string().min(1),
  editUrl: z.string().min(1),
  /** The source version this copy pins, forever. */
  sourceSeq: z.number().int().min(1),
  /** TRUE when the caller already held an UNTOUCHED copy of this source and
   *  got that one back instead of a second identical lineage. */
  reused: z.boolean().optional(),
});
export type Remixed = z.infer<typeof RemixedSchema>;

/** The `own_character` 409 body (remixing your own publication): the private
 *  copy to edit instead, when it still exists. */
export const OwnCharacterRefusalSchema = z.object({ editUrl: z.string().min(1).nullable() });

/**
 * The H2 distinctness refusal's payload — the ONE declaration of the shape,
 * shared by the server (which builds it) and the publish modal (which renders
 * it), per rule 11. It rides on the 422 body because the refusal is meant to be
 * RESOLVED in place, not read and abandoned.
 */
export const DistinctnessHitSchema = z.object({
  original: z.object({
    name: z.string(),
    /** The original's public page — the side-by-side card links to it. */
    url: z.string(),
    /** Public-avatar path for the pinned source version's portrait. */
    avatarPath: z.string(),
  }),
  // No rename suggestion any more (2026-09-15): the name is not a distinctness
  // axis — the gate is the card's content + portrait, so the resolutions are
  // "edit it" and "new portrait", never a label.
});
export type DistinctnessHit = z.infer<typeof DistinctnessHitSchema>;

/** 422 body of `character_publish_failed` — the inner character-publish
 *  refusal, so the modal can route a resolvable gate to its existing step. */
export const ChatPublishCharacterFailureSchema = z.object({
  inner: z.string(),
  distinctness: DistinctnessHitSchema.optional(),
});


/** What a `remix_not_distinct` 422 body carries, safeParsed by the modal. */
export const DistinctnessRefusalSchema = z.object({ distinctness: DistinctnessHitSchema });

/**
 * A character's display name, as the inline rename accepts it. Deliberately
 * TIGHTER than the card schema's guard-rail cap (which is a pathological-input
 * ceiling for prompt prose, not a product limit): this one is a name a card and
 * a grid tile have to render.
 */
export const CHARACTER_NAME_MAX = 100;
export const CharacterNameSchema = z
  .string()
  .trim()
  .min(1, "Give the character a name.")
  .max(CHARACTER_NAME_MAX, `Keep the name under ${CHARACTER_NAME_MAX} characters.`);

/** POST /api/characters/[id]/rename. */
export const CharacterRenameSchema = z.object({ name: CharacterNameSchema });

/** The rename response: the saved name + the snapshot it now sits on. */
export const CharacterRenamedSchema = z.object({
  name: z.string().min(1),
  cardId: z.string().min(1),
});

// ── comments (slice 4b — §4) ─────────────────────────────────────────────────

/** Long enough for a real thought, short enough that a thread stays readable. */
export const COMMENT_BODY_MAX = 2000;

export const CommentBodySchema = z
  .string()
  .trim()
  .min(1, "Write something first.")
  .max(COMMENT_BODY_MAX, `Keep comments under ${COMMENT_BODY_MAX} characters.`);

/** POST /api/community/comments. `parentId` present = a reply; one level max,
 *  enforced server-side (the parent must itself be a root). */
export const CommentCreateSchema = z.object({
  targetKind: z.enum(COMMENT_TARGET_KINDS),
  targetId: z.string().min(1).max(128),
  body: CommentBodySchema,
  parentId: z.string().min(1).max(128).optional(),
});

/** POST /api/community/comments response. */
export const CommentCreatedSchema = z.object({ id: z.string().min(1) });

/** `?comments=` on a public page — the Top | New switch. Anything else falls back
 *  to the default rather than 400ing a crawler out of a perfectly good page. */
export function parseCommentSort(raw: string | undefined): CommentSort {
  return (COMMENT_SORTS as readonly string[]).includes(raw ?? "") ? (raw as CommentSort) : "top";
}

/** `?stories=` on the character page (`?chats=` on the persona page) — the Top |
 *  Most viewed | New shelf chip. Same forgiving posture as the comment sort:
 *  garbage is the default, not a 400. */
export function parsePublishedChatSort(raw: string | undefined): PublishedChatSort {
  return (PUBLISHED_CHAT_SORTS as readonly string[]).includes(raw ?? "")
    ? (raw as PublishedChatSort)
    : "top";
}

/** `?sort=` on the `/s` stories index. Same forgiving posture: garbage is the
 *  default, not a 400. */
export function parseStoryIndexSort(raw: string | undefined): StoryIndexSort {
  return STORY_INDEX_SORTS.find((s) => s === raw) ?? DEFAULT_STORY_INDEX_SORT;
}

// ── "Use this persona" + the upstream update offer (§3.4 / §10.4) ────────────

/** POST /api/community/personas/use */
/** The copy response: where the user's copy lives, and whether this tap made it. */
export const PersonaCopiedSchema = z.object({
  /** The new (or already-held) copy, by its short ref — §10 A2. */
  personaRef: z.string().min(1),
  seq: z.number().int().min(1),
  /** True when the user already had a copy — the CTA opens it, never duplicates. */
  alreadyHad: z.boolean(),
});
export type PersonaCopied = z.infer<typeof PersonaCopiedSchema>;

// ── display name (the existing, mutable `user.name` — no new column, §2) ─────

export const DISPLAY_NAME_MAX = 40;

/** Spaces and emoji are fine here; it's a label, never an identifier. */
export const DisplayNameSchema = z
  .string()
  .trim()
  .min(1, "Enter a display name, or leave it blank to keep your current one.")
  .max(DISPLAY_NAME_MAX, `Keep your display name under ${DISPLAY_NAME_MAX} characters.`);

// ── Image publishing (slice 5c, §3.3) ───────────────────────────────────────

/** POST /api/community/images — publish one of the caller's generated images to
 *  its character's page. The character is resolved SERVER-side from the image's
 *  subject (never named by the client), so this is the whole body. */
/** The private image to publish, by its humane SHORT ref (§10 A2). */
export const ImagePublishSchema = z.object({ imageRef: z.string().min(1).max(128) });

/** POST /api/community/images response. */
export const ImagePublishedSchema = z.object({
  publicId: z.string().min(1),
  url: z.string().min(1),
});

/** PATCH /api/community/images/[id] — the character creator's A4 hide toggle
 *  (decision 19). `hidden` is the desired end state, not a flip, so a repeated
 *  tap from two tabs converges instead of ping-ponging. */
export const ImageHideSchema = z.object({ hidden: z.boolean() });

// ── favorites (slice 6a — §4, Epic G) ────────────────────────────────────────

/** POST /api/community/favorites — a TOGGLE, like the reaction endpoint. */
export const FavoriteToggleSchema = z.object({
  targetKind: z.enum(FAVORITE_TARGET_KINDS),
  targetId: z.string().min(1).max(128),
});

/**
 * The response. Deliberately a lone boolean: a favorite is private, so unlike
 * `ReactionStateSchema` there is no count to send back — and there being nothing
 * to send is the API-shape half of the privacy promise (a client can't render a
 * total it was never given).
 */
export const FavoriteStateSchema = z.object({ favorited: z.boolean() });

/**
 * `/favorites?tab=` — a closed union, so a junk tab falls back rather than 404s.
 *
 * §11.8: a `tab` value is the PLURAL collection noun (`characters`, not
 * `character`), while the code union stays singular. The plural is DERIVED from
 * the kind rather than listed a second time (fragility rule 5) — see
 * {@link favoriteTabValue} for the emitting half.
 */
export function parseFavoriteTab(raw: string | undefined): FavoriteTargetKind {
  return FAVORITE_TARGET_KINDS.find((kind) => favoriteTabValue(kind) === raw) ?? "character";
}

/** The `?tab=` value for a favoritable kind — the twin of {@link parseFavoriteTab}. */
export function favoriteTabValue(kind: FavoriteTargetKind): string {
  return `${kind}s`;
}

// ── Browse surfaces (slice 6c) ──────────────────────────────────────────────

/** `/i?sort=` — same forgiving posture as every other chip: junk is the
 *  default (Trending, the landing sort), never a 404 on a public browse page. */
export function parseGallerySort(raw: string | undefined): GallerySort {
  return (GALLERY_SORTS as readonly string[]).includes(raw ?? "") ? (raw as GallerySort) : "trending";
}

/**
 * `/i/<id>?from=` — the shelf the reader is browsing this image inside
 * ({@link ImageOrigin}; the inverse is `imageOriginParam` in urls.ts).
 *
 * Junk falls back to the character's own gallery (§11.11), never a 404: a
 * mangled `from` is a mangled BACK BUTTON, and the image is still perfectly
 * viewable. That fallback is also why nothing here needs to be trusted — the
 * param picks which public read runs, never what it returns, and every branch
 * ends in a read already scoped for a signed-out visitor.
 */
export function parseImageOrigin(raw: string | undefined): ImageOrigin {
  // A `from` is at most `u:<20-char handle>:<4>`; anything longer is not ours.
  if (!raw || raw.length > 64) return CHARACTER_ORIGIN;
  const [kind, key, sort] = raw.split(":");
  switch (kind) {
    case "g":
      return { kind: "gallery", sort: parseGallerySort(key) };
    case "t": {
      // Normalized HERE as everywhere else (tagUrl's rule): "Sci-Fi" and "scifi"
      // are one tag, so they must be one shelf.
      const tag = key ? tagKey(key) : "";
      return tag ? { kind: "tag", tag } : CHARACTER_ORIGIN;
    }
    case "u": {
      const check = checkHandle(key); // takes unknown — an absent key is simply not ok
      if (!check.ok) return CHARACTER_ORIGIN;
      return { kind: "user", handle: check.handle, sort: parseProfileImageSort(sort) };
    }
    case "m":
      return { kind: "mine" };
    default:
      return CHARACTER_ORIGIN;
  }
}

/** The profile's `?sort=` — Top | New, shared by the page's own URL and by the
 *  `origin` a tapped image carries, so both sides read one vocabulary. Junk
 *  falls back to the default rather than 404ing a public page (§11.11). */
export function parseProfileImageSort(raw: string | undefined): ProfileImageSort {
  return PROFILE_IMAGE_SORTS.find((s) => s === raw) ?? DEFAULT_PROFILE_IMAGE_SORT;
}

/** `/t/[tag]?tab=` — the All | Characters | Images segment (§11.8: tab values
 *  are plural collection nouns, which these already were). */
export function parseTagSegment(raw: string | undefined): TagSegment {
  return (TAG_SEGMENTS as readonly string[]).includes(raw ?? "") ? (raw as TagSegment) : "all";
}

// ── Removal cascades (slice 7a — §5, Epic J) ────────────────────────────────

/** One tombstoned/flagged item in a cascade's audit trail. */
const CascadeItemSchema = z.object({
  kind: z.enum(COMMUNITY_TARGET_KINDS),
  id: z.string(),
});

/**
 * The `moderation_action.cascade` jsonb payload (§4/§5): the FULL blast radius
 * of one admin action. Stored by `removal.ts`, safeParsed by the 7b queue on
 * read (rule 4 — stored JSONB is an external boundary). The `.default([])`s are
 * the forward-compat posture: a later field never invalidates old rows.
 */
export const CascadeAuditSchema = z.object({
  /** Everything tombstoned by the action, root first. */
  removed: z.array(CascadeItemSchema),
  /** Content whose CONTENT survives but whose identity display is flattened
   *  (today: a moderation-removed persona's chip → neutral "User"). */
  scrubbed: z.array(CascadeItemSchema).default([]),
  /** Derived content auto-flagged into `content_report` ("parent removed"). */
  flagged: z.array(CascadeItemSchema).default([]),
  /** The `/img/[hash]` URLs the CDN purge was issued for (§5). */
  purgedUrls: z.array(z.string()).default([]),
  /** `content_report` ids this action closed (J2's "which reports it
   *  resolved") — every open report on a removed/dismissed target. */
  resolvedReports: z.array(z.string()).default([]),
  /** L1: a `hold` / `release_hold` row names the hold it placed or released. */
  hold: z
    .object({ id: z.string(), until: z.number(), imageHash: z.string().nullable().optional() })
    .optional(),
});

export type CascadeAudit = z.infer<typeof CascadeAuditSchema>;

/** The hold reference field's cap — a report number, not a note. */
export const LEGAL_HOLD_REFERENCE_MAX = 200;

// ── The moderation queue's one mutation door (slice 7b — §4/§5, Epic J2) ─────

/**
 * `POST /api/admin/moderation/actions` — the queue's ONE body, a discriminated union
 * over the three §4 actions. It is spelled here (the client-safe seam) because
 * the confirm dialogs are a client island and the route is a server module:
 * two hand-maintained copies of one payload always drift (rule 11).
 *
 * The route dispatches straight into 7a's engine doors — this schema gates
 * *what*, `withAdmin` gates *who*; neither re-implements removal semantics.
 */
export const ModerationCommandSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("dismiss"),
    targetKind: z.enum(COMMUNITY_TARGET_KINDS),
    targetId: z.string().min(1).max(128),
    reason: z.enum(REPORT_REASONS),
  }),
  z.object({
    action: z.literal("remove"),
    targetKind: z.enum(COMMUNITY_TARGET_KINDS),
    targetId: z.string().min(1).max(128),
    reason: z.enum(REPORT_REASONS),
    /** Persona only — §5's two J3 depths. Rejected for every other kind by the
     *  route, because "how deep" is meaningless where the matrix has one row. */
    depth: z.enum(PERSONA_REMOVAL_DEPTHS).optional(),
  }),
  z.object({
    action: z.literal("ban"),
    /** A ban's target is a USER, not content (§4's `account` target kind), by
     *  its ADMIN-surface ref (`user.short_id`, §10 A2). */
    userRef: z.string().min(1).max(128),
    reason: z.enum(REPORT_REASONS),
  }),
  z.object({
    action: z.literal("hold"),
    /** The account to hold, by its admin-surface ref (§10 A2). */
    userRef: z.string().min(1).max(128),
    reason: z.enum(LEGAL_HOLD_REASONS),
    /** Epoch ms. The route refuses a date that is not in the future. */
    until: z.number().int().positive(),
    /** CyberTipline / Cybertip.ca / request number — never content. */
    reference: z.string().trim().max(LEGAL_HOLD_REFERENCE_MAX).optional(),
  }),
  z.object({
    action: z.literal("release_hold"),
    holdId: z.string().min(1).max(128),
  }),
]);


export type ModerationCommand = z.infer<typeof ModerationCommandSchema>;

/**
 * What the queue's confirm dialog renders after firing. `auto_resolved` is
 * J2's already-deleted-by-the-author state: the remove found a tombstone, so
 * the reports were closed with a dismiss instead (7a's `moderationDismiss`,
 * which deliberately has no liveness check).
 */
export const MODERATION_OUTCOMES = ["removed", "dismissed", "banned", "auto_resolved", "held", "released"] as const;

export const ModerationResultSchema = z.object({
  ok: z.literal(true),
  outcome: z.enum(MODERATION_OUTCOMES),
  /** The blast radius the action actually had (§5). Absent for a plain dismiss,
   *  which touches no content. */
  cascade: CascadeAuditSchema.nullable().default(null),
  /** How many `content_report` rows the action closed. */
  resolvedReports: z.number().int().nonnegative(),
});

export type ModerationResult = z.infer<typeof ModerationResultSchema>;
