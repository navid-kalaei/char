// Zod schemas for the API *response* bodies that client components consume, so
// `api-client` can validate at the boundary and callers stop casting (`as Type`).
//
// Scope: only the responses the Wave 3 proof-migration callers need. This is not
// a mirror of every endpoint — add a schema when a caller adopts `api-client`.
//
// Tolerance: `z.object` strips unknown keys and only fails on a missing required
// field or a wrong type, so marking uncertain fields `.optional()` keeps these
// permissive — the goal is "stop trusting the server blindly," not to tighten the
// contract (that would be a separate, behavior-changing change). These schemas are
// self-contained (no server-only imports) so they're safe in the client bundle.

import { z } from "zod";
import { PAYMENT_PROVIDER_IDS } from "@/lib/billing/payment-providers";
// A pure leaf (imports nothing) — safe in the client bundle, and the shared
// source for the entity vocabulary the memory store validates server-side.
import { ENTITY_TYPES } from "@/lib/memory/entity-types";

// ── connection / model picker ───────────────────────────────────────────────

/** A stored API-key handle as projected to the client (`value` is masked). */
export const SecretStateSchema = z.object({
  id: z.string(),
  value: z.string(), // masked — never the raw key
  label: z.string(),
  active: z.boolean(),
});
export type SecretState = z.infer<typeof SecretStateSchema>;

/**
 * GET /api/connection/key — provider → list of stored key handles (or null).
 *
 * Deliberately EXACT rather than tolerant (the one exception to the note above):
 * the handles were `z.array(z.unknown())` and every caller cast the result back
 * with `as KeyState`, so nothing checked the claim. The connection form selects
 * the live key with `arr.find((s) => s.active)` — a handle missing `active`
 * doesn't degrade, it silently reads as "no key saved". Validating the real
 * shape turns that into a visible failure, and deletes the cast.
 */
export const ConnectionKeysSchema = z.object({
  keys: z.record(z.string(), z.array(SecretStateSchema).nullable()).optional(),
});

/** The keyState map: provider secretKey → its stored handles (or null = none). */
export type KeyState = Record<string, SecretState[] | null>;

/** A model id (+ optional display name) offered in the BYOK model picker. */
export const ModelInfoSchema = z.object({ id: z.string(), name: z.string().optional() });
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** GET /api/connection/models?source=… — the listable models for one source. */
export const ModelsResponseSchema = z.object({
  models: z.array(ModelInfoSchema).optional(),
});

/** POST /api/connection/active — the resolved connection after an atomic switch. */
export const AppliedConnectionSchema = z.object({
  source: z.string(),
  sourceLabel: z.string(),
  model: z.string(),
  activeProfileId: z.string(),
});

/** POST /api/connection/test — probe result (200 even on a logical `ok:false`). */
export const ConnectionTestResponseSchema = z.object({
  ok: z.boolean().optional(),
  models: z.array(ModelInfoSchema).optional(),
  listed: z.boolean().optional(),
  error: z.string().optional(),
  detail: z.string().optional(),
});

/** POST /api/connection/oauth/openrouter — code-exchange result. */
export const OAuthExchangeSchema = z.object({
  ok: z.boolean().optional(),
  error: z.string().optional(),
});

/** A branded Char catalog model as served by GET /api/models (no backends/keys). */
export const PublicCharModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  inputPerMillion: z.number(),
  outputPerMillion: z.number(),
  contextWindow: z.number().optional(),
});
export type PublicCharModel = z.infer<typeof PublicCharModelSchema>;

/** GET /api/models — the keys-stripped branded catalog projection. */
export const CharModelsResponseSchema = z.object({
  models: z.array(PublicCharModelSchema).optional(),
  // The route returns 200 with `error: "catalog_unavailable"` when the catalog
  // fails to LOAD (vs. a genuinely empty catalog, which omits `error`). Surfaced
  // so the client can tell an outage from "no models configured" (audit #26) —
  // without a 200 empty body masquerading as a valid empty catalog.
  error: z.string().optional(),
});

