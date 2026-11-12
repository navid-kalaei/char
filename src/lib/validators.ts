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
import { SPEND_CATEGORIES } from "@/lib/billing/spend-categories";
import { PRIVATE_ELIGIBILITY } from "@/lib/chat/private-chat";
import { OPENROUTER_DATA_COLLECTION, OPENROUTER_SORTS } from "@/lib/connection/providers";
// A pure leaf (imports nothing) — safe in the client bundle, and the shared
// source for the entity vocabulary the memory store validates server-side.
import { ENTITY_TYPES } from "@/lib/memory/entity-types";
// Type-ONLY imports from server modules — fully erased at build time (rule 11),
// so they don't drag server code into the client bundle. They pin the schemas
// below to the server's own declarations: a route reshape breaks the ZodType
// annotation at compile time instead of drifting silently.
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import type { TokenizerId } from "@/lib/prompts/tokenizer";
import type { PromptDetailView } from "@/lib/prompts/admin-prompts";
import type { LlmTask, PromptAuditAction } from "@/lib/prompts/tasks";
import type { CharacterLoreView } from "@/lib/lorebooks/lorebooks";
import type { AnalysisResult, CommitOutcome, SkipReason } from "@/lib/chat-import/commit";
// Client-safe VALUE imports (both files are "no Node-only deps" leaves).
import { PersonaSchema } from "@/lib/personas/persona-types";
import { LorebookSchema } from "@/lib/lorebooks/lorebook-types";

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
// `version` is the managed catalog's release/variant tag (CharModel.version),
// carried on the generic model shape so the picker can chip it beside the name.
// BYOK providers never set it — the chip simply doesn't render.
export const ModelInfoSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  version: z.string().optional(),
  /** Managed catalog models only, and only while private chats are launched:
   *  whether the model can serve a PRIVATE chat (inference/private-inference.ts).
   *  `unknown` = the provider roster could not be loaded (not "ineligible");
   *  absent (BYOK, or private chats off) ⇒ no claim either way. */
  privateEligibility: z.enum(PRIVATE_ELIGIBILITY).optional(),
});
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
  /** Release/variant tag shown as a dim chip beside the name (see CharModel.version). */
  version: z.string().optional(),
  description: z.string(),
  /** Under "cost_plus" the two rates are an ESTIMATE (the user pays the
   *  provider's actual cost × MARGIN_TARGET, at most PRICE_CEILING_FACTOR × this);
   *  under "fixed" they are the price. Drives the copy beside them. */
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

/** One choice in a task's model picker (GET /api/tasks/[task]/binding), with its
 *  per-1M rates. Names are the real upstream model names (legal rule). */
export const TaskModelChoiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  contextWindow: z.number().optional(),
  inputPerMillion: z.number().optional(),
  outputPerMillion: z.number().optional(),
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
  activeProviders: z.array(z.enum(PAYMENT_PROVIDER_IDS)).optional(),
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

/** POST /api/billing/topups — the hosted-checkout redirect target. Failures
 *  (rate-limit, config, bad amount) are non-2xx and throw ApiError, so a 2xx
 *  always carries the url. */
export const TopupCheckoutResponseSchema = z.object({ url: z.string() });
export type TopupCheckoutResponse = z.infer<typeof TopupCheckoutResponseSchema>;

/** POST /api/billing/topups/intent — in-sheet PaymentIntent create/confirm.
 *  `clientSecret` is genuinely nullable (a confirmed saved-card intent may not
 *  need client action); `status` is Stripe's PaymentIntent status verbatim. */
export const TopupIntentResponseSchema = z.object({
  clientSecret: z.string().nullable(),
  status: z.string(),
});
export type TopupIntentResponse = z.infer<typeof TopupIntentResponseSchema>;

/** One wallet-ledger row as GET /api/billing/ledger and its siblings serve it
 *  (USD floats at the edge; µUSD never crosses this wire). ONE declaration —
 *  billing-form's local interface and the payments page both derive from here
 *  (fragility rule 11). */
