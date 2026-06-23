// Char managed-catalog health checks. Probes each branded model's backends the
// SAME way a real turn routes — stForCredential (the managed ST account that
// holds char's key) + a tiny `generate` (max_tokens: 1) — so a green check means
// the exact path /api/chat uses is working: ST account ✓, provider key ✓, model
// id accepted ✓. A model is "available" iff at least ONE of its backends answers
// (mirrors the failover the chat route does).
//
// Results persist to data/char-health.json so the admin dashboard, the 5-minute
// poller, and the dev CLI all share one source of truth: the poller (or the
// dashboard button) WRITES the latest report; the dashboard GET READS it.

import { promises as fs } from "fs";
import path from "path";
import {
  loadCharConfig,
  getCredentialFrom,
  type CharConfig,
  type CharModel,
  type CharBackend,
} from "./char-catalog";
import { stForCredential } from "./managed";
import { buildGenerateBody, resolveBackendConnection } from "../connection";
import { nonStreamNativeGenerate } from "../inference";
import { nativeInference } from "../decouple-flags";
import { DEFAULT_CONNECTION } from "../settings";
import { classifyUpstreamError, logUpstreamError } from "../upstream-error";

const HEALTH_PATH =
  process.env.CHAR_HEALTH_STATUS ?? path.join(process.cwd(), "data", "char-health.json");

/** Health of one backend (a credential + real upstream model id). */
export interface BackendHealth {
  credential: string;
  model: string;
  priority: number;
  /** The probe got a usable, non-error response. */
  ok: boolean;
  /** HTTP status from the provider, or null on a transport failure. */
  status: number | null;
  latencyMs: number;
  /** Classified error code when not ok (e.g. auth, rate_limit, backend_unreachable). */
  code?: string;
  /** Friendly, sanitized error message when not ok. */
  error?: string;
}

/** Health of one branded model — available iff any backend answered. */
export interface ModelHealth {
  id: string;
  name: string;
  enabled: boolean;
  showToUsers: boolean;
  available: boolean;
  backends: BackendHealth[];
}

/** A full catalog health snapshot, persisted to data/char-health.json. */
export interface HealthReport {
  /** ISO timestamp of when this check ran. */
  checkedAt: string;
  /** Config loaded + validated. */
  ok: boolean;
  /** A config file exists at all (false = managed inference simply off). */
  present: boolean;
  /** Config load/validation error, when ok is false. */
  error?: string;
  /** Wall-clock of the whole check. */
  durationMs: number;
  models: ModelHealth[];
}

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
    // Phase 2b: probe the SAME path a real turn takes. Native → direct provider
    // call with the catalog credential's key; else → the managed ST account.
    const res = nativeInference()
      ? await nonStreamNativeGenerate(conn, probeBody, cred.apiKey)
      : await (await stForCredential(cred)).fetch("/api/backends/chat-completions/generate", {
          method: "POST",
          body: probeBody,
        });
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
export async function checkCatalogHealth(): Promise<HealthReport> {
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

/** Persist the latest report atomically (tmp + rename), mirroring settings.ts. */
export async function writeHealthReport(report: HealthReport): Promise<void> {
  await fs.mkdir(path.dirname(HEALTH_PATH), { recursive: true });
  const tmp = `${HEALTH_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(report, null, 2), "utf-8");
  await fs.rename(tmp, HEALTH_PATH);
}

/** Read the last persisted report, or null if none has run yet. */
export async function readHealthReport(): Promise<HealthReport | null> {
  try {
    return JSON.parse(await fs.readFile(HEALTH_PATH, "utf-8")) as HealthReport;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Run a live check and persist it — the shared entry point for the dashboard
 * button, the 5-minute poller, and the dev CLI. */
export async function runAndStoreHealth(): Promise<HealthReport> {
  const report = await checkCatalogHealth();
  await writeHealthReport(report);
  return report;
}
