// Boot-time observability gate — SENTRY_DSN is REQUIRED in EVERY environment,
// dev included (owner call, 2026-08-22). The incident that bought this: a studio
// 502 fired every alarm we had (logUpstreamError → reportUpstream, the
// image-failure spike watch) into a Sentry SDK that was silently disabled because
// `.env.local` had no DSN — six failures, zero notifications. A misconfigured
// error backend must be a refused boot, not a quiet no-op.
//
// Policy (mirrors scripts/check-env.mjs's DSN rules and scripts/
// glitchtip-preflight.mjs — keep the three in agreement):
//   • missing / malformed DSN (incl. a dashed GlitchTip key) → THROW, refuse boot
//   • ingest probe rejected (401/403/404 = wrong key/project)  → THROW
//   • backend unreachable / any other non-2xx                  → THROW (owner
//     call: GlitchTip is a deliberate hard availability dependency — this
//     INVERTS the discord-preflight's "warn on unreachable" posture)
//   • CHAR_ALLOW_NO_OBSERVABILITY=1 → one loud console.error, boot anyway (the
//     explicit CI/emergency valve, house pattern: CHAR_MIGRATE_NONFATAL)
//
// Pure pieces (parseDsn, classifyProbeResponse) are exported for the vitest
// suite; the fetch is injectable the same way.

import { truthyEnv } from "@/lib/env-flags";

/** Parsed halves of `scheme://key@host/projectId`. */
export interface ParsedDsn {
  origin: string; // scheme://host (no key)
  key: string;
  projectId: string;
}

// Shape check mirrors check-env.mjs's DSN_RE; the `\w+` key rule is the known
// GlitchTip gotcha — the Sentry SDK throws "Invalid Sentry Dsn" on a dashed UUID
// key and reporting SILENTLY no-ops (flush() still returns true). Strip dashes.
const DSN_RE = /^(https?):\/\/([^@/\s]+)@([^/\s]+)\/(\d+)$/;

/** Parse a DSN or return a human-actionable reason string. */
export function parseDsn(dsn: string): ParsedDsn | { error: string } {
  const m = dsn.match(DSN_RE);
  if (!m) {
    return {
      error: `malformed DSN (expected <scheme>://<key>@<host>/<project-id>, got "${dsn}")`,
    };
  }
  const [, scheme, key, host, projectId] = m;
  if (!scheme || !key || !host || !projectId) return { error: "malformed DSN" };
  if (!/^\w+$/.test(key)) {
    return {
      error:
        "DSN key contains non-alphanumeric chars (e.g. dashes) — the Sentry SDK rejects it " +
        '("Invalid Sentry Dsn") and reporting SILENTLY no-ops. GlitchTip keys are UUIDs: ' +
        "strip the dashes (4116db96-2386-… → 4116db962386…)",
    };
  }
  return { origin: `${scheme}://${host}`, key, projectId };
}

export type ProbeVerdict =
  | { ok: true }
  | { ok: false; fatalReason: string };

/** Classify one ingest-probe HTTP status. Every non-2xx is fatal (see header). */
export function classifyProbeStatus(status: number): ProbeVerdict {
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 401 || status === 403 || status === 404) {
    return {
      ok: false,
      fatalReason: `the backend REJECTED the DSN (HTTP ${status}) — wrong key or project id; mint/copy the correct DSN`,
    };
  }
  return {
    ok: false,
    fatalReason: `the backend answered HTTP ${status} — error ingestion is not healthy`,
  };
}

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_ATTEMPTS = 2;

/** POST a minimal info-level envelope through the DSN and classify the answer.
 *  `fetchImpl` is injectable for tests. */
export async function probeIngest(
  dsn: ParsedDsn,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeVerdict> {
  const url = `${dsn.origin}/api/${dsn.projectId}/envelope/`;
  const eventId = "0".repeat(31) + "1"; // fixed benign id; GlitchTip dedups per event
  const envelope = [
    JSON.stringify({ event_id: eventId }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({
      event_id: eventId,
      message: "boot-observability-probe",
      level: "info",
      platform: "node",
    }),
  ].join("\n");
  let lastError = "";
  for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt++) {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/x-sentry-envelope",
          "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=char-boot-gate/1.0`,
        },
        body: envelope,
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      const verdict = classifyProbeStatus(res.status);
      // A rejected key never heals on retry; only retry the flaky class.
      if (verdict.ok || res.status === 401 || res.status === 403 || res.status === 404) {
        return verdict;
      }
      lastError = verdict.fatalReason;
    } catch (err) {
      lastError = `the backend is UNREACHABLE (${err instanceof Error ? err.message : String(err)})`;
    }
  }
  return { ok: false, fatalReason: lastError || "probe failed" };
}

const OPT_OUT_HINT =
  "Explicit opt-out (CI / emergency only): CHAR_ALLOW_NO_OBSERVABILITY=1. " +
  "Local dev recipe: bring up the local GlitchTip stack and set SENTRY_DSN in .env.local " +
  "(see .env.local.example — the key must be dash-less).";