/** One choice in a task's model picker (GET /api/tasks/[task]/binding). Token-priced
 *  entries carry per-1M rates; the flat-priced nominee task carries a per-card
 *  µUSD price instead. Names are the real upstream model names (legal rule). */
export const TaskModelChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  contextWindow: z.number().optional(),
  inputPerMillion: z.number().optional(),
  outputPerMillion: z.number().optional(),
  flatPerCardMicro: z.number().optional(),
});
export type TaskModelChoice = z.infer<typeof TaskModelChoiceSchema>;

/** GET/PUT /api/tasks/[task]/binding — a task's picker state: whether BYOK refs are
 *  accepted, the user's current binding (null = admin default), the offer list. */
export const TaskBindingResponseSchema = z.object({
  task: z.string(),
  byokAllowed: z.boolean(),
  binding: z.object({ source: z.string(), model: z.string() }).nullable(),
  /** The admin pin — what a null binding runs. Lets a picker mark the default
   *  honestly instead of guessing. */
  defaultModelId: z.string().optional(),
  choices: z.array(TaskModelChoiceSchema),
});
export type TaskBindingResponse = z.infer<typeof TaskBindingResponseSchema>;

/** GET /api/billing/balance — the viewer's spendable balance. Both units come off
 *  the same route; µUSD is the authoritative one (the image studio compares it to
 *  a µUSD catalog price, so rounding through dollars would be a real off-by-one
 *  at the "can I afford this?" gate).
 *
 *  This schema carries the route's FULL payload, even though most consumers read
 *  one field, because every consumer shares the ONE SWR cache key
 *  "/api/billing/balance" — zod .parse STRIPS unknown keys, so a narrower schema
 *  here let whichever component fetched first poison the cache for the billing
 *  form (its topupEnabled/managedEnabled vanished and the page rendered
 *  "Top-ups aren't configured" with Stripe live). Same key ⇒ same schema; the
 *  drift guard in balance-schema.test.ts pins both halves. */
export const BalanceResponseSchema = z.object({
  currency: z.string().optional(),
  balanceMicro: z.number().optional(),
  availableUsd: z.number().optional(),
  availableMicro: z.number().optional(),
  heldMicro: z.number().optional(),
  balanceUsd: z.number().optional(),
  managedEnabled: z.boolean().optional(),
  topupEnabled: z.boolean().optional(),
  configuredProviders: z.array(z.enum(PAYMENT_PROVIDER_IDS)).optional(),
});

/** 429 bodies that carry a machine-readable retry window (image generate,
 *  promo redeem). One schema for every reader — the wire contract has exactly
 *  one declaration (fragility rule 11). */
export const RateLimitedBodySchema = z.object({ retryAfterSec: z.number().positive() });

/** GET /api/billing/payment-methods — the top-up sheet's one-tap tiles.
 *  brand/last4/exp ONLY; the server never serializes the full payment-method
 *  object. ONE declaration for the wire shape (rule 11): the server's
 *  listSavedCards returns this type too. */
export const SavedCardSchema = z.object({
  id: z.string(),
  brand: z.string(),
  last4: z.string(),
  expMonth: z.number(),
  expYear: z.number(),
});
export type SavedCard = z.infer<typeof SavedCardSchema>;
export const SavedCardsResponseSchema = z.object({ cards: z.array(SavedCardSchema) });

// ── public-character clone ──────────────────────────────────────────────────

/**
 * `POST /api/community/characters/[id]/clone` — the clone's humane ref, the one
 * id on the wire (§10 A2). ONE declaration (rule 11): the route `satisfies` it
 * and both callers (Discover's Copy-to-edit, the studio browse) parse with it.
 * The a7640b825 refactor changed the shape and only found ONE of the two
 * hand-typed client copies — the studio's stale zod schema then failed every
 * clone at runtime, which is exactly the drift this shared schema ends.
 */
