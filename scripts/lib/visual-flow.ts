// Throwaway FLOW users and their funding (docs/testing/visual-regression.md
// §4.3 "Flow users and funding"). The persistent fixtures (visual-rich, -empty,
// -admin) are READ-ONLY outside the seed: their balances and content are on
// screen in every baseline. A flow that sends, generates, builds or pays does it
// as a flow user instead:
//
//   const server = await startVisualServer({ stripeWebhookSecret: visualStripeWebhookSecret() });
//   const u = await createFlowUser("studio", { onboarded: true, balanceUsd: 5 });
//   … drive the flow as u (u.fetch / u.cookieHeader()) …
//   await deleteFlowUser("studio");
//
// Deterministic identity per tag (the name and handle are on screen), recreated
// from scratch on every createFlowUser. Two funding rails that credit the SAME
// amount, so an on-screen balance is identical either way:
//   • "stripe" — the real test-mode path: POST /api/billing/topups/intent, a real
//     confirm with pm_card_visa, and the credit lands ONLY through the signed
//     webhook delivered by `stripe listen`. Needs the server booted with
//     visualStripeWebhookSecret().
//   • "direct" — the wallet's own credit() in-process, for CI (no Stripe CLI).
//
// Relative imports only (loads under scripts/ts-register.mjs and Playwright alike).

import crypto from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import pg from "pg";

import { MICRO_PER_USD } from "../../src/lib/billing/usage-pricing.ts";
import { loadEnvFile } from "../test-support.ts";
import { wipeTestFootprint } from "./test-cleanup.mjs";
import {
  confirmTestPaymentIntent,
  startStripeListener,
  stripeCliReady,
  stripeListenSecret,
  warnOtherStripeListeners,
} from "./stripe-testmode.mjs";
import { isAvatarObjectName } from "./test-avatars.mjs";
import { VISUAL_BLOB_DIR, VISUAL_PORT, envLocal, visualDatabaseUrl } from "./visual-server.ts";

/** Every flow user's password. Throwaway accounts on the program's own DB. */
export const FLOW_PASSWORD = "VisualFlow!2026";
const FLOW_BIRTHDATE = "1990-03-21";
const FLOW_GENDER = "female";
// `visualflow` + tag must fit HANDLE_MAX (20) and HANDLE_RE ([a-z0-9_]).
const TAG_RE = /^[a-z0-9]{1,10}$/;
const FLOW_EMAIL_RE = /^visual-flow-[a-z0-9]{1,10}@local\.dev$/;
const CREDIT_WAIT_MS = 90_000;

export type FundRail = "stripe" | "direct";

export interface FlowUser {
  tag: string;
  userId: string;
  email: string;
  handle: string | null;
  name: string;
  password: string;
  base: string;
  /** Signed-in fetch against the visual server; carries the cookie jar. */
  fetch(pathname: string, init?: RequestInit): Promise<Response>;
  /** The jar as a Cookie header (for a Playwright context's cookies). */
  cookieHeader(): string;
}

export function flowIdentity(tag: string): { email: string; handle: string; name: string } {
  if (!TAG_RE.test(tag)) throw new Error(`visual-flow: tag must match ${TAG_RE} (got "${tag}")`);
  return {
    email: `visual-flow-${tag}@local.dev`,
    handle: `visualflow${tag}`,
    name: `Flow ${tag.charAt(0).toUpperCase()}${tag.slice(1)}`,
  };
}

function stripeKey(): string {
  return process.env.STRIPE_SECRET_KEY ?? envLocal().STRIPE_SECRET_KEY ?? "";
}

/** The rail fundUser uses when none is named: `VISUAL_FUND_RAIL` when set
 *  (the gate pins "direct" — CI has no Stripe CLI, and local and CI baselines
 *  must agree), else the real one whenever it can run. */
export function defaultFundRail(): FundRail {
  const forced = process.env.VISUAL_FUND_RAIL;
  if (forced === "stripe" || forced === "direct") return forced;
  if (forced) throw new Error(`visual-flow: VISUAL_FUND_RAIL must be "stripe" or "direct" (got "${forced}")`);
  return stripeCliReady(stripeKey()) ? "stripe" : "direct";
}

/** STRIPE_WEBHOOK_SECRET for startVisualServer when the stripe rail can run,
 *  else undefined (the direct rail needs no webhook). */
export function visualStripeWebhookSecret(): string | undefined {
  return defaultFundRail() === "stripe" ? stripeListenSecret(stripeKey()) : undefined;
}

async function withPool<T>(fn: (pool: pg.Pool) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: visualDatabaseUrl(), max: 2 });
  try {
    return await fn(pool);
  } finally {
    await pool.end();
  }
}

