// Live GlitchTip preflight — proves the error backend actually WORKS before a
// deploy ships. check-env.mjs proves the STRING is a well-formed DSN; this
// proves the chain: the ingest endpoint accepts a real canary event, the async
// worker actually STORES it (a 200 from ingest only proves acceptance —
// ingestion is redis+worker async, ~40 s observed locally), and the project has
// at least one alert rule so a stored event NOTIFIES someone.
//
// Failure semantics — deliberately STRICTER than discord-preflight (owner call
// 2026-08-22): the error backend is a hard availability dependency, because the
// boot gate (src/lib/observability-gate.ts) refuses to start without it. So an
// UNREACHABLE backend blocks the deploy too — shipping would produce containers
// that refuse to boot anyway. Everything here exits 1 on failure.
//
// Deep verification needs GLITCHTIP_API_TOKEN (GlitchTip → Profile → Auth
// Tokens; check-env REQUIRES it for CHAR_ENV staging/production). Without a
// token (dev files) the ingest-accept half still runs and deep is skipped.
//
// Host mapping: prod/staging DSNs use the docker-internal origin
// (glitchtip-web:8080 / host.docker.internal), which this host-side script
// can't resolve — those probe via 127.0.0.1:${GLITCHTIP_HOST_PORT:-8000}
// instead. The BOOT gate probes the DSN as-is from inside the container, so
// the internal origin itself is still verified end-to-end at startup.
//
// Usage: node scripts/glitchtip-preflight.mjs [envfile]  (default
// .env.production; *.enc decrypted via sops). Run by deploy.sh step 2/8.

import { randomUUID } from "node:crypto";
import { readEnvFile } from "./lib/env-file.mjs";

const path = process.argv[2] ?? ".env.production";
const sha = process.env.GIT_SHA ?? "unknown";

let env;
try {
  env = readEnvFile(path);
} catch (e) {
  console.error(`✗ cannot read/decrypt ${path}: ${e.message}`);
  process.exit(1);
}

let failed = false;
const OK = (m) => console.log(`  ✓ ${m}`);
const WARN = (m) => console.log(`  ⚠ ${m}`);
const FAIL = (m) => {
  failed = true;
  console.log(`  ✗ ${m}`);
};

const charEnv = env.CHAR_ENV ?? "";
console.log(`\nGlitchTip preflight — ${path} (CHAR_ENV=${charEnv || "unset"})`);

// Same shape rules as src/lib/observability-gate.ts / check-env.mjs — keep the
// three in agreement. Key must be \w+ (the dashed-GlitchTip-UUID gotcha).
const DSN_RE = /^(https?):\/\/([^@/\s]+)@([^/\s]+)\/(\d+)$/;

function parseDsn(dsn) {
  const m = dsn.match(DSN_RE);
  if (!m) return null;
  const [, scheme, key, host, projectId] = m;
  if (!/^\w+$/.test(key)) return null;
  return { scheme, key, host, projectId };
}

/** The origin this HOST-side script probes for a DSN — docker-internal hosts
 *  are rewritten so the host can reach them:
 *    glitchtip-web[:8080]        → 127.0.0.1:${GLITCHTIP_HOST_PORT:-8000}
 *                                  (container-internal; only the published port
 *                                  exists on the host)
 *    host.docker.internal[:port] → 127.0.0.1:<same port> (that IS the host) */
function probeOrigin(dsn) {
  const bare = dsn.host.replace(/:\d+$/, "");
  if (bare === "glitchtip-web") {
    return `http://127.0.0.1:${env.GLITCHTIP_HOST_PORT || "8000"}`;
  }
  if (bare === "host.docker.internal") {
    return `http://${dsn.host.replace(bare, "127.0.0.1")}`;
  }
  return `${dsn.scheme}://${dsn.host}`;
}

