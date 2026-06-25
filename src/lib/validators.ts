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
export type ConnectionKeys = z.infer<typeof ConnectionKeysSchema>;

const ModelInfoSchema = z.object({ id: z.string(), name: z.string().optional() });
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** GET /api/connection/models?source=… — the listable models for one source. */
export const ModelsResponseSchema = z.object({
  models: z.array(ModelInfoSchema).optional(),
});
export type ModelsResponse = z.infer<typeof ModelsResponseSchema>;

/** POST /api/connection/active — the resolved connection after an atomic switch. */
export const AppliedConnectionSchema = z.object({
  source: z.string(),
  sourceLabel: z.string(),
  model: z.string(),
  activeProfileId: z.string(),
});
export type AppliedConnection = z.infer<typeof AppliedConnectionSchema>;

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
export type UsageRow = z.infer<typeof UsageRowSchema>;

/** GET /api/usage (+ admin variant) — paginated usage rows + totals. */
export const UsageResultSchema = z.object({
  totals: z.object({ requests: z.number(), tokens: z.number(), costUsd: z.number() }),
  rows: z.array(UsageRowSchema),
  page: z.number(),
  pageSize: z.number(),
  total: z.number(),
});
export type UsageResult = z.infer<typeof UsageResultSchema>;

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

export const HealthReportSchema = z.object({
  checkedAt: z.string(),
  ok: z.boolean(),
  present: z.boolean(),
  error: z.string().optional(),
  durationMs: z.number(),
  models: z.array(ModelHealthSchema),
});
export type HealthReport = z.infer<typeof HealthReportSchema>;

/** GET /api/admin/char-models/health — the last persisted health snapshot. */
export const CharHealthResponseSchema = z.object({ report: HealthReportSchema.optional() });
export type CharHealthResponse = z.infer<typeof CharHealthResponseSchema>;
