import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// ── Env-contract drift guards (fragility sweep 2026-07-19 #1/#2/#19) ──────────
// docker-compose.prod.yml passes env to the app container via an EXPLICIT
// `environment:` map (no env_file) — an unlisted runtime var is silently dropped,
// so the operator's documented override does nothing while `check:env` validates
// the FILE and reports green. These guards close both halves of that class:
//   1. compose-forwarding — every documented var the app actually reads must be
//      wired: `environment:` for runtime vars, compose build arg + Dockerfile ARG
//      for NEXT_PUBLIC_* (build-time inlined).
//   2. no-mystery-vars — every `process.env` read under src/ must be documented
//      in .env.production.example (or explicitly allowlisted below with a reason).

// vitest runs from the repo root (import.meta.url is an http URL under the jsdom
// environment, so it can't anchor fs reads here).
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

// Vars documented for operators: any `NAME=` assignment in the example — active,
// or commented (`# NAME=…` is the file's convention for optional/dangerous knobs).
const documented = new Set(
  [...read(".env.production.example").matchAll(/^\s*#?\s*([A-Z0-9_]+)=/gm)].map((m) => m[1] ?? "")
);

// Every process.env.<NAME> read in src/ product code (tests excluded), with
// comment lines stripped — env-flags.ts spells out anti-patterns in prose.
function srcEnvReads(): Set<string> {
  const reads = new Set<string>();
  for (const entry of readdirSync(join(process.cwd(), "src"), { recursive: true })) {
    const rel = String(entry);
    if (!/\.(ts|tsx)$/.test(rel) || /\.test\.(ts|tsx)$/.test(rel)) continue;
    const code = read(`src/${rel}`)
      .split("\n")
      .filter((line) => {
        const t = line.trimStart();
        return !t.startsWith("//") && !t.startsWith("*");
      })
      .join("\n");
    for (const m of code.matchAll(/process\.env\.([A-Z0-9_]+)/g)) reads.add(m[1] ?? "");
  }
  return reads;
}

// The char service's `environment:` keys and `build.args:` keys. A deliberate
// line parser (not a YAML lib — js-yaml ships no types and this needs no deps):
// both maps hold only flat ALL_CAPS keys, and section headers scope them.
function parseCharService(): { env: Set<string>; args: Set<string> } {
  const env = new Set<string>();
  const args = new Set<string>();
  let inChar = false;
  let section: "environment" | "args" | null = null;
  for (const line of read("docker-compose.prod.yml").split("\n")) {
    if (/^ {2}char:\s*$/.test(line)) {
      inChar = true;
      continue;
    }
    if (inChar && /^ {0,2}\S/.test(line)) {
      inChar = false; // next service / top-level key ends the char block
      section = null;
    }
    if (!inChar) continue;
    if (/^ {4}environment:\s*$/.test(line)) {
      section = "environment";
      continue;
    }
    if (/^ {6}args:\s*$/.test(line)) {
      section = "args";
      continue;
    }
    const key = line.match(/^\s+([A-Z0-9_]+):/)?.[1];
    if (key == null) {
      // Any other lower-case mapping key (volumes:, container_name:, …) closes
      // the current section; comments and blank lines don't.
      if (/^\s*[a-z]/.test(line)) section = null;
      continue;
    }
    if (section === "environment") env.add(key);
    else if (section === "args") args.add(key);
  }
  return { env, args };
}

const dockerfileArgs = new Set(
  [...read("Dockerfile").matchAll(/^ARG\s+([A-Z0-9_]+)/gm)].map((m) => m[1] ?? "")
);

// Dev/emergency escape hatches: documented in the example's ⚠ blocks but
// DELIBERATELY absent from the compose environment map — flipping one in prod
// must take an explicit compose edit, not a forgotten .env.production line.
const NOT_FORWARDED = new Set([
  "AUTH_DISABLE_RATELIMIT",
  "CHAR_MIGRATE_NONFATAL",
  "CHAR_ALLOW_UNRESERVED_REASONING",
  "CHAR_PROMPT_INSPECTOR",
  "CHAR_ALLOW_NO_OBSERVABILITY", // observability boot gate opt-out — CI/emergency only
  "CHAR_BLOB_DIR", // dev-only local image-store root (visual-regression); check:env refuses it in prod
  "CHAR_ALLOW_PRIVATE_BYOK", // dev-only BYOK SSRF escape hatch (local Ollama); check:env refuses it in staging/prod
]);

// Reads that are legitimately undocumented in .env.production.example.
const READ_ALLOWLIST = new Set([
  "NODE_ENV", // framework-set; the compose file hardcodes production
  "NEXT_RUNTIME", // framework-set (nodejs vs edge)
  "DATABASE_URL", // assembled inside docker-compose.prod.yml from POSTGRES_PASSWORD
  "DRIZZLE_MIGRATIONS_DIR", // migrator-image knob (src/db/migrate.ts), never an app-container var
  "GIT_SHA", // build-injected (Dockerfile ARG→ENV via deploy.sh), never operator-set; /api/health version stamp
]);

// NODE_ENV-contained test seams: readable only behind the CHAR_FAKE_INFERENCE /
// CHAR_FAKE_EXTRACTION guards (both `NODE_ENV !== "production"`), and check:env
// refuses every one of them in a prod env file.
const isContainedSeam = (name: string) => name.startsWith("CHAR_FAKE_");

describe("env contract: compose forwarding", () => {
  const { env, args } = parseCharService();
  const reads = srcEnvReads();

  it("parses the compose file (canaries — a reformat must fail loudly, not pass silently)", () => {
    expect(env.has("DATABASE_URL")).toBe(true);
    expect(args.has("NEXT_PUBLIC_TURNSTILE_SITE_KEY")).toBe(true);
    expect(dockerfileArgs.has("NEXT_PUBLIC_TURNSTILE_SITE_KEY")).toBe(true);
  });

  it("forwards every documented runtime var the app reads in the char environment: block", () => {
    const missing = [...reads]
      .filter(
        (v) =>
          documented.has(v) &&
          !v.startsWith("NEXT_PUBLIC_") &&
          !NOT_FORWARDED.has(v) &&
          !isContainedSeam(v) &&
          !READ_ALLOWLIST.has(v) &&
          !env.has(v)
      )
      .sort();
    expect(
      missing,
      `documented runtime vars the app reads but docker-compose.prod.yml never forwards ` +
        `(add to the char service environment: block, or to NOT_FORWARDED with a reason): ${missing.join(", ")}`
    ).toEqual([]);
  });

  it("wires every documented NEXT_PUBLIC_ var the client reads as Dockerfile ARG + compose build arg", () => {
    const missing = [...reads]
      .filter(
        (v) => v.startsWith("NEXT_PUBLIC_") && documented.has(v) && (!args.has(v) || !dockerfileArgs.has(v))
      )
      .sort();
    expect(
      missing,
      `NEXT_PUBLIC_ vars read in src/ but not wired through the build ` +
        `(each needs BOTH a Dockerfile ARG+ENV pair and a compose build arg, or it's empty in prod): ${missing.join(", ")}`
    ).toEqual([]);
  });
});

describe("env contract: no mystery configuration", () => {
  it("every process.env read under src/ is documented in .env.production.example", () => {
    const mystery = [...srcEnvReads()]
      .filter((v) => !documented.has(v) && !READ_ALLOWLIST.has(v) && !isContainedSeam(v))
      .sort();
    expect(
      mystery,
      `env vars the app reads but no operator can discover — document each in ` +
        `.env.production.example (+ scripts/check-env.mjs where safety-relevant), ` +
        `or allowlist it here with a reason: ${mystery.join(", ")}`
    ).toEqual([]);
  });
});