async function sendCanary(label, dsn) {
  const eventId = randomUUID().replace(/-/g, "");
  const origin = probeOrigin(dsn);
  const envelope = [
    JSON.stringify({ event_id: eventId }),
    JSON.stringify({ type: "event" }),
    JSON.stringify({
      event_id: eventId,
      message: `🚀 [${charEnv || "dev"}] deploy preflight — error backend is live (${sha})`,
      level: "info",
      platform: "node",
      tags: { scope: "glitchtip-preflight" },
    }),
  ].join("\n");
  let res;
  try {
    res = await fetch(`${origin}/api/${dsn.projectId}/envelope/`, {
      method: "POST",
      headers: {
        "content-type": "application/x-sentry-envelope",
        "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=glitchtip-preflight/1.0`,
      },
      body: envelope,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    FAIL(`${label}: backend UNREACHABLE at ${origin} (${e.message}) — the boot gate would refuse to start; deploy blocked`);
    return null;
  }
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    FAIL(`${label}: backend REJECTED the DSN (HTTP ${res.status}) — wrong key or project id`);
    return null;
  }
  if (!res.ok) {
    FAIL(`${label}: backend answered HTTP ${res.status} — ingestion is not healthy`);
    return null;
  }
  OK(`${label}: ingest accepted the canary (HTTP ${res.status}, event ${eventId})`);
  return { eventId, origin };
}

// ── 1. Server DSN (required — check-env already errors when blank) ───────────
const serverRaw = env.SENTRY_DSN ?? "";
let canary = null;
let serverDsn = null;
if (!serverRaw) {
  FAIL("SENTRY_DSN not set — nothing to verify (check:env blocks this too)");
} else {
  serverDsn = parseDsn(serverRaw);
  if (!serverDsn) {
    FAIL("SENTRY_DSN is malformed (or its key has dashes — GlitchTip keys must be dash-less)");
  } else {
    canary = await sendCanary("SENTRY_DSN", serverDsn);
  }
}

// ── 2. Browser DSN (optional; ingest-accept only) ────────────────────────────
const publicRaw = env.NEXT_PUBLIC_SENTRY_DSN ?? "";
if (publicRaw) {
  const dsn = parseDsn(publicRaw);
  if (!dsn) FAIL("NEXT_PUBLIC_SENTRY_DSN is malformed (or its key has dashes)");
  else await sendCanary("NEXT_PUBLIC_SENTRY_DSN", dsn);
}

// ── 3. Deep verification (GLITCHTIP_API_TOKEN): stored + alert rule ──────────
const token = env.GLITCHTIP_API_TOKEN ?? "";
const isDeployTarget = charEnv === "staging" || charEnv === "production";

async function api(pathname) {
  const res = await fetch(`${canary.origin}${pathname}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  return res;
}

if (canary && token) {
  // Resolve the DSN's numeric project id → org/project slugs (the event and
  // alert APIs are slug-addressed).
  let slugs = null;
  try {
    const res = await api("/api/0/projects/");
    if (res.status === 401 || res.status === 403) {
      FAIL(`GLITCHTIP_API_TOKEN was REJECTED (HTTP ${res.status}) — revoked or mistyped`);
    } else if (!res.ok) {
      FAIL(`project lookup answered HTTP ${res.status}`);
    } else {
      const projects = await res.json();
      const hit = Array.isArray(projects)
        ? projects.find((p) => String(p?.id) === serverDsn.projectId)
        : null;
      if (!hit?.slug || !hit?.organization?.slug) {
        FAIL(`no project with id ${serverDsn.projectId} is visible to this token — wrong org or wrong DSN`);
      } else {
        slugs = { org: hit.organization.slug, project: hit.slug };
        OK(`token valid; project ${serverDsn.projectId} = ${slugs.org}/${slugs.project}`);
      }
    }
  } catch (e) {
    FAIL(`project lookup failed (${e.message})`);
  }

  if (slugs) {
    // Poll until the canary is STORED (async worker; ~40 s observed locally).
    const deadline = Date.now() + 90_000;
    let stored = false;
    process.stdout.write("  … waiting for the canary event to be stored (async ingestion)");
    while (Date.now() < deadline) {
      try {
        const res = await api(
          `/api/0/projects/${slugs.org}/${slugs.project}/events/${canary.eventId}/`,
        );
        if (res.ok) {
          stored = true;
          break;
        }
      } catch {
        /* transient; keep polling until the deadline */
      }
      await new Promise((r) => setTimeout(r, 5_000));
      process.stdout.write(".");
    }
    console.log("");
    if (stored) OK("canary event is STORED — the async ingestion worker is alive");
    else
      FAIL(
        "canary was ACCEPTED but never STORED within 90 s — the GlitchTip worker/redis is down: events would vanish silently",
      );

    // ≥1 alert rule, or stored events notify nobody. An unexpected API shape
    // (endpoint moved) is a WARN, not a FAIL — we can't prove misconfig then.
    try {
      const res = await api(`/api/0/projects/${slugs.org}/${slugs.project}/alerts/`);
      if (res.ok) {
        const rules = await res.json();
        if (Array.isArray(rules) && rules.length > 0)
          OK(`${rules.length} alert rule(s) configured — stored events notify`);
        else
          FAIL(
            "project has ZERO alert rules — events are stored but NOBODY is notified (GlitchTip → project → Alerts)",
          );
      } else {
        WARN(`alert-rule check answered HTTP ${res.status} — cannot verify notification rules`);
      }
    } catch (e) {
      WARN(`alert-rule check failed (${e.message}) — cannot verify notification rules`);
    }
  }
} else if (canary && !token) {
  if (isDeployTarget)
    FAIL("GLITCHTIP_API_TOKEN missing — deep verification (stored + alert rule) is REQUIRED for a deploy target");
  else
    WARN("GLITCHTIP_API_TOKEN not set — skipped deep verification (stored-event + alert-rule checks)");
}

if (failed) {
  console.log("\n✗ GlitchTip preflight FAILED — the boot gate would refuse these containers; fix the error backend first");
  process.exit(1);
}
console.log("\n✓ GlitchTip preflight passed");
