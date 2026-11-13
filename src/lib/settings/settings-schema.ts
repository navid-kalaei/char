// Zod schemas for the settings documents (user_settings + app_settings). These
// are the single source of truth: the TS types are inferred from them, and
// DEFAULT_SETTINGS / DEFAULT_CONNECTION are produced by parsing `{}` — so the
// defaults and the schema can never drift.
//
// Every field carries a `.default(...)`, which does two jobs: (1) read-tolerance
// — a stored row missing a newly-added field fills the default instead of
// failing to parse; (2) the inferred type has every field required (output of a
// defaulted field is non-optional), matching the old hand-written interfaces.
// Wrong-TYPED fields still fail validation (→ throw on write, fall back on read).
// Numeric CLAMPING (bounds) stays imperative in settings.ts writeSettings.

import { z } from "zod";
import { PERSONA_POSITION, PERSONA_ROLE } from "@/lib/personas/persona-types";
import { numEnv } from "@/lib/env-flags";
import { DEFAULT_REPLY_TOKENS, REPLY_TOKENS_CEILING } from "@/lib/prompts/context-budget";
import { MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong } from "@/lib/text-limits";
import { DEFAULT_SYSTEM_PROMPT, DEFAULT_SUMMARY_PROMPT } from "@/lib/prompts/defaults";
import { DEFAULT_SUGGESTION_CAP } from "@/lib/characters/creator-schema";
import { SUMMARISER_PERSONA } from "@/lib/prompts/memory";

const positionSchema = z
  .union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(9)])
  .default(PERSONA_POSITION.AT_DEPTH);
const roleSchema = z
  .union([z.literal(0), z.literal(1), z.literal(2)])
  .default(PERSONA_ROLE.SYSTEM);

export const ConnectionSchema = z.object({
  source: z.string().default(() => process.env.CHAR_DEFAULT_SOURCE ?? "openrouter"),
  model: z.string().default(() => process.env.CHAR_DEFAULT_MODEL ?? "openai/gpt-4o-mini"),
  // DEPRECATED legacy trigger — retained so old docs still parse; nothing reads it.
  managed: z.boolean().optional(),
  temperature: z.number().default(() => numEnv(process.env.CHAR_DEFAULT_TEMPERATURE, 0.9)),
  // Reply length in VISIBLE tokens. 0 = "model max" (bounded by the platform
  // ceiling); resolved per turn by resolveReplyCap (billing/reply-cap.ts).
  maxTokens: z
    .number()
    .int()
    .min(0)
    .max(REPLY_TOKENS_CEILING)
    .default(() => numEnv(process.env.CHAR_DEFAULT_MAX_TOKENS, DEFAULT_REPLY_TOKENS)),
  topP: z.number().default(1),
  frequencyPenalty: z.number().default(0),
  presencePenalty: z.number().default(0),
  // Manual context-window override (tokens) for providers we can't auto-detect.
  // 0 = auto: only used as the fallback when neither the branded catalog nor the
  // live provider metadata knows C; a detected window always wins. Capped to keep
  // a fat-finger from overflowing into a hard provider reject.
  contextWindowOverride: z.number().int().min(0).max(2_000_000).default(0),
  reverseProxy: z.string().default(""),
  proxyPassword: z.string().default(""),
  customUrl: z.string().default(""),
  customIncludeHeaders: z.string().default(""),
  customIncludeBody: z.string().default(""),
  azureBaseUrl: z.string().default(""),
  azureDeploymentName: z.string().default(""),
  azureApiVersion: z.string().default(""),
  workersAiAccountId: z.string().default(""),
});

const ModelRefSchema = z.object({
  source: z.string(),
  model: z.string(),
});

const RecentModelSchema = ModelRefSchema.extend({
  usedAt: z.number(),
});

export type ModelRef = z.infer<typeof ModelRefSchema>;
export type RecentModel = z.infer<typeof RecentModelSchema>;

/** Newest-first cap for the recents list. */
export const MAX_RECENT_MODELS = 8;

export const sameModelRef = (a: ModelRef, b: ModelRef) =>
  a.source === b.source && a.model === b.model;