export const CharacterCloneResponseSchema = z.object({ ref: z.string() });
export type CharacterCloneResponse = z.infer<typeof CharacterCloneResponseSchema>;

// ── generated images (community slice 2) ────────────────────────────────────

/**
 * The browser-safe image-model projection — the display-name seam
 * (image-generator.md §2): a user picks by name + hint + price and never learns
 * the provider, the checkpoint, or the render params.
 *
 * `promptFormat` is here because the prompt-derivation task takes it as a
 * variable, so the client has to send it; it describes how a prompt is WRITTEN
 * ("booru" tags vs. prose), which reveals nothing that routes.
 *
 * `lib/images/image-catalog.ts` derives its `PublicImageModel` from this schema,
 * so the wire shape has exactly one declaration (fragility rule 11).
 */
export const PublicImageModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  hintTag: z.string(),
  /** Studio quality tier ("standard" = fast drafts, "ultra" = best detail). */
  tier: z.enum(["standard", "ultra"]),
  priceMicroPerImage: z.number(),
  explicitCapable: z.boolean(),
  promptFormat: z.enum(["booru", "prose"]),
});
export type PublicImageModel = z.infer<typeof PublicImageModelSchema>;

/** GET /api/images/models — the roster probe (mirrors GET /api/tasks/entitlement's
 *  entitlement probe). Enabled models only; an empty array is a real answer
 *  ("no image models configured"), a failed request is NOT (rule 13). */
export const ImageRosterResponseSchema = z.object({
  models: z.array(PublicImageModelSchema),
});

/**
 * One of the viewer's own generated images, as the library/pickers render it.
 * `modelName`/`priceMicroPerImage` are resolved against the live catalog and are
 * null when the model has since been disabled or removed — the image is still
 * shown, just without provenance sugar (never dropped from the listing).
 */
export const GeneratedImageViewSchema = z.object({
  id: z.string(),
  hash: z.string(),
  /** Site-relative `/img/<hash>` — derived server-side from `lib/images/urls.ts`. */
  url: z.string(),
  modelId: z.string(),
  modelName: z.string().nullable(),
  priceMicroPerImage: z.number().nullable(),
  prompt: z.string(),
  negative: z.string().nullable(),
  explicit: z.boolean(),
  /** The subject character's humane ref — what studio links emit. Null when the
   *  image is persona-rooted or subjectless. The two uuid FKs that used to ride
   *  beside it are gone: no client read them, and §10 A2 keeps internal PKs off
   *  the wire. */
  characterRef: z.string().nullable(),
  createdAt: z.number(),
  /** The image's live GALLERY publication, or null (slice 5c). Non-null means
   *  the library shows "Published ✓" and a link instead of the Publish action —
   *  publishing is once and forever, so the state has to be visible per image.
   *  `url` is the public lightbox page (built server-side via
   *  `publishedImageUrl`); the counts are the page's live social tallies, so
   *  the private library can say how a publication is doing without mounting
   *  the social components a second time. */
  published: z
    .object({
      id: z.string(),
      url: z.string(),
      reactions: z.number(),
      comments: z.number(),
    })
    .nullable(),
});
export type GeneratedImageView = z.infer<typeof GeneratedImageViewSchema>;

/** GET /api/images — the viewer's own images for one subject (or all of them). */
export const ImageListResponseSchema = z.object({
  images: z.array(GeneratedImageViewSchema),
});

/** POST /api/images (use-image-generation) — one delivered image. `refuse` never reaches here
 *  (it is a 422 with the refusal reason), so the verdict union is the delivered
 *  pair only. */
export const GenerateImageResponseSchema = z.object({
  id: z.string(),
  hash: z.string(),
  url: z.string(),
  explicit: z.boolean(),
  verdict: z.enum(["allow", "flag"]),
});
export type GenerateImageResponse = z.infer<typeof GenerateImageResponseSchema>;

// ── usage log ────────────────────────────────────────────────────────────────

/** One recorded inference, as GET /api/usage serves it. `usage-log.ts` derives
 *  its `UsageRow` from this, so the wire shape has exactly one definition. */