export const LedgerEntrySchema = z.object({
  id: z.string(),
  kind: z.string(),
  amountUsd: z.number(),
  balanceAfterUsd: z.number(),
  source: z.string().nullable(),
  createdAt: z.string(),
  meta: z.record(z.string(), z.unknown()).nullable(),
});
export type LedgerEntryWire = z.infer<typeof LedgerEntrySchema>;

/** GET /api/billing/ledger — a page of ledger rows + the total row count. */
export const LedgerResponseSchema = z.object({
  entries: z.array(LedgerEntrySchema),
  total: z.number(),
});

/** The spend dashboard's window options — a closed set, not a free integer, so
 *  the rollup can't be asked for arbitrary ranges. ONE list for the user and
 *  admin spend routes and their window toggles. */
export const SPEND_WINDOWS = [30, 90] as const;
export type SpendWindow = (typeof SPEND_WINDOWS)[number];
/** `?days=` — absent defaults to 30, anything outside the set is a 400. */
export const SpendWindowSchema = z.coerce
  .number()
  .pipe(z.union([z.literal(30), z.literal(90)]))
  .default(30);

/** GET /api/billing/spend — the dashboard rollup: daily spend/top-up series and
 *  the spend-by-category breakdown (categories from spend-categories.ts). */
export const SpendSummaryResponseSchema = z.object({
  sinceDays: z.number(),
  daily: z.array(z.object({ day: z.string(), spentUsd: z.number(), addedUsd: z.number() })),
  categories: z.array(
    z.object({
      category: z.enum(SPEND_CATEGORIES),
      spentUsd: z.number(),
      events: z.number(),
    })
  ),
  cells: z.array(
    z.object({
      day: z.string(),
      category: z.enum(SPEND_CATEGORIES),
      spentUsd: z.number(),
      events: z.number(),
    })
  ),
});
export type SpendSummaryResponse = z.infer<typeof SpendSummaryResponseSchema>;

/** GET /api/billing/spend/events — the day×category drill-down page. */
export const SpendEventsResponseSchema = z.object({
  entries: z.array(LedgerEntrySchema),
  total: z.number(),
});

/** GET /api/billing/payments — money-in record: non-debit ledger rows plus a
 *  strip of recent unfinished/failed top-up attempts (succeeded attempts ARE
 *  the ledger credits). `receiptUrl` arrives with the receipt-capture slice;
 *  nullable-forever for NOWPayments and historical rows. */
export const PaymentsResponseSchema = z.object({
  entries: z.array(
    LedgerEntrySchema.extend({ receiptUrl: z.string().nullable().optional() })
  ),
  total: z.number(),
  attempts: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      amountUsd: z.number(),
      status: z.enum(["pending", "failed", "expired"]),
      createdAt: z.string(),
    })
  ),
});
export type PaymentsResponse = z.infer<typeof PaymentsResponseSchema>;

/** POST /api/promo/redeem — the success body (every failure mode is a non-2xx
 *  with a machine `code`, handled off ApiError). */
export const PromoRedeemResponseSchema = z.object({
  ok: z.literal(true),
  amountUsd: z.number(),
  balanceUsd: z.number(),
});
export type PromoRedeemResponse = z.infer<typeof PromoRedeemResponseSchema>;

/** One account in an admin picker — `id` is the `user.short_id` ref (§10 A2),
 *  never the Better Auth uuid. Produced by `searchUsersForAdmin`. */
export const AdminUserOptionSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  banned: z.boolean(),
});
export type AdminUserOption = z.infer<typeof AdminUserOptionSchema>;

/** GET /api/admin/users/search. */
export const AdminUserSearchResponseSchema = z.object({ items: z.array(AdminUserOptionSchema) });
export type AdminUserSearchResponse = z.infer<typeof AdminUserSearchResponseSchema>;

/** GET /api/admin/users/[id]/billing — the admin per-user detail: balance +
 *  lifetime stats + a ledger page. Entries are the shared ledger wire shape
 *  plus `receiptUrl` (same join the user payments page gets — receiptUrlsFor). */