/** Sanitise an untrusted ModelRef[]; drop anything missing source or model. */
function normalizeModelRefs(value: unknown): ModelRef[] {
  if (!Array.isArray(value)) return [];
  const out: ModelRef[] = [];
  for (const entry of value) {
    const source = typeof (entry as ModelRef)?.source === "string" ? (entry as ModelRef).source.trim() : "";
    const model = typeof (entry as ModelRef)?.model === "string" ? (entry as ModelRef).model.trim() : "";
    if (source && model && !out.some((o) => sameModelRef(o, { source, model }))) {
      out.push({ source, model });
    }
  }
  return out;
}

/** Sanitise + cap an untrusted RecentModel[], keeping newest-first order. */
function normalizeRecentModels(value: unknown): RecentModel[] {
  if (!Array.isArray(value)) return [];
  const out: RecentModel[] = [];
  for (const entry of value) {
    const source = typeof (entry as RecentModel)?.source === "string" ? (entry as RecentModel).source.trim() : "";
    const model = typeof (entry as RecentModel)?.model === "string" ? (entry as RecentModel).model.trim() : "";
    const usedAt = Number((entry as RecentModel)?.usedAt);
    if (source && model && !out.some((o) => sameModelRef(o, { source, model }))) {
      out.push({ source, model, usedAt: Number.isFinite(usedAt) ? usedAt : 0 });
    }
  }
  return out.sort((a, b) => b.usedAt - a.usedAt).slice(0, MAX_RECENT_MODELS);
}

const ConnectionProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  connection: ConnectionSchema,
});

/** Guard-rail cap on stored task bindings — there are ~20 tasks; a doc claiming
 *  hundreds is corrupt, not configured. */
const MAX_TASK_BINDINGS = 64;

/**
 * Sanitise an untrusted task→model binding map (shape only): string keys to
 * `{source, model}` refs; malformed entries are dropped. Deliberately does NOT
 * validate that a key names a REAL task — that list lives in the prompt registry
 * (`@/lib/prompts/tasks`), which is server-weight and must not ride into client
 * bundles through this shared schema. Task-name validity is enforced where it
 * matters: the binding API validates on WRITE (llmTaskSchema → 400), and the
 * executor's resolver only ever READS known task keys, so a junk key is inert.
 */
function normalizeTaskBindings(value: unknown): Record<string, ModelRef> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, ModelRef> = {};
  for (const [task, entry] of Object.entries(value)) {
    if (Object.keys(out).length >= MAX_TASK_BINDINGS) break;
    const source = typeof (entry as ModelRef)?.source === "string" ? (entry as ModelRef).source.trim() : "";
    const model = typeof (entry as ModelRef)?.model === "string" ? (entry as ModelRef).model.trim() : "";
    if (task.trim() && source && model) out[task] = { source, model };
  }
  return out;
}