export const UsageRowSchema = z.object({
  id: z.string(),
  userId: z.string(),
  createdAt: z.string(),
  kind: z.string(),
  provider: z.string(),
  model: z.string(),
  chatId: z.string().nullable(),
  messageId: z.string().nullable(),
  swipeId: z.number().nullable(),
  characterId: z.string().nullable(),
  characterName: z.string().nullable(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  totalTokens: z.number(),
  tokenSource: z.string(),
  ttftMs: z.number().nullable(),
  generationDurationMs: z.number().nullable(),
  costUsd: z.number(),
  priceKnown: z.boolean(),
  // Per-serve attribution (task→model→route) — nullable: rows predating the
  // columns, and BYOK rows have no catalog credential.
  task: z.string().nullable(),
  servedModel: z.string().nullable(),
  servedCredential: z.string().nullable(),
});
export type UsageRow = z.infer<typeof UsageRowSchema>;

/** Rows per usage-log page. Lives HERE, not in `billing/usage-log.ts`, because
 *  the table that sends `?limit=` is a client component and that module is
 *  server-only — one declaration, both halves (fragility rule 3). */
export const USAGE_PAGE_SIZE = 50;

/** GET /api/usage (+ admin variant) — a window of usage rows + totals. */
export const UsageResultSchema = z.object({
  totals: z.object({ requests: z.number(), tokens: z.number(), costUsd: z.number() }),
  rows: z.array(UsageRowSchema),
  /** §10 A7: LIMIT/OFFSET, the shape the query actually has. Was page/pageSize. */
  limit: z.number(),
  offset: z.number(),
  total: z.number(),
});
export type UsageResult = z.infer<typeof UsageResultSchema>;

// ── managed-catalog health ─────────────────────────────────────────────────
// These live HERE rather than in char-health.ts because that module imports
// server-only inference code and so can't be pulled into the client bundle —
// but a zod schema is pure and portable, so the schema is the shared half.
// char-health.ts imports these and derives its types; the char_health doc is
// validated on read/write against the same objects the client parses with.

/** Health of one backend (a credential + real upstream model id). */
export const BackendHealthSchema = z.object({
  credential: z.string(),
  model: z.string(),
  priority: z.number(),
  /** The probe got a usable, non-error response. */
  ok: z.boolean(),
  /** HTTP status from the provider, or null on a transport failure. */
  status: z.number().nullable(),
  latencyMs: z.number(),
  /** Classified error code when not ok (e.g. auth, rate_limit, backend_unreachable). */
  code: z.string().optional(),
  /** Friendly, sanitized error message when not ok. */
  error: z.string().optional(),
});

/** Health of one branded model — available iff any backend answered. */
export const ModelHealthSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  showToUsers: z.boolean(),
  available: z.boolean(),
  backends: z.array(BackendHealthSchema),
});

/** A full catalog health snapshot, persisted to the char_health doc. */
export const HealthReportSchema = z.object({
  /** ISO timestamp of when this check ran. */
  checkedAt: z.string(),
  /** Config loaded + validated. */
  ok: z.boolean(),
  /** A config file exists at all (false = managed inference simply off). */
  present: z.boolean(),
  /** Config load/validation error, when ok is false. */
  error: z.string().optional(),
  /** Wall-clock of the whole check. */
  durationMs: z.number(),
  models: z.array(ModelHealthSchema),
});

export type BackendHealth = z.infer<typeof BackendHealthSchema>;
export type ModelHealth = z.infer<typeof ModelHealthSchema>;
export type HealthReport = z.infer<typeof HealthReportSchema>;

/** GET /api/admin/models/health — the last persisted health snapshot.
 *  `nullish`, not `optional`: the route returns `{ report: null }` on a fresh
 *  instance (readHealthReport() is `| null`), and `.optional()` rejects null —
 *  the parse threw until the first report was ever persisted. */