export const AdminUserBillingResponseSchema = z.object({
  balanceUsd: z.number(),
  availableUsd: z.number(),
  stats: z.object({
    addedUsd: z.number(),
    spentUsd: z.number(),
    clawedBackUsd: z.number(),
    count: z.number(),
    lastAt: z.string().nullable(),
  }),
  entries: z.array(LedgerEntrySchema.extend({ receiptUrl: z.string().nullable() })),
});
export type AdminUserBillingResponse = z.infer<typeof AdminUserBillingResponseSchema>;

/** POST /api/admin/users/[id]/billing — signed adjustment result. `ok: false`
 *  rides a 200: the ledger declined the entry without it being an HTTP error. */
export const AdminAdjustResponseSchema = z.object({
  ok: z.boolean(),
  balanceUsd: z.number(),
});
export type AdminAdjustResponse = z.infer<typeof AdminAdjustResponseSchema>;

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
  /** `/img/<hash>?tile=1` — the ~40 KB WebP for tile-sized renders (grids,
   *  pickers). Same builder module. */
  tileUrl: z.string(),
  /** `/img/<hash>?view=1` — the ~100 KB 1200 px WebP for open views (the
   *  lightbox, the viewer). Downloads keep `url`, the PNG master. Same builder. */
  viewUrl: z.string(),
  modelId: z.string(),
  modelName: z.string().nullable(),
  priceMicroPerImage: z.number().nullable(),
  /** The words the USER typed (`generated_image.user_prompt`) — what "made
   *  with" shows and "reuse this prompt" pastes. Never the stored render
   *  prompt: that one is anchored or studio-composed and stays server-side
   *  (VT-100). Null when the image had no user words (a portrait written from
   *  the card, or a row older than the column). */
  prompt: z.string().nullable(),
  negative: z.string().nullable(),
  explicit: z.boolean(),
  /** The subject character's humane ref — what studio links emit. Null when the
   *  image is persona-rooted or subjectless. The two uuid FKs that used to ride
   *  beside it are gone: no client read them, and §10 A2 keeps internal PKs off
   *  the wire. */
  characterRef: z.string().nullable(),
  /** The subject's humane ref — `characterRef` for a character-rooted image, the
   *  PERSONA's ref otherwise. It is the filter KEY behind `/images?subject=`
   *  (and why `characterRef` alone won't do: a persona-rooted image has none,
   *  and it would be the one group the filter could never reach). */
  subjectRef: z.string().nullable(),
  /** The subject's display name — the character's card name, or the persona's.
   *  Null when the subject was deleted out from under the image. The LABEL half
   *  of the pair: `subjectRef` keys, this sorts A→Z and names the option. */
  subjectName: z.string().nullable(),
  createdAt: z.number(),
  /** Where the image was asked for, when it came from chat image mode: the
   *  chat's humane ref and the index of the message its result card sits
   *  under. The chat page rebuilds its in-thread cards from this on reload.
   *  Null for studio/portrait/avatar renders and for a chat since deleted. */
  anchor: z.object({ chatRef: z.string(), afterIndex: z.number() }).nullable(),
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
  /** Names of the viewer's live characters whose CURRENT portrait is a copy of
   *  this image (§10.3). Deleting the image keeps those portraits rendering, but
   *  drops the provenance row the §10.2 publish gate needs — so every delete
   *  confirm warns with these names. Empty when it is nobody's portrait. */
  avatarFor: z.array(z.string()),
});
export type GeneratedImageView = z.infer<typeof GeneratedImageViewSchema>;

/** GET /api/images — the viewer's own images for one subject (or all of them). */
/** One page of `GET /api/images/library` (mobile M-24). Page 0 also carries
 *  what the toolbar and empty states need from the WHOLE library: every
 *  subject, how many images exist unfiltered, and the newest one's time. */
