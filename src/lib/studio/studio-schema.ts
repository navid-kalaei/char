// Studio wire + storage shapes — the ONE declaration for everything that
// crosses the client/server boundary or lives in studio JSONB columns
// (fragility rules 4 + 11). Pure zod: client-safe, no server imports.
//
// NOTE what is deliberately ABSENT from every client-facing schema here:
// `imagePrompt` and `modelId`. The product never shows raw prompts or model
// names; those columns are read server-side only (turns.ts).

import { z } from "zod";
import { PriceViewSchema } from "@/lib/community/character-pricing";

/** The ceiling on one turn's user text — the turns route's zod `max`, AND the
 *  clamp on a guest's draft (`/start?to=images&prompt=`), so a draft that
 *  survives sign-in is one the session will accept. One source (rule 3). */
export const STUDIO_TURN_TEXT_MAX = 4_000;

/** Closed status set for studio_turn.status — also the DB CHECK source. */
export const STUDIO_TURN_STATUSES = [
  "queued",
  "ready",
  "declined",
  "failed",
] as const;
export type StudioTurnStatus = (typeof STUDIO_TURN_STATUSES)[number];

/** Assistant-chosen framing — the only "aspect ratio control" that exists; it
 *  swaps/averages the model's configured render dimensions server-side. */
export const STUDIO_ORIENTATIONS = ["portrait", "landscape", "square"] as const;
export type StudioOrientation = (typeof STUDIO_ORIENTATIONS)[number];

/** Why a turn's generation produced fewer images than requested (per attempt). */
export const STUDIO_FAILURE_CODES = [
  "generation_failed",
  "screen_refused",
  "assistant_failed",
  "payment_timeout",
  /** The wallet ran dry mid-loop (audit ST-F3): fewer images than requested,
   *  said out loud — the thread offers Top up + Retry instead of going quiet. */
  "insufficient_balance",
] as const;
export type StudioFailureCode = (typeof STUDIO_FAILURE_CODES)[number];

export const studioTurnFailureSchema = z.object({
  code: z.enum(STUDIO_FAILURE_CODES),
  at: z.number(),
});
export type StudioTurnFailure = z.infer<typeof studioTurnFailureSchema>;

// JSONB readback boundaries (fragility rule 4) — shared by every reader of the
// studio_turn columns, never re-derived with a cast.
export const imageIdListSchema = z.array(z.string()).catch([]);
export const failureListSchema = z.array(studioTurnFailureSchema).catch([]);
export const orientationColumnSchema = z.enum(STUDIO_ORIENTATIONS).nullable().catch(null);

/** The persisted assistant half of a turn (studio_turn.assistant JSONB). */
export const studioAssistantBlobSchema = z.object({
  reply: z.string(),
  chips: z.array(z.string()).catch([]),
  /** Present when the assistant declined to write a prompt (moderation-style). */
  decline: z.enum(["content", "unclear"]).nullable().catch(null),
  /** Server-stamped (never LLM-written): render the one-time dashed aside. */
  lowBalanceAside: z.boolean().catch(false),
});
export type StudioAssistantBlob = z.infer<typeof studioAssistantBlobSchema>;

/** One studio image on the wire: the humane ref + its three tiers
 *  (`imageTierUrls`) — `url` (the master) for download and ↪ Reference,
 *  `tileUrl` for the thread grid and chips, `viewUrl` for the canvas. */
export const studioImageWireSchema = z.object({
  id: z.string(),
  url: z.string(),
  tileUrl: z.string(),
  viewUrl: z.string(),
});
export type StudioImageWire = z.infer<typeof studioImageWireSchema>;