function signedClient(base: string): Pick<FlowUser, "fetch" | "cookieHeader"> {
  let cookie = "";
  return {
    cookieHeader: () => cookie,
    async fetch(pathname, init = {}) {
      const headers: Record<string, string> = {
        ...((init.headers as Record<string, string> | undefined) ?? {}),
        Cookie: cookie,
      };
      if (init.method && init.method !== "GET") headers["Origin"] = base;
      const res = await fetch(`${base}${pathname}`, { ...init, headers, redirect: init.redirect ?? "manual" });
      const set = res.headers.getSetCookie();
      if (set.length) {
        const jar = new Map(cookie ? cookie.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
        for (const c of set) {
          const first = c.split(";")[0] ?? "";
          jar.set(first.split("=")[0] ?? "", first);
        }
        cookie = [...jar.values()].join("; ");
      }
      return res;
    },
  };
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function expectOk(res: Response, what: string): Promise<void> {
  if (!res.ok) throw new Error(`visual-flow: ${what} failed: ${res.status} ${await res.text()}`);
}

/** Every row that can point at a character_card (FK or not). A card is the
 *  flow user's leftover only once none of these does. */
const CARD_REFS = `
  SELECT current_card_id FROM character_lineage
  UNION SELECT card_id FROM character_lineage_history
  UNION SELECT card_id FROM character_pointer
  UNION SELECT card_id FROM character_card_label
  UNION SELECT character_id FROM chat
  UNION SELECT character_id FROM chat_active
  UNION SELECT character_id FROM lorebook_character
  UNION SELECT card_id FROM published_character
  UNION SELECT card_id FROM published_character_version
  UNION SELECT character_card_id FROM published_chat
  UNION SELECT card_id FROM usage_event`;

/** Delete the tag's flow user and everything it owns (the ONE delete list),
 *  plus the cards and avatars it wrote. Those are content-addressed and shared
 *  (no user_id, so the wipe can't key on them, and account erasure keeps them
 *  by design): a creator build writes a fresh card per run, which piled up in
 *  char_visual. They go only once nothing else references them. */
export async function deleteFlowUser(tag: string): Promise<void> {
  const { email } = flowIdentity(tag);
  await withPool(async (pool) => {
    const owned = await pool.query<{ card_id: string; avatar_hash: string | null }>(
      `SELECT card_id, avatar_hash FROM character_card WHERE card_id IN (
         SELECT l.current_card_id FROM character_lineage l JOIN "user" u ON u.id = l.user_id WHERE u.email = $1
         UNION SELECT h.card_id FROM character_lineage_history h
           JOIN character_lineage l ON l.id = h.lineage_id JOIN "user" u ON u.id = l.user_id WHERE u.email = $1
         UNION SELECT p.card_id FROM character_pointer p JOIN "user" u ON u.id = p.user_id WHERE u.email = $1
         UNION SELECT c.character_id FROM chat c JOIN "user" u ON u.id = c.user_id WHERE u.email = $1)`,
      [email],
    );
    const { failures } = await wipeTestFootprint(pool, { emailLike: email, keepUsers: false });
    if (failures.length) throw new Error(`visual-flow: cleanup failed for ${failures.join(", ")}`);
    const cards = owned.rows.map((r) => r.card_id);
    const hashes = owned.rows.flatMap((r) => (r.avatar_hash ? [r.avatar_hash] : []));
    if (!cards.length) return;
    await pool.query(
      `DELETE FROM character_card WHERE card_id = ANY($1::text[])
         AND card_id NOT IN (SELECT r FROM (${CARD_REFS}) refs(r) WHERE r IS NOT NULL)`,
      [cards],
    );
    // Avatars are blob-store objects (avatarKey = `<hash>.avatar`, plus the
    // `<hash>.avatar<width>` WebP derivatives putAvatar writes, blobs.ts) in the
    // visual server's CHAR_BLOB_DIR; drop the ones no card still uses.
    const kept = await pool.query<{ avatar_hash: string }>(
      `SELECT DISTINCT avatar_hash FROM character_card WHERE avatar_hash = ANY($1::text[])`,
      [hashes],
    );
    const live = new Set(kept.rows.map((r) => r.avatar_hash));
    const dead = hashes.filter((h) => !live.has(h));
    if (!dead.length || !existsSync(VISUAL_BLOB_DIR)) return;
    for (const f of readdirSync(VISUAL_BLOB_DIR)) {
      if (dead.some((h) => f.startsWith(h)) && isAvatarObjectName(f)) rmSync(path.join(VISUAL_BLOB_DIR, f), { force: true });
    }
  });
}

export type PassFixture = "active" | "grace" | "lapsed" | "none";

const PASS_DAY_MS = 86_400_000;

/**
 * Put a FLOW user's Privacy pass in a state by writing the `privacy_pass` row
 * directly (replacing any earlier one): active = period_end now+20d, grace =
 * period_end now-1d with auto_renew (inside the 5-day grace), lapsed =
 * period_end now-10d with `lapsed_period_end` stamped, "none" = no row. The
 * row is keyed by user_id, so `deleteFlowUser` (wipeTestFootprint's
 * `privacy_pass` entry) removes it. Same refusal as fundUser: flow users only.
 */
export async function setPass(userId: string, state: PassFixture, opts: { autoRenew?: boolean } = {}): Promise<void> {
  await assertFlowUserId(userId);
  const now = Date.now();
  await withPool(async (pool) => {
    await pool.query(`DELETE FROM privacy_pass WHERE user_id = $1`, [userId]);
    if (state === "none") return;
    const periodEnd = now + (state === "active" ? 20 : state === "grace" ? -1 : -10) * PASS_DAY_MS;
    await pool.query(
      `INSERT INTO privacy_pass (user_id, period_start, period_end, auto_renew, price_micro, lapsed_period_end, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 5990000, $5, $6, $6)`,
      [userId, periodEnd - 30 * PASS_DAY_MS, periodEnd, opts.autoRenew ?? true, state === "lapsed" ? periodEnd : null, now],
    );
  });
}

/** Fixture shortcut: flip `"user"."twoFactorEnabled"` for a FLOW user. The pass
 *  route reads exactly this column (pass.ts `twoFactorEnabledFor`), never the
 *  `twoFactor` table, so no secret/backup-code row is needed to reach the buy path. */
export async function setTwoFactorFlag(userId: string, on: boolean): Promise<void> {
  await assertFlowUserId(userId);
  await withPool((pool) => pool.query(`UPDATE "user" SET "twoFactorEnabled" = $2 WHERE id = $1`, [userId, on]));
}

async function assertFlowUserId(userId: string): Promise<void> {
  const email = await withPool(async (pool) => {
    const r = await pool.query<{ email: string }>(`SELECT email FROM "user" WHERE id = $1`, [userId]);
    return r.rows[0]?.email;
  });
  if (!email || !FLOW_EMAIL_RE.test(email)) throw new Error(`visual-flow: refusing to touch ${email ?? userId} — only visual-flow-* users`);
}

async function signIn(base: string, email: string): Promise<Pick<FlowUser, "fetch" | "cookieHeader">> {
  const c = signedClient(base);
  await expectOk(await c.fetch("/api/auth/sign-in/email", post({ email, password: FLOW_PASSWORD })), `sign-in ${email}`);
  return c;
}

/**
 * A fresh throwaway user for one flow: deletes any previous copy, signs up
 * over HTTP, and (if asked) onboards through the real routes — demographics,
 * then the handle claim with the display name. `balanceUsd` funds it through
 * fundUser (same rail rules). `verified` marks the email confirmed (the
 * community's remix/comment/publish gate) and signs in again, because the
 * session cookie caches the user row for 5 minutes.
 */
export async function createFlowUser(
  tag: string,
  opts: { onboarded: boolean; verified?: boolean; balanceUsd?: number; rail?: FundRail; base?: string },
): Promise<FlowUser> {
  const { email, handle, name } = flowIdentity(tag);
  const base = opts.base ?? `http://localhost:${VISUAL_PORT}`;
  await deleteFlowUser(tag);

  let c = signedClient(base);
  await expectOk(await c.fetch("/api/auth/sign-up/email", post({ email, password: FLOW_PASSWORD, name })), `sign-up ${email}`);
  if (opts.onboarded) {
    await expectOk(await c.fetch("/api/onboarding", post({ birthdate: FLOW_BIRTHDATE, gender: FLOW_GENDER })), "onboarding");
    await expectOk(await c.fetch("/api/community/handle", post({ handle, displayName: name })), "handle claim");
  }
  const userId = await withPool(async (pool) => {
    const r = await pool.query<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [email]);
    return r.rows[0]?.id;
  });
  if (!userId) throw new Error(`visual-flow: no user row for ${email} after sign-up`);
  if (opts.verified) {
    await withPool((pool) => pool.query(`UPDATE "user" SET "emailVerified" = true WHERE id = $1`, [userId]));
    c = await signIn(base, email);
  }

  const user: FlowUser = { tag, userId, email, handle: opts.onboarded ? handle : null, name, password: FLOW_PASSWORD, base, ...c };
  if (opts.balanceUsd) await fundUser(userId, opts.balanceUsd, { rail: opts.rail, base });
  return user;
}

/**
 * Credit a FLOW user exactly `usd`. Refuses any account that is not a flow
 * user — the persistent fixtures are read-only outside the seed. Resolves once
 * the ledger row exists (for "stripe": once the webhook has delivered).
 */
export async function fundUser(
  userId: string,
  usd: number,
  opts: { rail?: FundRail; base?: string } = {},
): Promise<{ rail: FundRail; amountMicro: number; refId: string }> {
  const rail = opts.rail ?? defaultFundRail();
  const base = opts.base ?? `http://localhost:${VISUAL_PORT}`;
  const amountMicro = Math.round(usd * MICRO_PER_USD);
  if (!Number.isFinite(amountMicro) || amountMicro <= 0) throw new Error(`visual-flow: bad amount ${usd}`);

  const email = await withPool(async (pool) => {
    const r = await pool.query<{ email: string }>(`SELECT email FROM "user" WHERE id = $1`, [userId]);
    return r.rows[0]?.email;
  });
  if (!email || !FLOW_EMAIL_RE.test(email)) {
    throw new Error(`visual-flow: refusing to fund ${email ?? userId} — only visual-flow-* users are funded`);
  }

  if (rail === "direct") {
    // The wallet module builds its pool from DATABASE_URL at import, so pin it
    // to char_visual first — and refuse a caller that already points elsewhere.
    const url = visualDatabaseUrl();
    if (process.env.DATABASE_URL && process.env.DATABASE_URL !== url) {
      throw new Error("visual-flow: DATABASE_URL is not char_visual — refusing an in-process credit");
    }
    process.env.DATABASE_URL = url;
    loadEnvFile(".env.local"); // CHAR_SECRETS_KEY etc.; never clobbers a set key
    // `require`, not a dynamic `import()`: under Playwright's loader on Node 24
    // (module.registerHooks), a dynamic import of a CJS-formatted TS file is
    // resolved by the CJS shim, which never sees the `@/` alias hook — so
    // wallet.ts's `@/db/index` failed with "Cannot find module". Static imports
    // and require() go through Module._load, which the hook patches.
    const { credit } = createRequire(path.resolve("package.json"))(
      path.resolve("src/lib/billing/wallet.ts"),
    ) as typeof import("../../src/lib/billing/wallet.ts");
    const refId = `visual-direct-${crypto.randomUUID()}`;
    // The webhook's row shape (source, meta.kind), so the ledger renders
    // "Top-up" exactly as the stripe rail's row does. There is no
    // payment_topup row: /settings/billing's payments history differs.
    await credit({ userId, amountMicro, source: "stripe", refId, meta: { kind: "topup", rail: "direct" } });
    return { rail, amountMicro, refId };
  }

  const key = stripeKey();
  if (!stripeCliReady(key)) throw new Error("visual-flow: the stripe rail needs an sk_test_ key and the stripe CLI");
  const forwardTo = `${base}/api/billing/webhook/stripe`;
  warnOtherStripeListeners(forwardTo);
  const listener = startStripeListener({
    key,
    forwardTo,
    events: ["checkout.session.completed", "payment_intent.succeeded"],
  });
  try {
    await listener.ready;
    const c = await signIn(base, email);
    const res = await c.fetch("/api/billing/topups/intent", post({ amountUsd: usd, idempotencyKey: crypto.randomUUID() }));
    const body = (await res.json()) as { clientSecret?: unknown; error?: unknown };
    if (!res.ok || typeof body.clientSecret !== "string") {
      throw new Error(`visual-flow: top-up intent failed: ${res.status} ${JSON.stringify(body)}`);
    }
    const confirmed = await confirmTestPaymentIntent({ key, clientSecret: body.clientSecret, returnUrl: `${base}/settings/billing` });
    if (!confirmed.ok) throw new Error(`visual-flow: confirm failed: ${JSON.stringify(confirmed.body).slice(0, 300)}`);

    const refId = await withPool(async (pool) => {
      const deadline = Date.now() + CREDIT_WAIT_MS;
      while (Date.now() < deadline) {
        const r = await pool.query<{ ref_id: string; amount_micro: string }>(
          `SELECT ref_id, amount_micro FROM wallet_ledger
            WHERE user_id = $1 AND source = 'stripe' AND kind = 'credit' AND meta->>'paymentIntentId' = $2`,
          [userId, confirmed.paymentIntentId],
        );
        const row = r.rows[0];
        if (row) {
          if (Number(row.amount_micro) !== amountMicro) {
            throw new Error(`visual-flow: webhook credited ${row.amount_micro} µ, expected ${amountMicro}`);
          }
          return row.ref_id;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error(
        "visual-flow: no webhook credit within 90 s — was the server booted with visualStripeWebhookSecret()?",
      );
    });
    return { rail, amountMicro, refId };
  } finally {
    listener.stop();
  }
}