export const ImageLibraryPageSchema = z.object({
  items: z.array(GeneratedImageViewSchema),
  total: z.number().int().nonnegative(),
  subjects: z.array(z.object({ ref: z.string(), name: z.string() })).optional(),
  libraryTotal: z.number().int().nonnegative().optional(),
  newestAt: z.number().optional(),
});

export const ImageListResponseSchema = z.object({
  images: z.array(GeneratedImageViewSchema),
});

/** POST /api/images (use-image-generation) — one delivered image. `refuse` never reaches here
 *  (it is a 422 with the refusal reason), so the verdict union is the delivered
 *  pair only. */
export const GeneratedImageDeliveredSchema = z.object({
  id: z.string(),
  hash: z.string(),
  /** The PNG master — downloads. The two tiers below are what renders
   *  (`imageTierUrls`, `lib/images/urls.ts`). */
  url: z.string(),
  tileUrl: z.string(),
  viewUrl: z.string(),
  explicit: z.boolean(),
  verdict: z.enum(["allow", "flag"]),
});
/** 202: the provider job outlived the request (novita-outage §6.2). The
 *  client polls `imageTaskApi(taskId)` until it resolves. */
export const GenerateImagePendingSchema = z.object({ pending: z.literal(true), taskId: z.string() });
export const GenerateImageResponseSchema = z.union([GenerateImagePendingSchema, GeneratedImageDeliveredSchema]);
export type GenerateImageResponse = z.infer<typeof GeneratedImageDeliveredSchema>;

/** GET /api/images/tasks/[ref] — the durable-task poll. `delivered` carries
 *  EXACTLY the image shape the POST would have returned (audit CH-L5: a
 *  task-delivered image must blur/gate on `explicit`/`verdict` like a sync one). */
export const ImageTaskResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("delivered"), image: GeneratedImageDeliveredSchema }),
  z.object({ status: z.enum(["failed", "expired"]), message: z.string() }),
]);
export type ImageTaskResponse = z.infer<typeof ImageTaskResponseSchema>;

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
  // Per-HOST attribution + outcome (2026-09-06) — nullable: older rows, BYOK,
  // and sources that name no host. `attempts` 2 = the empty-stream retry ran.
  servedHost: z.string().nullable(),
  finishReason: z.string().nullable(),
  attempts: z.number().nullable(),
  /** WHY a billed call produced nothing — NULL when it delivered. `no_object`
   *  (the provider returned nothing) vs `schema:<field>` (good JSON, our
   *  contract refused it). `finishReason` cannot say this: a miss finishes
   *  `stop`, exactly like a success. */
  failureCode: z.string().nullable(),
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

// ── admin: managed catalog / prompts / promo ────────────────────────────────

/** The admin catalog editor's whole view, keys stripped — what POST /reload
 *  returns bare and PATCH /api/admin/models returns as `{ view }`. Annotated
 *  `ZodType<AdminCatalogView>` so a drift from the server declaration is a
 *  compile error here, not a silent strip. The two union fields use
 *  `z.custom<…>` string checks because their id lists live in server-only
 *  modules (tokenizer.ts reads node:fs) — membership is the server's job. */