export const AppSettingsSchema = z.object({
  systemPrompt: z.string().default(DEFAULT_SYSTEM_PROMPT),
  jailbreakPrompt: z.string().default(""),
  jailbreakEnabled: z.boolean().default(false),
  preferCardPrompts: z.boolean().default(true),
  // At-depth source (when authorsNotePosition = AT_DEPTH): guard-rail cap, not a
  // product limit — §11.3 still clamps it to the live model at compose time.
  authorsNote: z
    .string()
    .max(MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong("Author's note"))
    .default(""),
  authorsNotePosition: positionSchema,
  authorsNoteDepth: z.number().default(4),
  authorsNoteRole: roleSchema,
  summaryEnabled: z.boolean().default(true),
  summaryThreshold: z.number().default(20),
  summaryKeepRecent: z.number().default(10),
  summaryPrompt: z.string().default(DEFAULT_SUMMARY_PROMPT),
  // The summariser's system persona — the same configurable seam as the user
  // turn (`summaryPrompt`). Default is byte-identical to the old hardcoded
  // literal, so the summariser wire + metering are unchanged out of the box.
  summaryPersona: z.string().default(SUMMARISER_PERSONA),
  summaryModel: z.string().default(""),
  // Dynamic per-chat entity store / "Memory" (P3). memoryEnabled gates the
  // extraction pass + injection; the cadence is N messages between background
  // passes (1 = per-message — most responsive, highest cost; raise to cut cost).
  // Default 3 (~every turn or two, a turn being ~2 messages): a background pass is
  // the dominant memory cost, and per-turn failures are now detected + bounded
  // (tri-state hold-on-failed + breaker + input/output budgeting), so the window
  // can safely grow a little between passes. The "Update memory now" drawer button
  // forces an immediate pass regardless of cadence. memoryModel overrides the
  // extraction model (defaults to summaryModel, then the turn's connection
  // model — kept NSFW-friendly by construction).
  memoryEnabled: z.boolean().default(true),
  memoryExtractionEveryNTurns: z.number().default(3),
  memoryModel: z.string().default(""),
  // Concern 6 — the shared-pass optimisation: ONE structured model call per
  // maintenance boundary returns BOTH the rolling summary and the entity upserts,
  // billed once, instead of a separate summariser + extractor call. Default OFF:
  // it must be quality-validated against the two-call path on a live provider (the
  // gated `probe:combined-memory` A/B) before being enabled, and it requires a
  // structured-output-capable extraction model. When on, the pre-compose summariser
  // is skipped and the combined pass runs post-reply, so the refreshed summary
  // applies to the NEXT turn (a bounded one-turn lag).
  memoryCombinedPass: z.boolean().default(false),
  // Concern 7 — the per-chat circuit breaker: after this many CONSECUTIVE
  // extractor failures, AUTO extraction pauses for the chat until a success or a
  // pointer rewind (edit/truncate). An operator cost-guard, not a user preference
  // — promoted to an admin instance setting (ADMIN_SETTING_KEYS). Default 3 mirrors
  // the historical EXTRACTION_FAILURE_BREAKER constant.
  extractionFailureBreaker: z.number().int().min(1).max(20).default(3),
  // Studio (chat-driven image studio) preferences — read SERVER-side by the
  // turn route: the studio client never sends tier/count on a turn. The literal
  // union makes an out-of-range count a parse error (no imperative clamp needed).
  studioQuality: z.enum(["standard", "ultra"]).default("standard"),
  studioImagesPerTurn: z
    .union([z.literal(1), z.literal(2), z.literal(4)])
    .default(2),
  // Character Creator v2: how many suggestions one deal may produce. Sticky per
  // account (this doc IS the stickiness — no creator-specific pref endpoint) and
  // read SERVER-side by the deal route, which is what makes it a ceiling on spend
  // rather than a client hint. Literal union, so an out-of-range value is a parse
  // error instead of an imperative clamp.
  creatorMaxSuggestions: z
    .union([z.literal(4), z.literal(6), z.literal(8)])
    .default(DEFAULT_SUGGESTION_CAP),
  // The cast page's "More" button mode, remembered as last used: false =
  // "Suggest first" (deal, then pick on the idea page), true = "Create
  // directly" (deal and build every card, no picking). Only a UI default —
  // the deal route takes the mode explicitly per press, never from here.
  creatorAutoBuild: z.boolean().default(false),
  trimIncompleteSentences: z.boolean().default(true),
  collapseNewlines: z.boolean().default(false),
  namesAsStopStrings: z.boolean().default(true),
  customStopStrings: z.string().default(""),
  connection: ConnectionSchema.default(() => ConnectionSchema.parse({})),
  connectionProfiles: z.array(ConnectionProfileSchema).default([]),
  activeProfileId: z.string().default(""),
  // Per-user task→model bindings (task→model→route program): key = LlmTask name,
  // value = the chosen model ref. Managed choice = {source: "char", model:
  // "<catalog-id>"}; BYOK = {source: "<provider>", model: "<their model>"} — the
  // SAME ModelRef shape as chat, so isManagedSource stays the one billing
  // decider. Absent key = task runs its admin pin. Written only by
  // /api/tasks/[task]/binding (which validates task name + eligibility); read by
  // lib/prompts/task-binding.ts.
  taskBindings: z.preprocess(normalizeTaskBindings, z.record(z.string(), ModelRefSchema)).default({}),
  // Element-wise sanitise (drop junk, dedupe, cap/sort) BEFORE validating, so a
  // legacy/partly-malformed array is cleaned rather than failing the whole parse.
  recentModels: z.preprocess(normalizeRecentModels, z.array(RecentModelSchema)).default([]),
  favoriteModels: z.preprocess(normalizeModelRefs, z.array(ModelRefSchema)).default([]),
  vectorMemoryEnabled: z.boolean().default(true),
  vectorQueryMessageCount: z.number().default(3),
  vectorRetrieveTopK: z.number().default(4),
  vectorScoreThreshold: z.number().default(0.3),
  vectorProtectRecent: z.number().default(6),
  worldInfoBudgetTokens: z.number().default(0),
  // BYOK FALLBACK context window (tokens) — only used when the model's real
  // context length is unknown. P0 derives the input budget per-request from the
  // current model's actual C (catalog contextWindow / provider metadata); this
  // is the floor for unknown BYOK models. See src/lib/context-budget.ts.
  maxContextTokens: z.number().default(() => numEnv(process.env.CHAR_MAX_CONTEXT_TOKENS, 8192)),
  commissionPercent: z.number().default(0),
  managedInferenceEnabled: z.boolean().default(false),
  // Privacy Pass reminder emails (renewal warning / grace). Receipts and ending
  // notices are NOT switchable (private-encrypted-chats.md §11.4).
  privacyPassReminders: z.boolean().default(true),
  // Public 18+ platform copy — jurisdiction-dependent, so configurable per
  // deployment (admin-editable, NOT redacted: this text is shown to everyone,
  // logged-out visitors included, in the consent modal / footer / exit page).
  helplineText: z.string().default("988 Suicide & Crisis Lifeline — call or text 988 (US)"),
  helplineUrl: z.string().default("https://988lifeline.org"),
  // Where the consent modal's "Leave" button and the 18+ exit page send people.
  safeExitUrl: z.string().default("https://www.google.com"),
});

