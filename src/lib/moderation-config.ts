// The moderation posture is CONFIGURATION, and configuration that defaults is
// configuration nobody typed (owner rule, 2026-09-19). Every setting that
// decides whether content is screened is MANDATORY in every environment: unset,
// blank, or an unrecognised value refuses the boot instead of resolving to a
// default.
//
// The bug class this closes: `CHAR_IMAGE_SCREEN` used to default OFF, so a
// forgotten var and a deliberate "off" were the same state — staging ran for
// months with the apparent-minor block disarmed and nothing said so. The other
// two defaulted ON, which is the safe direction but equally untyped: prod's env
// file contained none of the three keys.
//
// Strictness, deliberately narrower than env-flags.ts: `truthyEnv` treats every
// unrecognised string as TRUE (so `CHAR_IMAGE_SCREEN=onn` reads ON) and blank as
// FALSE. Here only the eight house tokens parse — the same sets check-env.mjs
// mirrors — and everything else throws. On the inputs it accepts it never
// disagrees with truthyEnv/disabledEnv; it only refuses more.
//
// Each reader takes its `process.env.X` read as a LITERAL (never
// `process.env[name]`): src/lib/env-contract.test.ts discovers configuration by
// scanning source for that literal, and a table-driven lookup would make these
// vars invisible to the compose-forwarding and no-mystery-config guards.

import path from "path";
import { evidenceKeyProblems } from "@/lib/crypto/evidence-box";
import { csamProviderConfigProblems, csamProviderName } from "@/lib/images/csam-provider";

/** The six settings, for check-env.mjs, the docs and the boot report. Names
 *  only — every actual read below is a literal (see the header). */
export const MODERATION_ENV_VARS = [
  "CHAR_PUBLISH_SCREEN",
  "CHAR_IMAGE_SCREEN",
  "CHAR_CARD_SCREEN",
  "CHAR_CSAM_SCREEN",
  "CHAR_MODERATION_POLICY",
  "CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS",
] as const;

/** Renamed 2026-09-19 (CHAR_IMPORT_MODERATION → CHAR_CARD_SCREEN, so all three
 *  screens read CHAR_*_SCREEN). A leftover key must not be silently ignored —
 *  the whole point of the rule is that a moderation setting is never implied. */
const RETIRED_ENV_VARS: ReadonlyArray<readonly [string, string]> = [
  ["CHAR_IMPORT_MODERATION", "CHAR_CARD_SCREEN"],
];

// The house token sets: env-flags.ts's off-tokens, check-env.mjs's OFF_TOKENS,
// and the affirmatives env-flags.test.ts pins. One source, three mirrors.
const ON_TOKENS: ReadonlySet<string> = new Set(["on", "1", "true", "yes"]);
const OFF_TOKENS: ReadonlySet<string> = new Set(["off", "0", "false", "no"]);

const HINT =
  "Every moderation setting is mandatory and has no default — set it explicitly " +
  "in this environment's env file (.env.local / .env.production / the CI job env).";

function missing(name: string): Error {
  return new Error(`[moderation-config] ${name} is REQUIRED but blank/missing. ${HINT}`);
}

/** Strict boolean: exactly on/1/true/yes or off/0/false/no, case-insensitive. */
function requireBool(name: string, raw: string | undefined): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "") throw missing(name);
  if (ON_TOKENS.has(v)) return true;
  if (OFF_TOKENS.has(v)) return false;
  throw new Error(
    `[moderation-config] ${name} has an invalid value "${v}" — expected one of ` +
      `on/1/true/yes or off/0/false/no. ${HINT}`,
  );
}

/** Strict positive integer (a float or a NaN-producing string is a typo, not a
 *  value to silently floor — numEnv's fallback is exactly what this replaces). */
function requireInt(name: string, raw: string | undefined, min: number): number {
  const v = (raw ?? "").trim();
  if (v === "") throw missing(name);
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) {
    throw new Error(
      `[moderation-config] ${name} has an invalid value "${v}" — expected a whole ` +
        `number >= ${min}. ${HINT}`,
    );
  }
  return n;
}

/** Strict path. A relative value resolves against cwd — the same resolution the
 *  old built-in default used, so one value works in dev and in the container. */
function requirePath(name: string, raw: string | undefined): string {
  const v = (raw ?? "").trim();
  if (v === "") throw missing(name);
  return path.isAbsolute(v) ? v : path.join(process.cwd(), v);
}

// ── The six readers ──────────────────────────────────────────────────────────
// Read per call, never cached: an operator flip takes effect on the next
// request, and one booted test server can drive both states.

/** §10.1 publish screen — text (+ the avatar) becoming logged-out-reachable. */
export function publishScreenEnabled(): boolean {
  return requireBool("CHAR_PUBLISH_SCREEN", process.env.CHAR_PUBLISH_SCREEN);
}

/** Generation-time image screen — the apparent-minor block. */
export function imageScreenEnabled(): boolean {
  return requireBool("CHAR_IMAGE_SCREEN", process.env.CHAR_IMAGE_SCREEN);
}

/** Card-import screen (was CHAR_IMPORT_MODERATION). */
export function cardScreenEnabled(): boolean {
  return requireBool("CHAR_CARD_SCREEN", process.env.CHAR_CARD_SCREEN);
}