const AdminCredentialViewSchema = z.object({
  name: z.string(),
  provider: z.string(),
  hasKey: z.boolean(),
  hasReverseProxy: z.boolean(),
  reverseProxy: z.string().optional(),
  hasProxyPassword: z.boolean(),
});
// The operator's declared host prefs and the effective routing derived from
// them — the same two shapes `connection/providers.ts` declares (rule 11: the
// enums are imported, the object shapes mirror the interfaces field for field).
const OpenRouterProviderPrefsSchema = z.object({
  order: z.array(z.string()).optional(),
  only: z.array(z.string()).optional(),
  quantizations: z.array(z.string()).optional(),
  ignore: z.array(z.string()).optional(),
  allowFallbacks: z.boolean().optional(),
  sort: z.enum(OPENROUTER_SORTS).optional(),
  requireParameters: z.boolean().optional(),
  dataCollection: z.enum(OPENROUTER_DATA_COLLECTION).optional(),
  zdr: z.boolean().optional(),
});
const OpenRouterRoutingSchema = OpenRouterProviderPrefsSchema.extend({
  maxPrice: z.object({ prompt: z.number(), completion: z.number() }).optional(),
});
const AdminBackendViewSchema = z.object({
  credential: z.string(),
  model: z.string(),
  priority: z.number(),
  credentialResolved: z.boolean(),
  cost: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
  providerPrefs: OpenRouterProviderPrefsSchema.optional(),
  routing: OpenRouterRoutingSchema.optional(),
  autoCost: z.object({ cost: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }), appliedAt: z.string() }).optional(),
});
const AdminModelViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  showToUsers: z.boolean(),
  inputPerMillion: z.number(),
  outputPerMillion: z.number(),
  declaredPrice: z.object({ inputPerMillion: z.number(), outputPerMillion: z.number() }).optional(),
  contextWindow: z.number().optional(),
  structuredOutput: z.boolean(),
  reasoning: z.boolean(),
  reasoningReserveMultiplier: z.number().optional(),
  tokenizer: z.custom<TokenizerId>((v) => typeof v === "string").optional(),
  temperature: z.number().optional(),
  topP: z.number().optional(),
  backends: z.array(AdminBackendViewSchema),
});
export const AdminCatalogViewSchema: z.ZodType<AdminCatalogView> = z.object({
  ok: z.boolean(),
  present: z.boolean(),
  error: z.string().optional(),
  defaultModelId: z.string().optional(),
  extractionModelId: z.string().optional(),
  summaryModelId: z.string().optional(),
  credentials: z.array(AdminCredentialViewSchema),
  catalog: z.array(AdminModelViewSchema),
});

/** PATCH /api/admin/models — every edit action returns the fresh view (a 400
 *  with the validation message throws ApiError instead). */
export const AdminModelsEditResponseSchema = z.object({ view: AdminCatalogViewSchema });

/** One prompt version row as /admin/prompts renders it (admin-prompts.ts is
 *  server-only, so the schema is the client-safe half — rule 11). */
const PromptVersionSchema = z.object({
  id: z.string(),
  version: z.number(),
  template: z.string(),
  model: z.string(),
  fallbackModels: z.array(z.string()),
  notes: z.string().nullable(),
  active: z.boolean(),
  createdAt: z.string(),
  createdBy: z.string().nullable(),
  runCount: z.number(),
  meanCostMicro: z.number().nullable(),
  acceptanceRate: z.number().nullable(),
});
const PromptAuditEntrySchema = z.object({
  action: z.custom<PromptAuditAction>((v) => typeof v === "string"),
  actorUserId: z.string(),
  createdAt: z.string(),
  version: z.number().nullable(),
  runCount: z.number().nullable(),
});
export const PromptDetailViewSchema: z.ZodType<PromptDetailView> = z.object({
  task: z.custom<LlmTask>((v) => typeof v === "string"),
  description: z.string(),
  variables: z.array(z.object({ key: z.string(), optional: z.boolean() })),
  versions: z.array(PromptVersionSchema),
  audit: z.array(PromptAuditEntrySchema),
});

/** PATCH /api/admin/prompts/[task] — saveVersion/activate both return the
 *  fresh detail view; failures are non-2xx ApiErrors. */
export const PromptDetailResponseSchema = z.object({ view: PromptDetailViewSchema });

/** POST /api/admin/prompts/[task]/test — one playground run's verdict + metrics
 *  (the client-safe half of playground.ts's PlaygroundResult — rule 11). */
export const PlaygroundTestResponseSchema = z.object({
  result: z.object({
    passed: z.boolean(),
    issues: z.array(z.string()),
    output: z.string().nullable(),
    costMicro: z.number().nullable(),
    durationMs: z.number().nullable(),
    provider: z.string(),
    servedModel: z.string(),
    promptTokens: z.number().nullable(),
    completionTokens: z.number().nullable(),
  }),
});
export type PlaygroundTestResult = z.infer<typeof PlaygroundTestResponseSchema>["result"];