export type ConnectionSettings = z.infer<typeof ConnectionSchema>;

/**
 * Source-specific ROUTING fields of a connection. When an ad-hoc connection is
 * pointed at a NEW source without a saved profile, these must be reset to their
 * defaults — a stale reverse proxy or Azure deployment from the old source would
 * mis-route the call. ONE list (fragility rule 3), consumed by
 * /api/connection/active and lib/prompts/task-binding.ts.
 */
export const ROUTING_FIELDS = [
  "reverseProxy",
  "proxyPassword",
  "customUrl",
  "customIncludeHeaders",
  "customIncludeBody",
  "azureBaseUrl",
  "azureDeploymentName",
  "azureApiVersion",
  "workersAiAccountId",
] as const satisfies readonly (keyof ConnectionSettings)[];
export type ConnectionProfile = z.infer<typeof ConnectionProfileSchema>;
export type AppSettings = z.infer<typeof AppSettingsSchema>;

// Defaults are the schema applied to an empty object — single source of truth.
export const DEFAULT_CONNECTION: ConnectionSettings = ConnectionSchema.parse({});
export const DEFAULT_SETTINGS: AppSettings = AppSettingsSchema.parse({});

/** Every field optional with its `.default()` REMOVED — what a partial patch
 *  must be. Zod 4's `.partial()` does NOT do this: an optional field wrapping a
 *  default still parses an ABSENT key to the default, so
 *  `AppSettingsSchema.partial().parse({ creatorAutoBuild: true })` returned
 *  the whole settings doc at defaults, and the merge in writeSettings reset
 *  every saved setting — task bindings, favourites, the creator cap — on each
 *  one-knob save (Spark's cap pill, the studio pills, the cast mode menu). */
function patchShape<T extends z.ZodRawShape>(shape: T) {
  const out: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(shape)) {
    out[key] = z.optional(field instanceof z.ZodDefault ? field.unwrap() : field);
  }
  // The loop above builds exactly this mapping; TS can't follow a key-mapped
  // Object.entries, so the shape's type is stated once here.
  return out as { [K in keyof T]: z.ZodOptional<T[K] extends z.ZodDefault<infer I> ? I : T[K]> };
}

/** PUT /api/settings — a PARTIAL update. Absent keys stay absent (so the merge
 *  keeps the saved value), and the nested `connection` is a partial too, so one
 *  changed knob can't resurrect defaults over the saved model/source/proxy.
 *  Unknown keys are stripped; a wrong-typed value fails the parse. */
export const SettingsPatchSchema = z.object(patchShape(AppSettingsSchema.shape)).extend({
  connection: z.object(patchShape(ConnectionSchema.shape)).optional(),
});
