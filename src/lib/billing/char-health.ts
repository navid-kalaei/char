// Char managed-catalog health checks. Probes each branded model's backends the
// SAME way a real turn routes — a direct provider call with the catalog
// credential's key + a tiny `generate` (max_tokens: 1) — so a green check means
// the exact path /api/chat uses is working: provider key ✓, model id accepted ✓.
// A model is "available" iff at least ONE of its backends answers (mirrors the
// failover the chat route does).
//
// Results persist to a singleton Postgres doc (char_health) so the admin
// dashboard, the 5-minute poller, and the dev CLI all share one source of
// truth: the poller (or the dashboard button) WRITES the latest report; the
// dashboard GET READS it.

import {
  loadCharConfig,
  getCredentialFrom,
  type CharConfig,
  type CharModel,
  type CharBackend,
} from "@/lib/billing/char-catalog";
import { z } from "zod";
import { buildGenerateBody, resolveBackendConnection } from "@/lib/connection/connection";
import { nonStreamNativeGenerate } from "@/lib/inference";
import { DEFAULT_CONNECTION } from "@/lib/settings/settings";
import { readDoc, writeDoc } from "@/lib/db/doc-store";
import { classifyUpstreamError, logUpstreamError } from "@/lib/inference/upstream-error";

// Regenerable catalog-health cache — a singleton doc in Postgres.
const HEALTH_TABLE = "char_health";
const HEALTH_KEY = "global";

/** Ceiling on one backend's ping (#22). The probe MEASURES latency, so an unbounded
 *  call corrupts the very report it feeds — and the sweep is sequential, so one dead
 *  backend would stall the health of every other. A backend that can't answer a
 *  1-token ping in 15s is unhealthy, which is exactly what the report should say. */
const HEALTH_PROBE_TIMEOUT_MS = 15_000;

// Schemas are the source of truth (types are z.infer); the char_health doc is
// validated on read/write. It's a server-written regenerable cache, so the
// schema is mainly a backstop + type derivation.

/** Health of one backend (a credential + real upstream model id). */
const BackendHealthSchema = z.object({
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
const ModelHealthSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  showToUsers: z.boolean(),
  available: z.boolean(),
  backends: z.array(BackendHealthSchema),
});

/** A full catalog health snapshot, persisted to the char_health doc. */
const HealthReportSchema = z.object({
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

type BackendHealth = z.infer<typeof BackendHealthSchema>;
export type ModelHealth = z.infer<typeof ModelHealthSchema>;
export type HealthReport = z.infer<typeof HealthReportSchema>;

/** Probe ONE backend with a 1-token generate down the real managed path. */
async function probeBackend(
  cfg: CharConfig,
  model: CharModel,
  backend: CharBackend
): Promise<BackendHealth> {
  const result: BackendHealth = {
    credential: backend.credential,
    model: backend.model,
    priority: backend.priority,
    ok: false,
    status: null,
    latencyMs: 0,
  };
  const tag = `health[char:${model.id}/${backend.credential}]`;
  const started = Date.now();
  try {
    const cred = getCredentialFrom(cfg, backend.credential);
    const conn = resolveBackendConnection(DEFAULT_CONNECTION, cred, backend, 1, model.defaultSampling);
    const probeBody = buildGenerateBody(conn, {
      messages: [{ role: "user", content: "ping" }],
      stream: false,
      maxTokens: 1,
      temperature: 0,
    });
    // Probe the SAME path a real turn takes: a direct provider call with the
    // catalog credential's key.
    const res = await nonStreamNativeGenerate(
      conn,
      probeBody,
      cred.apiKey,
      AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS)
    );
    result.latencyMs = Date.now() - started;
    result.status = res.status;
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      logUpstreamError(tag, res.status, raw);
      const friendly = classifyUpstreamError(res.status, raw);
      result.code = friendly.code;
      result.error = friendly.message;
      return result;
    }
    // A 200 can still carry an inline provider error object.
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (data?.error) {
      logUpstreamError(tag, res.status, JSON.stringify(data).slice(0, 500));
      const friendly = classifyUpstreamError(null, data.error.message ?? "");
      result.code = friendly.code;
      result.error = friendly.message;
      return result;
    }
    result.ok = true;
    return result;
  } catch (err) {
    result.latencyMs = Date.now() - started;
    logUpstreamError(tag, null, err);
    result.code = "backend_unreachable";
    result.error = "Could not reach the provider (transport or provisioning failure).";
    return result;
  }
}

/** Probe the whole catalog. Models run concurrently; backends within a model
 * run concurrently too — a model is available if ANY backend answers. */
async function checkCatalogHealth(): Promise<HealthReport> {
  const started = Date.now();
  let cfg: CharConfig | null;
  try {
    cfg = await loadCharConfig();
  } catch (err) {
    return {
      checkedAt: new Date().toISOString(),
      ok: false,
      present: true,
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - started,
      models: [],
    };
  }
  if (!cfg) {
    return {
      checkedAt: new Date().toISOString(),
      ok: false,
      present: false,
      durationMs: Date.now() - started,
      models: [],
    };
  }
  const config = cfg;
  const models = await Promise.all(
    config.catalog.map(async (m): Promise<ModelHealth> => {
      const backends = await Promise.all(m.backends.map((b) => probeBackend(config, m, b)));
      return {
        id: m.id,
        name: m.name,
        enabled: m.enabled,
        showToUsers: m.showToUsers,
        available: backends.some((b) => b.ok),
        backends,
      };
    })
  );
  return {
    checkedAt: new Date().toISOString(),
    ok: true,
    present: true,
    durationMs: Date.now() - started,
    models,
  };
}

/** Persist the latest report (singleton doc in Postgres). */
async function writeHealthReport(report: HealthReport): Promise<void> {
  await writeDoc(HEALTH_TABLE, HEALTH_KEY, report, HealthReportSchema);
}

/** Read the last persisted report, or null if none has run yet. */
export async function readHealthReport(): Promise<HealthReport | null> {
  return readDoc(HEALTH_TABLE, HEALTH_KEY, HealthReportSchema);
}

/** Run a live check and persist it — the shared entry point for the dashboard
 * button, the 5-minute poller, and the dev CLI. */
export async function runAndStoreHealth(): Promise<HealthReport> {
  const report = await checkCatalogHealth();
  await writeHealthReport(report);
  return report;
}