/** One turn as the client sees it. */
export const studioTurnWireSchema = z.object({
  /** The turn's humane short ref (§10 A2) — what `/api/studio/turns/[ref]/images`
   *  takes. Was the uuid PK before the cutover. */
  id: z.string(),
  seq: z.number(),
  userText: z.string(),
  status: z.enum(STUDIO_TURN_STATUSES),
  assistant: studioAssistantBlobSchema.nullable(),
  imagesRequested: z.number(),
  images: z.array(studioImageWireSchema),
  failures: z.array(studioTurnFailureSchema),
  /** ↪ Reference (img2img): the user-picked init image, id + url ONLY — both
   *  already client-known. Resolved like `images` (a deleted reference silently
   *  drops to null). Defaulted so pre-slice-3 payloads/fixtures keep parsing. */
  reference: studioImageWireSchema.nullable().default(null),
  /** The SERVER is still producing this turn's images — the queue runner owns
   *  the row (lease), or a durable render task is live (audit ST-F2/F5). The
   *  client polls, shows spinner tiles, and must NOT offer Retry. */
  filling: z.boolean().default(false),
  /** ms — lets the client tell "left mid-flight" from "rendering right now". */
  createdAt: z.number().default(0),
});
export type StudioTurnWire = z.infer<typeof studioTurnWireSchema>;