/** Flow playground (slice 2): the ONE declaration of a flow run's wire shape —
 *  the server (flow-playground.ts) parses its own jsonb readback with these,
 *  the client renders them; rule 11. */
export const FLOW_KINDS = ["creator_build", "image_chain", "studio_conversation"] as const;
export const flowKindSchema = z.enum(FLOW_KINDS);
export type FlowKind = z.infer<typeof flowKindSchema>;

export const IMAGE_CHAIN_SOURCE_TASKS = [
  "image_prompt_from_character",
  "image_prompt_from_persona",
  "image_prompt_from_scene",
] as const;

/** Request inputs, one shape per flow. The route parses with this; the stored
 *  jsonb is always this parse's output, so reads use it too. */
export const flowInputsSchema = z.discriminatedUnion("flow", [
  z.object({
    flow: z.literal("creator_build"),
    idea: z.string().max(2_000).default(""),
    concept: z.string().max(2_000).default(""),
  }),
  z.object({
    flow: z.literal("image_chain"),
    sourceTask: z.enum(IMAGE_CHAIN_SOURCE_TASKS),
    variables: z.record(z.string(), z.string()),
    imageModelId: z.string().min(1),
    render: z.boolean(),
  }),
  z.object({
    flow: z.literal("studio_conversation"),
    messages: z.array(z.string().min(1).max(4_000)).min(1).max(6),
    name: z.string().max(200).default(""),
    description: z.string().min(1).max(50_000),
    tier: z.enum(["standard", "ultra"]).default("ultra"),
  }),
]);
export type FlowInputs = z.infer<typeof flowInputsSchema>;

/** One planned stage of a flow run. Stages sharing a `wave` run concurrently;
 *  waves execute in order. */
export interface PlannedFlowStage {
  task: LlmTask;
  wave: number;
}

/** The ONE declaration of each flow's stage sequence (rule 3): the server
 *  executor derives its task list and canonical ordering from it, and the
 *  playground UI renders the full plan — pending stages included — from the
 *  same source. Client-safe (pure). */
export function flowStagePlan(inputs: FlowInputs): PlannedFlowStage[] {
  switch (inputs.flow) {
    case "creator_build":
      return [
        { task: "creator_build_blueprint", wave: 0 },
        { task: "creator_build_profile", wave: 1 },
        { task: "creator_build_opening", wave: 1 },
        { task: "creator_build_greetings", wave: 1 },
        { task: "creator_build_dialogue", wave: 1 },
        { task: "creator_build_lore_entries", wave: 1 },
      ];
    case "image_chain":
      return [
        { task: inputs.sourceTask, wave: 0 },
        { task: "image_screen", wave: 1 },
      ];
    case "studio_conversation":
      return inputs.messages.map((_, i) => ({ task: "studio_turn", wave: i }));
  }
}

export const FlowStageSchema = z.object({
  task: z.string(),
  promptId: z.string().nullable(),
  version: z.number().nullable(),
  model: z.string().nullable(),
  passed: z.boolean(),
  issues: z.array(z.string()),
  output: z.string().nullable(),
  costMicro: z.number().nullable(),
  durationMs: z.number().nullable(),
  provider: z.string().nullable(),
  servedModel: z.string().nullable(),
  promptTokens: z.number().nullable(),
  completionTokens: z.number().nullable(),
  skipped: z.string().nullable(),
  imageDataUrl: z.string().nullable(),
});
export type FlowStage = z.infer<typeof FlowStageSchema>;

export const FlowArmSchema = z.object({
  arm: z.enum(["baseline", "edited"]),
  stages: z.array(FlowStageSchema),
  driftWarnings: z.array(z.string()),
});
export type FlowArm = z.infer<typeof FlowArmSchema>;