export const CharHealthResponseSchema = z.object({ report: HealthReportSchema.nullish() });

// ── in-chat memory drawer ───────────────────────────────────────────────────
// The dynamic per-chat entity store (Cast · Places · Facts) + the read-only
// authored lore rendered beside it. The routes serve the server-side
// `MemoryEntity` / `MemoryView` / `AuthoredLoreView` shapes; these schemas mirror
// only the fields the drawer renders — `z.object` strips the rest (salience,
// seq pointers, timestamps), which is the intended tolerance.

/** One remembered entity, as the Memory drawer renders it. */
export const MemoryEntitySchema = z.object({
  id: z.string(),
  /** The entity's humane SHORT ref — what `/api/chats/[id]/memory/[entityId]`
   *  addresses since §10 A2. `id` stays the internal uuid the drawer keys on. */
  ref: z.string(),
  type: z.enum(ENTITY_TYPES),
  name: z.string(),
  aliases: z.array(z.string()),
  description: z.string(),
  state: z.string(),
  pinned: z.boolean(),
  /** Set once the entity has been promoted to a real character card. */
  promotedTo: z.string().nullable(),
});

/** The tracked scene state (roadmap P2), as the drawer's Scene section renders
 *  it. PATCH …/memory/scene returns `{ scene }` of the same shape. */
export const SceneDTOSchema = z.object({
  location: z.string().optional(),
  time: z.string().optional(),
  inProgress: z.string().optional(),
  present: z.array(z.string()),
  note: z.string().optional(),
});

/**
 * GET /api/chat-sessions/[chatId]/memory — the grouped view.
 * POST …/memory/extract returns the same shape (the fresh view after a pass).
 */
export const MemoryViewSchema = z.object({
  cast: z.array(MemoryEntitySchema),
  places: z.array(MemoryEntitySchema),
  facts: z.array(MemoryEntitySchema),
  /** Circuit-breaker (Concern 7): auto-extraction paused after repeated failures. */
  autoExtractionPaused: z.boolean(),
  /** Memory tier on for this user — gates the "Update memory now" action. */
  memoryEnabled: z.boolean(),
  /** Current scene snapshot (roadmap P2); null when none tracked yet. */
  scene: SceneDTOSchema.nullable(),
});

/**
 * PATCH …/memory/[entityId] and POST …/memory/[entityId]/promote — the mutated
 * entity. Promote also returns the new character's `lineageId` (the drawer just
 * refreshes), so it's optional here rather than a second schema.
 */
export const MemoryEntityResponseSchema = z.object({
  entity: MemoryEntitySchema,
  lineageId: z.string().optional(),
});

export const AuthoredLoreEntrySchema = z.object({
  id: z.string(),
  title: z.string(),
  keys: z.array(z.string()),
  content: z.string(),
  /** Always-injected (no keyword needed). */
  constant: z.boolean(),
  /** Authored but currently switched off — never injects. */
  enabled: z.boolean(),
});

export const AuthoredLoreBookSchema = z.object({
  id: z.string(),
  name: z.string(),
  globallyEnabled: z.boolean(),
  entries: z.array(AuthoredLoreEntrySchema),
});

/** GET /api/chat-sessions/[chatId]/lore — the character's authored lorebooks. */
export const AuthoredLoreViewSchema = z.object({
  books: z.array(AuthoredLoreBookSchema),
  /** Total enabled entries across all books — the "Lore (N)" count. */
  entryCount: z.number(),
});

export type MemoryEntityDTO = z.infer<typeof MemoryEntitySchema>;
export type MemoryViewDTO = z.infer<typeof MemoryViewSchema>;
export type SceneDTO = z.infer<typeof SceneDTOSchema>;
export type AuthoredLoreEntryDTO = z.infer<typeof AuthoredLoreEntrySchema>;
export type AuthoredLoreBookDTO = z.infer<typeof AuthoredLoreBookSchema>;
export type AuthoredLoreViewDTO = z.infer<typeof AuthoredLoreViewSchema>;