/** The boot gate. Throws (refusing the boot) on any observability misconfig. */
export async function verifyObservabilityAtBoot(
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (truthyEnv(process.env.CHAR_ALLOW_NO_OBSERVABILITY)) {
    console.error(
      "[observability-gate] ⚠ CHAR_ALLOW_NO_OBSERVABILITY set — error reporting is OFF. " +
        "Every reportError/reportUpstream/alert is a silent no-op until a SENTRY_DSN is configured.",
    );
    return;
  }
  const raw = (process.env.SENTRY_DSN ?? "").trim();
  if (!raw) {
    throw new Error(
      `[observability-gate] SENTRY_DSN is REQUIRED but blank/missing — refusing to start. ${OPT_OUT_HINT}`,
    );
  }
  const parsed = parseDsn(raw);
  if ("error" in parsed) {
    throw new Error(
      `[observability-gate] SENTRY_DSN is invalid — refusing to start: ${parsed.error}. ${OPT_OUT_HINT}`,
    );
  }
  const verdict = await probeIngest(parsed, fetchImpl);
  if (!verdict.ok) {
    throw new Error(
      `[observability-gate] SENTRY_DSN probe failed — refusing to start: ${verdict.fatalReason}. ${OPT_OUT_HINT}`,
    );
  }
  console.log(
    `[observability-gate] ✓ error reporting live → ${parsed.origin} (project ${parsed.projectId})`,
  );
}

// ── Trace platform (Langfuse) gate ───────────────────────────────────────────
// Same fail-fast posture for the OTHER self-hosted observability backend. The
// Langfuse adapter (src/lib/prompts/platform.ts) has a deliberate never-throw
// contract, so with CHAR_PROMPT_PLATFORM=langfuse and wrong keys every trace
// write 401s into a silent reportError no-op forever — and platform selection
// is lazy, so even an INVALID platform value only throws at first use. Validity
// therefore gets proven at boot: presence of the trio, then a live authed probe
// of the cheapest read endpoint. Self-hosted → ANY failure blocks (owner call
// 2026-08-22, same as the DSN gate above). Inert unless the platform is
// explicitly langfuse; same CHAR_ALLOW_NO_OBSERVABILITY opt-out.

const LANGFUSE_TRIO = ["LANGFUSE_HOST", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"] as const;

/** Probe GET {host}/api/public/projects with the adapter's Basic auth. */
export async function probeLangfuse(
  host: string,
  publicKey: string,
  secretKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ProbeVerdict> {
  const auth = `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`;
  let lastError = "";
  for (let attempt = 1; attempt <= PROBE_ATTEMPTS; attempt++) {
    try {
      const res = await fetchImpl(`${host.replace(/\/+$/, "")}/api/public/projects`, {
        headers: { authorization: auth },
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      });
      if (res.status >= 200 && res.status < 300) return { ok: true };
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        // A rejected key never heals on retry.
        return {
          ok: false,
          fatalReason: `Langfuse REJECTED the keys (HTTP ${res.status}) — wrong LANGFUSE_PUBLIC_KEY/SECRET_KEY (or wrong host path)`,
        };
      }
      lastError = `the backend answered HTTP ${res.status} — trace platform not healthy`;
    } catch (err) {
      lastError = `the backend is UNREACHABLE (${err instanceof Error ? err.message : String(err)})`;
    }
  }
  return { ok: false, fatalReason: lastError || "probe failed" };
}

/** Boot gate for CHAR_PROMPT_PLATFORM. Throws (refusing the boot) when the
 *  platform is invalid, or is langfuse with missing/invalid/unreachable config. */
export async function verifyTracePlatformAtBoot(
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  // Mirrors resolvePlatformKind() (src/lib/prompts/platform.ts) — kept as a
  // plain env read so the gate never drags the prompts domain into boot.
  const kind = (process.env.CHAR_PROMPT_PLATFORM ?? "").trim().toLowerCase();
  if (kind === "" || kind === "fake") return; // platform off — gate inert
  if (truthyEnv(process.env.CHAR_ALLOW_NO_OBSERVABILITY)) {
    console.error(
      "[observability-gate] ⚠ CHAR_ALLOW_NO_OBSERVABILITY set — trace-platform validity UNVERIFIED.",
    );
    return;
  }
  if (kind !== "langfuse") {
    // resolvePlatformKind would throw this at FIRST USE; fail the boot instead.
    throw new Error(
      `[observability-gate] Invalid CHAR_PROMPT_PLATFORM="${kind}" — expected blank, "fake", or "langfuse". Refusing to start.`,
    );
  }
  const missing = LANGFUSE_TRIO.filter((k) => !(process.env[k] ?? "").trim());
  if (missing.length) {
    throw new Error(
      `[observability-gate] CHAR_PROMPT_PLATFORM=langfuse but ${missing.join(", ")} ` +
        "is blank/missing — the adapter would silently no-op every trace (and falsely certify erasure). Refusing to start.",
    );
  }
  const host = (process.env.LANGFUSE_HOST ?? "").trim();
  const verdict = await probeLangfuse(
    host,
    (process.env.LANGFUSE_PUBLIC_KEY ?? "").trim(),
    (process.env.LANGFUSE_SECRET_KEY ?? "").trim(),
    fetchImpl,
  );
  if (!verdict.ok) {
    throw new Error(
      `[observability-gate] Langfuse probe failed — refusing to start: ${verdict.fatalReason}. ` +
        "Fix LANGFUSE_HOST/keys, or set CHAR_PROMPT_PLATFORM=fake to run without tracing.",
    );
  }
  console.log(`[observability-gate] ✓ trace platform live → ${host} (langfuse)`);
}
