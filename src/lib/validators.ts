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

// ── connection / model picker ───────────────────────────────────────────────

/** GET /api/connection/key — provider → list of stored key handles (or null). */
export const ConnectionKeysSchema = z.object({
  keys: z.record(z.string(), z.array(z.unknown()).nullable()).optional(),
});

const ModelInfoSchema = z.object({ id: z.string(), name: z.string().optional() });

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

const PublicCharModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  inputPerMillion: z.number(),
  outputPerMillion: z.number(),
  contextWindow: z.number().optional(),
});

/** GET /api/char-models — the keys-stripped branded catalog projection. */
export const CharModelsResponseSchema = z.object({
  models: z.array(PublicCharModelSchema).optional(),
  // The route returns 200 with `error: "catalog_unavailable"` when the catalog
  // fails to LOAD (vs. a genuinely empty catalog, which omits `error`). Surfaced
  // so the client can tell an outage from "no models configured" (audit #26) —
  // without a 200 empty body masquerading as a valid empty catalog.
  error: z.string().optional(),
});

/** GET /api/billing/balance — the viewer's spendable µUSD balance, in dollars. */
export const BalanceResponseSchema = z.object({
  availableUsd: z.number().optional(),
});

// ── usage log ────────────────────────────────────────────────────────────────

const UsageRowSchema = z.object({
  id: z.string(),
  userId: z.string(),
  createdAt: z.string(),
  kind: z.string(),
  provider: z.string(),
  model: z.string(),
  chatId: z.string().nullable(),
  characterId: z.string().nullable(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  totalTokens: z.number(),
  tokenSource: z.string(),
  costUsd: z.number(),
  priceKnown: z.boolean(),
});

/** GET /api/usage (+ admin variant) — paginated usage rows + totals. */
export const UsageResultSchema = z.object({
  totals: z.object({ requests: z.number(), tokens: z.number(), costUsd: z.number() }),
  rows: z.array(UsageRowSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});

// ── managed-catalog health ─────────────────────────────────────────────────
// Mirrors the (server-only) HealthReport from char-health.ts. Re-declared here
// because that module imports server-side inference code; the shape is small and
// the server already validates it on write, so this is an envelope backstop.

const BackendHealthSchema = z.object({
  credential: z.string(),
  model: z.string(),
  priority: z.number(),
  ok: z.boolean(),
  status: z.number().nullable(),
  latencyMs: z.number(),
  code: z.string().optional(),
  error: z.string().optional(),
});

const ModelHealthSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  showToUsers: z.boolean(),
  available: z.boolean(),
  backends: z.array(BackendHealthSchema),
});

const HealthReportSchema = z.object({
  checkedAt: z.string(),
  ok: z.boolean(),
  present: z.boolean(),
  error: z.string().optional(),
  durationMs: z.number(),
  models: z.array(ModelHealthSchema),
});

/** GET /api/admin/char-models/health — the last persisted health snapshot. */
export const CharHealthResponseSchema = z.object({ report: HealthReportSchema.optional() });
