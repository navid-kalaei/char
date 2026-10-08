// Shared helpers for the Postgres-backed integration tests.
//
// Call ensureDatabaseUrl() at the TOP of a test (before importing anything that
// pulls in pgPool) so the pool gets a connection string. wipeUsers() clears all
// per-user rows for the given test users across the app's tables.

import { readFileSync } from "fs";
import type { UploadContext, UploadRoute } from "../src/lib/images/upload-context.ts";

/**
 * Load every `KEY=value` from a dotenv file into `process.env`, never clobbering
 * a value already in the ambient environment. Missing file → no-op.
 *
 * A dozen probes/suites each hand-rolled this same loop; the copies drifted on
 * quote-stripping and none of them handled a non-matching line, so a malformed
 * file wrote `process.env[undefined]`. One loader now owns it.
 */
export function loadEnvFile(path: string): void {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return; // no such dotenv file
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/i.exec(line);
    const key = m?.[1];
    if (!key || process.env[key] !== undefined) continue;
    process.env[key] = (m[2] ?? "").trim().replace(/^["']|["']$/g, "");
  }
}

/**
 * Load DATABASE_URL — plus the secret-box keys — from .env.local if not already
 * in the environment. Deliberately narrow — a suite must not pick up unrelated
 * .env.local keys (provider API keys, CHAR_FAKE_* seams) as a side effect of
 * finding the DB. The secret-box keys ARE part of "the DB": catalog credentials
 * and BYOK secrets are encrypted at rest, so a dev database with
 * managedInferenceEnabled=true (any billing-tests admin run sets it) makes
 * `readEffectiveSettings` decrypt on read — without the key, every suite that
 * touches settings throws "needs CHAR_SECRETS_KEY or BETTER_AUTH_SECRET".
 */
export function ensureDatabaseUrl(): void {
  const env = readFileOr("", ".env.local");
  for (const key of ["DATABASE_URL", "CHAR_SECRETS_KEY", "BETTER_AUTH_SECRET"]) {
    if (process.env[key]) continue;
    const m = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`, "m").exec(env);
    if (m?.[1]) process.env[key] = m[1].trim().replace(/^["']|["']$/g, "");
  }
}

/** Base64 of the 32 ASCII bytes "char-ci-quarantine-key-not-real!" — the
 *  evidence key every CI/test environment uses. NOT a secret, on purpose:
 *  scripts/check-env.mjs refuses this exact value under CHAR_ENV=staging|production. */
export const TEST_QUARANTINE_KEY = "Y2hhci1jaS1xdWFyYW50aW5lLWtleS1ub3QtcmVhbCE=";

/**
 * Declare this test process's moderation posture (src/lib/moderation-config.ts).
 *
 * Every moderation setting is MANDATORY — unset or unrecognised throws, by
 * design, so nothing ever runs against a posture nobody typed. A booted suite
 * inherits `.env.local`; an IN-PROCESS suite gets nothing (ensureDatabaseUrl is
 * deliberately narrow), so it states its own here, at the top, before importing
 * anything that screens.
 *
 * Defaults mirror the product's shipping posture (all three screens on). Pass
 * overrides for a suite that exercises the off path — and pass a VALUE, never
 * `delete process.env.X`, which is now a throw rather than "the default".
 */
export function setTestModerationConfig(overrides: ModerationOverrides = {}): void {
  Object.assign(process.env, testModerationEnv(overrides));
}

type ModerationOverrides = {
  publishScreen?: "on" | "off";
  imageScreen?: "on" | "off";
  cardScreen?: "on" | "off";
  csamScreen?: "on" | "off";
  policy?: string;
  chatChunks?: number;
};

/** The same posture as a plain env map — for a BOOTED server's child env
 *  (scripts/lib/visual-server.ts), where mutating process.env is the wrong tool. */
export function testModerationEnv(overrides: ModerationOverrides = {}): Record<string, string> {
  return {
    CHAR_PUBLISH_SCREEN: overrides.publishScreen ?? "on",
    CHAR_IMAGE_SCREEN: overrides.imageScreen ?? "on",
    CHAR_CARD_SCREEN: overrides.cardScreen ?? "on",
    CHAR_CSAM_SCREEN: overrides.csamScreen ?? "on",
    // The screen's provider: the fake (magic-marker) adapter, never a vendor.
    CHAR_CSAM_PROVIDER: "fake",
    // The public CI evidence key (check:env refuses it in staging/production).
    CHAR_QUARANTINE_KEY: TEST_QUARANTINE_KEY,
    CHAR_MODERATION_POLICY: overrides.policy ?? "config/moderation-policy.yaml",
    CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS: String(overrides.chatChunks ?? 12),
  };
}

function readFileOr(fallback: string, path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return fallback;
  }
}

import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

interface MinimalPool {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/**
 * Delete all rows for the given test users across the app's tables — including
 * the side-effect tables (notifications, usage/analytics events, wallet rows,
 * rate hits, views, reactions) the old hand-rolled list missed. Delegates to
 * the ONE cleanup in scripts/lib/test-cleanup.mjs; keeps this signature so the
 * ~35 existing suites upgrade without an edit. `keepUsers` stays true here:
 * suites that manage their own `user` rows keep doing so.
 */
export async function wipeUsers(pool: MinimalPool, userIds: string[]): Promise<void> {
  await wipeTestFootprint(pool, { ids: userIds, keepUsers: true });
}

/** A synthetic upload request context for in-process suites (the routes build
 *  the real one from the request via `uploadContext(req, door)`). The IP is a
 *  documentation address (RFC 5737) so a suite's quarantine rows are
 *  recognisable. */
export const TEST_UPLOAD_IP = "203.0.113.50";
export function testUploadContext(route: UploadRoute = "persona_avatar"): UploadContext {
  return {
    route,
    ip: TEST_UPLOAD_IP,
    userAgent: "char-test-suite",
    headers: new Headers(),
    filename: null,
    mime: null,
    sourceUrl: null,
  };
}