export const studioSessionWireSchema = z.object({
  /** The session's humane short ref — §10 A2's one id: the URL, the API path and
   *  every client comparison. The uuid PK stays in `lib/studio/sessions.ts`. */
  id: z.string(),
  title: z.string(),
  titleLocked: z.boolean(),
  /** LLM lore-hook opener text, once generated (slice 5) — null = the client
   *  renders its own deterministic fallback. */
  openerText: z.string().nullable().default(null),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type StudioSessionWire = z.infer<typeof studioSessionWireSchema>;

/** Session-list row for the session pill dropdown. */
export const studioSessionListItemSchema = studioSessionWireSchema.extend({
  turnCount: z.number(),
  /** Hash of the session's most recent image, for the row thumbnail. */
  thumbHash: z.string().nullable(),
});
export type StudioSessionListItem = z.infer<typeof studioSessionListItemSchema>;

export const StudioSessionListResponseSchema = z.object({
  sessions: z.array(studioSessionListItemSchema),
  activeSessionRef: z.string().nullable(),
});

export const StudioSessionDetailResponseSchema = z.object({
  session: studioSessionWireSchema,
  turns: z.array(studioTurnWireSchema),
});

/** POST /api/studio/sessions/[ref]/turns response. */
export const StudioTurnResponseSchema = z.object({
  turn: studioTurnWireSchema,
  queued: z.boolean(),
});

/** POST /api/studio/turns/[id]/images response — delivered, or 202 `pending`
 *  when the provider job outlived the request (the sweeper attaches the image
 *  to the turn; the client polls `imageTaskApi(taskId)`). */
export const StudioTurnImageResponseSchema = z.union([
  z.object({ pending: z.literal(true), taskId: z.string() }),
  z.object({
    image: studioImageWireSchema,
    imageCount: z.number(),
  }),
]);

/** POST /api/studio/sessions/[ref]/opener response — null on any failure
 *  (the client keeps its deterministic fallback). */
export const StudioOpenerResponseSchema = z.object({
  opener: z.string().nullable(),
});

// ── Server→client prop shapes (RSC assembler → StudioRoom) ───────────────────

/** One own-character row in the studio picker (MY / RECENT / FAVORITES
 *  sections, search results) and the studio-home cards. ONE declaration: the
 *  server builder (`studio-picker.ts`), `GET /api/characters?shape=studio` and
 *  the client parser. No search haystack — the search runs in SQL. */
export const StudioPickerCharacterSchema = z.object({
  /** Humane short id — the URL ref. */
  ref: z.string(),
  name: z.string(),
  avatarPath: z.string(),
  favorite: z.boolean(),
  /** ms — max of last studio activity and last real-chat activity; 0 = never. */
  lastUsedAt: z.number(),
  /** ms — last studio session activity only; 0 = never opened in the studio.
   *  The home row leads with this (the "Continue" card), chat recency breaks ties. */
  studioUsedAt: z.number(),
  /** Viewer-owned generated images of this character (home meta line). */
  imageCount: z.number(),
});
export type StudioPickerCharacter = z.infer<typeof StudioPickerCharacterSchema>;

/** One page of own characters (`?shape=studio`) — or a server-built section's
 *  first rows — with the server's count over the same predicate. */
export const StudioPickerPageSchema = z.object({
  items: z.array(StudioPickerCharacterSchema),
  total: z.number(),
});
export type StudioPickerPage = z.infer<typeof StudioPickerPageSchema>;

/** The picker's unsearched sections, server-built and bounded
 *  (`loadPickerCharacters`): the first `SECTION_CAP` own characters in the
 *  studio order + the library count, and the same for the favourites. Recent
 *  is `mine`'s used prefix. */
export interface StudioPickerSectionsData {
  mine: StudioPickerPage;
  favorites: StudioPickerPage;
}

export interface StudioCharacterSummary {
  ref: string;
  lineageId: string;
  name: string;
  avatarPath: string;
  /** sha256 of the current avatar bytes — equals a library image's `hash` when
   *  that image already IS the avatar (§10.3 byte copy). Null = no avatar. */
  avatarHash: string | null;
  /** Short description excerpt for the first-run lore hook. */
  descriptionSnippet: string;
}

/**
 * One GENERABLE community character (slice 4) — a live catalog entry whose
 * creator opted in to image generation. Picking one silently clones it into
 * the viewer's library (POST /api/characters/[publicId]/clone) and lands in
 * the clone's studio; nothing here grants cross-user generation. Rows arrive
 * ranked by the server (`studio-community.ts`, Discover's "popular" or
 * "chats" order) — clients never re-sort, filter or search them: a search is
 * a request (`GET /api/studio/community`).
 *
 * The ONE declaration (rule 11): the server builds it, the route serves it,
 * the studio pages receive it as props and the client parses every later page
 * with it. Not a `Pick` of Discover's search row — that row is a whole card
 * (gallery frames, byline, story count) the studio never shows, and lacks
 * the popularity / opt-in / ownership bits it does.
 */
export const StudioCommunityCharacterSchema = z.object({
  /** Catalog public id — the clone route's `[id]`. */
  publicId: z.string(),
  name: z.string(),
  /** `/api/public-avatars/{cardId}` — auth-free, viewer-independent. */
  avatarPath: z.string(),
  /** Display tags. */
  tags: z.array(z.string()),
  /** Distinct lifetime chatters (the Discover popularity signal). */
  popularity: z.number().int().nonnegative(),
  chatStarted: z.number().int().nonnegative(),
  /** The viewer published this one themselves. Computed server-side; the
   *  source user id itself never ships to the client. */
  isMine: z.boolean(),
  /** Publisher's public @handle (character publishing is attributed — the same
   *  identity /c/[id] shows). Null when the account has no handle. */
  creatorHandle: z.string().nullable(),
  /** Non-null = a PAID character this viewer would have to unlock before the
   *  studio can open it (not theirs, not unlocked). */
  price: PriceViewSchema.nullable(),
});
export type StudioCommunityCharacter = z.infer<typeof StudioCommunityCharacterSchema>;

/** The orders a community list can ask for — Discover sort keys, so the SQL
 *  is Discover's own (`searchPublicCharacterIds`). "popular" is the ranking
 *  every surface leads with; "chats" is the home grid's Trending chip. */
export const STUDIO_COMMUNITY_SORTS = ["popular", "chats"] as const;
export type StudioCommunitySort = (typeof STUDIO_COMMUNITY_SORTS)[number];

/** A community chip on the wire: `all`, `mine`, or `tag:<tagKey>`. */
export type StudioCommunityChip = "all" | "mine" | `tag:${string}`;

/**
 * One page of `GET /api/studio/community`. Page 0 also carries the facets the
 * browse modal's chip row needs — the viewer's own opted-in count ("Mine ·
 * n") and the popular tags — which depend on neither the query nor the chip.
 */
export const StudioCommunityPageSchema = z.object({
  items: z.array(StudioCommunityCharacterSchema),
  total: z.number().int().nonnegative(),
  mineCount: z.number().int().nonnegative().optional(),
  tags: z.array(z.string()).optional(),
});
export type StudioCommunityPage = z.infer<typeof StudioCommunityPageSchema>;

/** What the studio pages are rendered with: the first rows by the ranking and
 *  the size of the whole opted-in set (rule 13: the props are `null` when
 *  the read failed). */
export type StudioCommunityList = Pick<StudioCommunityPage, "items" | "total">;