/** Upload-time CSAM hash screen (L19) — every user-uploaded image, after the
 *  re-encode (`lib/images/csam-screen.ts`). The provider it calls is its own
 *  mandatory setting when this is on (`CHAR_CSAM_PROVIDER`, csam-provider.ts). */
export function csamScreenEnabled(): boolean {
  return requireBool("CHAR_CSAM_SCREEN", process.env.CHAR_CSAM_SCREEN);
}

/** The hard-block category file both text screens inject. */
export function moderationPolicyPath(): string {
  return requirePath("CHAR_MODERATION_POLICY", process.env.CHAR_MODERATION_POLICY);
}

/** Chat-publish screen budget: how many chunks one publish may screen. */
export function chatPublishMaxScreenChunks(): number {
  return requireInt(
    "CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS",
    process.env.CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS,
    1,
  );
}

// ── The boot gate ────────────────────────────────────────────────────────────

/** Collect EVERY problem before throwing: a half-configured environment should
 *  cost one boot to diagnose, not five. Exported for the vitest suite. */
export function collectModerationConfigProblems(): string[] {
  const problems: string[] = [];
  for (const [old, replacement] of RETIRED_ENV_VARS) {
    if ((process.env[old] ?? "").trim() !== "") {
      problems.push(`${old} was renamed to ${replacement} — remove the old key and set the new one.`);
    }
  }
  const readers: Array<() => unknown> = [
    publishScreenEnabled,
    imageScreenEnabled,
    cardScreenEnabled,
    csamScreenEnabled,
    moderationPolicyPath,
    chatPublishMaxScreenChunks,
  ];
  for (const read of readers) {
    try {
      read();
    } catch (err) {
      problems.push(err instanceof Error ? err.message.replace("[moderation-config] ", "") : String(err));
    }
  }
  // An armed CSAM screen with no usable provider would reject EVERY upload at
  // runtime (fail-closed) — refuse the boot instead, naming the var.
  if (problems.length === 0 && csamScreenEnabled()) {
    problems.push(...csamProviderConfigProblems(), ...evidenceKeyProblems());
  }
  return problems;
}

/**
 * The boot gate. Throws (refusing the boot) when any moderation setting is
 * missing, unparseable, or points at a policy file that can't be loaded.
 *
 * It also makes a DISARMED screen loud. With a screen off the rows it writes
 * (`screen_verdict='allow'`) are indistinguishable from screened ones, so an
 * off switch that logs nothing is invisible forever — one console.error per off
 * screen plus a Sentry breadcrumb is the whole audit trail there is.
 */
export async function verifyModerationConfigAtBoot(): Promise<void> {
  const problems = collectModerationConfigProblems();
  if (problems.length > 0) {
    throw new Error(
      `[moderation-config] refusing to start — ${problems.length} problem(s):\n` +
        problems.map((p) => `  • ${p}`).join("\n"),
    );
  }

  // Load the policy HERE so a missing/malformed/EMPTY category list is a refused
  // boot rather than a fail-closed surprise at the first import or publish.
  // Dynamic import on purpose: the loader reads OUR path, so a static import
  // would make this module and moderation-policy.ts a cycle.
  const { loadModerationPolicy, __resetModerationPolicyCache } = await import(
    "@/lib/prompts/moderation-policy"
  );
  // Validate the CONFIGURED path, not whatever a previous load memoized — at a
  // real boot the cache is cold and this is a no-op, but a warm cache would
  // otherwise let the gate pass on a path it never opened.
  __resetModerationPolicyCache();
  loadModerationPolicy();

  const posture = {
    publish: publishScreenEnabled(),
    image: imageScreenEnabled(),
    card: cardScreenEnabled(),
    csam: csamScreenEnabled(),
  };
  console.log(
    `[moderation-config] ✓ publish_screen ${posture.publish ? "ON" : "OFF"} · ` +
      `image_screen ${posture.image ? "ON" : "OFF"} · card_screen ${posture.card ? "ON" : "OFF"} · ` +
      `csam_screen ${posture.csam ? `ON (${csamProviderName()})` : "OFF"} · ` +
      `policy ${moderationPolicyPath()} · chat budget ${chatPublishMaxScreenChunks()} chunks`,
  );

  const off = [
    posture.publish ? null : ["CHAR_PUBLISH_SCREEN", "personas, characters and chats publish UNSCREENED and unflagged"],
    posture.image ? null : ["CHAR_IMAGE_SCREEN", "the apparent-minor block is DISARMED; every image is stamped explicit=true"],
    posture.card ? null : ["CHAR_CARD_SCREEN", "imported card text is NOT screened"],
    posture.csam ? null : ["CHAR_CSAM_SCREEN", "uploaded images are NOT checked against the CSAM hash database"],
  ].filter((x): x is [string, string] => x !== null);
  if (off.length === 0) return;

  const { reportError } = await import("@/lib/report-error");
  for (const [name, consequence] of off) {
    console.error(`[moderation-config] ⚠ ${name}=off — ${consequence}.`);
    reportError(
      "moderation.screen-disabled",
      new Error(`${name} is off — ${consequence}`),
      { var: name },
      "warning",
    );
  }
}