export const FlowRunViewSchema = z.object({
  id: z.string(),
  flow: flowKindSchema,
  inputs: flowInputsSchema,
  status: z.enum(["running", "done", "failed"]),
  arms: z.array(FlowArmSchema),
  failure: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type FlowRunView = z.infer<typeof FlowRunViewSchema>;

/** POST /api/admin/prompts/flows → the started run's id. */
export const FlowStartResponseSchema = z.object({ runId: z.string() });
/** GET /api/admin/prompts/flows/[id] → the run (poll while running). */
export const FlowRunResponseSchema = z.object({ run: FlowRunViewSchema });
/** GET /api/admin/prompts/flows → recent runs, newest first. */
export const FlowRunsResponseSchema = z.object({ runs: z.array(FlowRunViewSchema) });

/** GET /api/admin/prompts/images — the playground's image picker rows. */
export const PlaygroundImagesResponseSchema = z.object({
  images: z.array(
    z.object({
      ref: z.string(),
      prompt: z.string(),
      previewUrl: z.string(),
      createdAt: z.number(),
    }),
  ),
});
export type PlaygroundImageRow = z.infer<typeof PlaygroundImagesResponseSchema>["images"][number];

/** POST /api/admin/promo/campaigns — the created campaign's id (201). */
export const AdminPromoCampaignCreatedSchema = z.object({ id: z.string() });

/** POST /api/admin/promo/campaigns/[id]/codes — the freshly minted batch. */
export const AdminPromoCodesResponseSchema = z.object({ codes: z.array(z.string()) });

// ── characters / personas / lorebooks (private library) ─────────────────────

/** POST/PUT /api/personas[/[id]] — the created/updated persona. */
export const PersonaResponseSchema = z.object({ persona: PersonaSchema });

/** POST /api/lorebooks — the created book (201). */
export const LorebookCreateResponseSchema = z.object({ lorebook: LorebookSchema });

/** POST /api/characters — the create result. Deliberately WITHOUT `lineageId`:
 *  §10 A2 keeps the internal uuid off this wire (`ref` + the snapshot pair is
 *  the whole contract). */
export const CharacterCreateResponseSchema = z.object({
  ref: z.string(),
  cardId: z.string(),
  avatarFile: z.string(),
});

/** PUT /api/characters/[id] — a save: the mutation result plus whether the
 *  card actually changed and the new version number. The route also serializes
 *  `lineageId`/`avatarFile`; no client reads them, so they're stripped here. */
export const CharacterSaveResponseSchema = z.object({
  ref: z.string(),
  cardId: z.string(),
  changed: z.boolean(),
  version: z.number().nullable(),
});

/** POST /api/images/[id]/avatar for a CHARACTER target — what the editor needs
 *  back: the new portrait URL and the snapshot it lives on (the next save's
 *  base). The persona arm has no client reader. */
export const CharacterAvatarAppliedSchema = z.object({
  kind: z.literal("character"),
  avatarUrl: z.string(),
  cardId: z.string(),
  changed: z.boolean(),
  version: z.number().nullable(),
});

/** POST /api/characters/[id]/portrait — the one-click card portrait (the §10.2
 *  gate's way through): the image that was made, and the same "applied" shape
 *  as the crossover, since the server already set it as the portrait. */
export const CardPortraitResponseSchema = CharacterAvatarAppliedSchema.extend({
  image: z.object({ id: z.string(), hash: z.string(), url: z.string(), explicit: z.boolean() }),
});
export type CardPortraitResponse = z.infer<typeof CardPortraitResponseSchema>;

/** The creator's dual-door submit (POST create / PUT after an early-create):
 *  the pair both routes guarantee and the creator stores. */
export const CharacterUpsertResponseSchema = z.object({
  ref: z.string(),
  cardId: z.string(),
});

/** POST /api/chats/import/{upload,url} — one imported character. */
export const CharacterImportResponseSchema = z.object({
  ref: z.string(),
  fileName: z.string(),
});

const CharacterLoreViewObject = z.object({
  attached: z.array(z.object({ ref: z.string(), name: z.string(), entryCount: z.number() })),
  available: z.array(z.object({ ref: z.string(), name: z.string() })),
  globalCount: z.number(),
});
/** GET/PUT /api/characters/[id]/lorebooks — pinned to the server's own type. */
export const CharacterLoreViewSchema: z.ZodType<CharacterLoreView> = CharacterLoreViewObject;
/** The POST (create-and-attach) variant: the fresh view + the new book's ref. */
export const CharacterLoreCreatedResponseSchema = CharacterLoreViewObject.extend({
  created: z.object({ ref: z.string(), name: z.string() }),
});

// ── chats / chat import ─────────────────────────────────────────────────────

/** POST /api/characters/[id]/chats {action:"new"} — the fresh chat, projected
 *  through `chatToWire`. The wire carries the full ChatWire; the starters that
 *  parse with this only navigate, so everything past the ref is stripped. */
export const ChatStartedResponseSchema = z.object({
  chat: z.object({ id: z.string() }),
});

/** One analyzed import file (POST /api/chats/import/analyze). Mirrors
 *  `AnalyzedFile` — the many per-status fields are genuinely optional. */
const AnalyzedFileSchema = z.object({
  sha256: z.string(),
  filename: z.string(),
  status: z.enum(["ready", "unresolved", "skipped"]),
  title: z.string().optional(),
  messageCount: z.number().optional(),
  userMessageCount: z.number().optional(),
  hiddenCount: z.number().optional(),
  firstAt: z.number().optional(),
  lastAt: z.number().optional(),
  skippedLines: z.number().optional(),
  droppedExtras: z.boolean().optional(),
  characterName: z.string().nullish(),
  matchedRef: z.string().nullish(),
  reason: z.custom<SkipReason>((v) => typeof v === "string").optional(),
  detail: z.string().optional(),
});

/** POST /api/chats/import/analyze — the review-table payload, pinned to the
 *  server's `AnalysisResult`. */
export const ChatImportAnalysisSchema: z.ZodType<AnalysisResult> = z.object({
  files: z.array(AnalyzedFileSchema),
  characters: z.array(z.object({ ref: z.string(), name: z.string() })),
});

const CommitOutcomeSchema: z.ZodType<CommitOutcome> = z.discriminatedUnion("ok", [
  z.object({
    filename: z.string(),
    ok: z.literal(true),
    chatRef: z.string(),
    characterRef: z.string(),
    messageCount: z.number(),
  }),
  z.object({ filename: z.string(), ok: z.literal(false), error: z.string() }),
]);

/** POST /api/chats/import/commit — one outcome per committed file. */
export const ChatImportCommitResponseSchema = z.object({
  results: z.array(CommitOutcomeSchema),
});

// ── LLM task runs / studio ──────────────────────────────────────────────────

/** POST /api/tasks/generations — one successful wand run (failures, including
 *  the 402 zero-balance case, are non-2xx ApiErrors). */
export const TaskGenerationResponseSchema = z.object({
  runRef: z.string(),
  groupId: z.string(),
  attempt: z.number(),
  model: z.string(),
  output: z.string(),
});

/** POST /api/studio/sessions — the fresh session via `sessionToWire`; the pill
 *  only navigates by ref, so the rest of the wire session is stripped. */
export const StudioSessionCreatedSchema = z.object({
  session: z.object({ id: z.string() }),
});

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

/** GET /api/account/sessions — the caller's own active sessions (VT-118).
 *  The ONE declaration: `lib/auth/sessions.ts` returns `AccountSession`. */
export const AccountSessionSchema = z.object({
  id: z.string(),
  token: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
});
export type AccountSession = z.infer<typeof AccountSessionSchema>;
export const AccountSessionsResponseSchema = z.object({ sessions: z.array(AccountSessionSchema) });

/** One page of a server-paged "Show more" list (mobile M-24): this page's rows
 *  plus how many rows the whole list holds. Read by `usePagedQuery`. */
export function pagedSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), total: z.number().int().nonnegative() });
}
