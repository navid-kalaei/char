// Visual-regression fixture accounts (docs/testing/visual-regression.md §4.3).
//
//   npm run seed:visual              # create what's missing; a re-run converges
//                                    # what a crawl/flow mutated (converge())
//   npm run seed:visual -- --reset   # wipe the fixtures' content and rebuild it
//
// Three PERSISTENT dev accounts whose content never moves, so every screenshot
// run sees the same pixels:
//
//   visual-rich   — onboarded, content on every surface, published work, a
//                   wallet with a balance. The public surfaces (/, /c, /s, /p,
//                   /i, /t, /u) render THIS user's content.
//   visual-empty  — onboarded, zero content. Exists so every empty state has a
//                   subject.
//   visual-admin  — role=admin AND 2FA-enrolled (requireAdmin gates on BOTH —
//                   CLAUDE.md security rule 4), so all 20 /admin/* pages are
//                   reachable. Also the second actor: its reactions/comments are
//                   what put rows in visual-rich's inbox, and its reports are
//                   what populate /admin/moderation.
//
// ── The four determinism rules (§4.3) and how each is met ────────────────────
//  a. Every seeded row is stamped at an ABSOLUTE time relative to the program's
//     ONE display instant (`VISUAL_DISPLAY_NOW`, which the visual server pins as
//     CHAR_FAKE_NOW — src/lib/now.ts displayNowMs). Most rows sit at `ANCHOR`,
//     10+ days before it, so `formatRelativeTime` renders a fixed date; a FEW are
//     spread inside each render window on purpose (`spreadRecent()`), so "This
//     week", "3d ago", the spend chart, trending and the 7/30/90-day analytics
//     render populated. Neither depends on the day the seed runs. Rows written
//     through the app's stores stamp `Date.now()` themselves; `backdate()` +
//     `spreadRecent()` are the sweeps that rewrite them afterwards, and
//     `spreadTies()` puts every tied list row a minute apart (keyed on fixed
//     refs, never a uuid), so no list falls to heap order. `converge()` undoes
//     what a crawl or a flow mutated: wallet, ledger, reserves, analytics, views.
//  b. Exactly ONE published character carries `featured_at`. Discover's
//     spotlight prefers the featured pool ((discover)/page.tsx), so a one-member
//     pool makes `floor(now / MS_PER_DAY) % len` always 0 and the `/` hero stops
//     rotating nightly. The sweep CLEARS `featured_at` on every other catalog
//     row and reports how many it cleared — a second featured character re-arms
//     the rotation, so this is a fixture invariant, not a tidy-up.
//  c. `lastActiveAt` on all three users is set to the anchor, far outside
//     admin/users' ONLINE_WINDOW_MS, so the online dot can't flip mid-crawl.
//  d. Verified by re-running and re-rendering — see visual-regression.md §4.3.
//
// A `next dev` server is booted ONLY to create the accounts and enroll the
// admin's second factor: Better Auth owns password hashing and the encrypted
// `twoFactor` row, and hand-rolling either is the fragile path. That is the same
// flow `npm run test:2fa` uses, and the enrollment secret is written to the
// manifest so the crawl can mint a 2FA-satisfied session headlessly. Everything
// else is written IN-PROCESS through the app's own stores, so the invariants
// that make a row renderable — lineage history, publish version rows, screen
// verdicts, the wallet ledger — are produced by the code that owns them.
//
// Everything — the booted server AND this process's in-process writes — runs
// against the program's OWN database (`char_visual`) with the ONE pinned
// environment from scripts/lib/visual-server.ts: same DB, same fakes, same
// moderation posture, same image dir (.visual/blobs). The dev database and the
// running dev server are never touched. Set CHAR_BASE=<url> to reuse a server
// instead of booting one — it must itself have been started through
// startVisualServer(), or its env and database will not match.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { z } from "zod";

import type { CreatorBuildSections } from "../src/lib/characters/creator-schema.ts";

import { ensureDatabaseUrl, loadEnvFile } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { totp } from "./totp.mjs";
import { MANIFEST_PATH, type Manifest } from "./lib/visual-manifest.ts";
import {
  VISUAL_BLOB_DIR,
  VISUAL_DISPLAY_NOW,
  VISUAL_PORT,
  ensureVisualDatabase,
  startVisualServer,
  visualEnv,
  type VisualServer,
} from "./lib/visual-server.ts";

// The visual env goes in FIRST: loadEnvFile never clobbers a key that is
// already set, so the pinned values (DATABASE_URL → char_visual, the fakes,
// the moderation posture, CHAR_BLOB_DIR) win over .env.local for the in-process
// half exactly as they do for the booted server. All of it has to be in place
// before the dynamic imports below construct pgPool and read their flags.
// NODE_ENV stays unset: every fake's guard tests `!== "production"`.
await ensureVisualDatabase();
Object.assign(process.env, visualEnv());
loadEnvFile(".env.local");
ensureDatabaseUrl();

if (!process.env.DATABASE_URL) {
  console.error("✗ DATABASE_URL is required (put it in .env.local)");
  process.exit(1);
}

// ── App modules (dynamic, per the scripts/*.ts convention: the env above has to
//    be in place before `pgPool` and the catalog modules construct). ──────────
const { pgPool } = await import("@/lib/auth/db");
const { db, ...schema } = await import("@/db/index");
const { user: userTable } = await import("@/db/schema/auth");
const { and, eq, isNotNull, ne, sql } = await import("drizzle-orm");
type SQL = import("drizzle-orm").SQL;
const { createCharacterCard } = await import("@/lib/characters/characters");
const { createPersona, resolvePersonaRef, saveAvatar, setActivePersona } = await import(
  "@/lib/personas/personas"
);
const { addEntry, createLorebook, setLorebookLinksForCharacter } = await import(
  "@/lib/lorebooks/lorebooks"
);
const { appendMessage, renameChat, startNewChat } = await import("@/lib/chat/chats");
const { publishCharacter } = await import("@/lib/community/published-characters");
const { publishPersona } = await import("@/lib/community/published-personas");
const { publishChat } = await import("@/lib/community/published-chats");
const { publishImage } = await import("@/lib/community/published-images");
const { toggleReaction } = await import("@/lib/community/reactions");
const { toggleFavorite } = await import("@/lib/community/favorites");
const { createComment } = await import("@/lib/community/comments");
const { createReport } = await import("@/lib/community/reports");
const { createStudioSession, setStudioActive } = await import("@/lib/studio/sessions");
const {
  createCastMember,
  createOrReopenIdea,
  recordSuggestion,
  setBuildState,
  unbornLineageIds,
} = await import("@/lib/characters/creator-store");
const { CREATOR_BUILD_SECTIONS } = await import("@/lib/characters/creator-schema");
const { credit, debit } = await import("@/lib/billing/wallet");
const { ensureStudioFreeGrant } = await import("@/lib/billing/promo/studio-free-grant");
const { PROMO_SOURCE } = await import("@/lib/billing/margin-sql");
const { putBlob } = await import("@/lib/images/blobs");
const { putTile } = await import("@/lib/images/derivatives");
const { fakeImagePng } = await import("@/lib/images/providers/dispatch");
const { renderDims } = await import("@/lib/images/generate");
const { resolveFakeConfig } = await import("@/lib/billing/fake-inference");
const { MS_PER_DAY } = await import("@/lib/now");
const { MICRO_PER_USD } = await import("@/lib/billing/usage-pricing");
// URL builders, not hand-spelled paths (fragility rule 3 / the community-url
// guard's rule): the canonical form carries a slug, so a hand-built `/c/<id>`
// in the manifest would make every public capture a 308 followed by a redirect.
const { characterUrl, personaUrl, profileUrl, publishedChatUrl, publishedImageUrl, tagUrl } =
  await import("@/lib/community/urls");
const {
  adminBillingUrl,
  adminModerationItemUrl,
  adminUserChatsUrl,
  adminUserUrl,
  castMemberUrl,
  characterEditorUrl,
  creatorIdeasUrl,
  chatUrl,
  creatorIdeaCastUrl,
  creatorIdeaUrl,
  creatorIdeaSparkUrl,
  lorebookEditorUrl,
  myImageUrl,
  personaEditorUrl,
  studioUrl,
} = await import("@/lib/app-urls");

const {
  analyticsEvent,
  characterLineage,
  creatorCastMember,
  creatorIdea,
  chat: chatTable,
  generatedImage,
  lorebook: lorebookTable,
  persona: personaTable,
  publishedCharacter,
  studioSession,
  studioTurn,
  usageEvent,
} = schema;

// ── Fixture identities ───────────────────────────────────────────────────────
// Dev-only constants. The password is overridable so a shared dev database can
// use a private one; the default is fine for a local box and is what the crawl
// falls back to (docs/testing/visual-regression.md §4.3).
const PASSWORD = process.env.VISUAL_FIXTURE_PASSWORD ?? "VisualFixture!2026";

interface Fixture {
  key: "rich" | "empty" | "admin";
  email: string;
  name: string;
  handle: string;
  /** 12-char humane ref (short-id.ts alphabet — no l/o/0/1) for /admin/users. */
  shortId: string;
  gender: string;
  birthdate: string;
  admin: boolean;
}

const FIXTURES: Fixture[] = [
  {
    key: "rich",
    email: "visual-rich@local.dev",
    name: "Vivian Rich",
    handle: "visualrich",
    shortId: "visusrazzzzz",
    gender: "female",
    birthdate: "1991-04-17",
    admin: false,
  },
  {
    key: "empty",
    email: "visual-empty@local.dev",
    name: "Evan Empty",
    handle: "visualempty",
    shortId: "visusrbzzzzz",
    gender: "male",
    birthdate: "1988-11-02",
    admin: false,
  },
  {
    key: "admin",
    email: "visual-admin@local.dev",
    name: "Ada Admin",
    handle: "visualadmin",
    shortId: "visusrczzzzz",
    gender: "female",
    birthdate: "1985-06-30",
    admin: true,
  },
];

const fixture = (key: Fixture["key"]): Fixture => {
  const f = FIXTURES.find((x) => x.key === key);
  if (!f) throw new Error(`no fixture ${key}`);
  return f;
};

/**
 * A fixed 12-char short id from the §7.1 alphabet (a–z minus l/o, digits 2–9).
 * Private tables' `short_id` is only a UNIQUE column — nothing FKs it — so the
 * app's stores can mint a random one and this rewrites it afterwards, which is
 * what makes `/characters/<ref>` and friends stable across a `--reset`.
 * `published_*.public_id` is a primary key with version/message rows hanging
 * off it, so pinPublicId() renames the parent and its children in ONE statement
 * (session 9a: the story id renders on its page and on the moderation item
 * page, so a fresh database must mint the same one).
 */
const ID_LETTERS = "abcdefghijkmnpqrstuvwxyz"; // the §7.1 alphabet's letter half
const fixedId = (kind: string, i: number): string => {
  // A FIXED-WIDTH base-24 index, always two characters. A single character
  // silently ran out at 24 and collapsed the 25th and 26th gallery image onto
  // the same ref, where `onConflictDoNothing` swallowed them — two images short
  // and no error. Two characters cover 576, and out of range throws.
  const hi = ID_LETTERS[Math.floor(i / ID_LETTERS.length)];
  const lo = ID_LETTERS[i % ID_LETTERS.length];
  if (hi === undefined || lo === undefined) throw new Error(`fixedId index ${i} out of range`);
  const id = `vis${kind}${hi}${lo}`.padEnd(12, "z");
  if (id.length !== 12 || !/^[abcdefghijkmnpqrstuvwxyz23456789]{12}$/.test(id)) {
    throw new Error(`fixedId(${kind}, ${i}) = ${id} is not a valid public id`);
  }
  return id;
};

/** The four published tables' children that FK the public id (NO ACTION,
 *  non-deferrable — checked at the end of the statement, so parent and child
 *  rename in one writable CTE; measured 9a). Copying the parent instead would
 *  violate each table's unique source index. Every other holder of a public id
 *  (reactions, reports, `character_public_id`, …) is written AFTER the pin. */
const PUBLIC_ID_CHILDREN = {
  published_character: { table: "published_character_version", column: "public_id" },
  published_persona: { table: "published_persona_version", column: "public_id" },
  published_chat: { table: "published_chat_message", column: "published_chat_id" },
  published_image: null,
} as const;

async function pinPublicId(table: keyof typeof PUBLIC_ID_CHILDREN, from: string, to: string): Promise<string> {
  if (from === to) return to;
  const child = PUBLIC_ID_CHILDREN[table];
  const res = child
    ? await db.execute(sql`WITH p AS (UPDATE ${sql.raw(table)} SET public_id = ${to} WHERE public_id = ${from} RETURNING 1),
        c AS (UPDATE ${sql.raw(child.table)} SET ${sql.raw(child.column)} = ${to} WHERE ${sql.raw(child.column)} = ${from} RETURNING 1)
        SELECT (SELECT count(*) FROM p)::int AS parents`)
    : await db.execute(sql`WITH p AS (UPDATE ${sql.raw(table)} SET public_id = ${to} WHERE public_id = ${from} RETURNING 1)
        SELECT (SELECT count(*) FROM p)::int AS parents`);
  if (res.rows[0]?.parents !== 1) throw new Error(`pinPublicId(${table}, ${from} → ${to}): ${String(res.rows[0]?.parents)} rows`);
  return to;
}

// ── The clock anchor (determinism rule a) ────────────────────────────────────
// Derived from the display instant, never from today, so a reseed on any day
// writes the same timestamps and every rendered date stays put
// (visual-regression.md §4.3). UTC midnight, ANCHOR_DAYS_BEFORE days before the
// instant: 10 clears formatRelativeTime's 7-day relative window with margin and
// stays inside the 30-day spend and analytics windows.
const DISPLAY_NOW_MS = Date.parse(VISUAL_DISPLAY_NOW);
const ANCHOR_DAYS_BEFORE = 10;
const ANCHOR = (() => {
  const d = new Date(DISPLAY_NOW_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ANCHOR_DAYS_BEFORE * MS_PER_DAY;
})();

/** `daysBack(3)` = three days before the anchor. */
const daysBack = (n: number): number => ANCHOR - n * MS_PER_DAY;
/** `beforeNow(2)` = two days before the DISPLAY instant — for the few rows
 *  placed inside a render window on purpose (`spreadRecent()`). */
const beforeNow = (n: number): number => DISPLAY_NOW_MS - n * MS_PER_DAY;
/** The same instant as a Postgres timestamptz literal. */
const ts = (ms: number): string => new Date(ms).toISOString();
/** The unit every tie-breaking spread steps by (`spreadTies()`). */
const MINUTE_MS = 60_000;

/** visual-rich's canonical ledger, in write order — the ONE list both the
 *  first seed (seedRich) and every re-run's `converge()` read, so a spend or a
 *  credit a crawl/flow left behind is removed and the balance recomputed from
 *  exactly these rows. Amounts are positive; `kind` gives the sign. */
const FIXTURE_LEDGER: ReadonlyArray<{
  kind: "credit" | "debit";
  source: string;
  refId: string;
  amountMicro: number;
  meta?: Record<string, unknown>;
}> = [
  { kind: "credit", source: "admin", refId: "visual-fixture-topup", amountMicro: 25 * MICRO_PER_USD },
  // 283_100 (was 420_000): the three real-labelled rows below took 136_900 from
  // it, so the balance every full-shell sidebar renders did not move.
  { kind: "debit", source: "chat", refId: "visual-fixture-chat-0", amountMicro: 283_100 },
  { kind: "debit", source: "chat", refId: "visual-fixture-chat-1", amountMicro: 180_000 },
  { kind: "debit", source: "chat", refId: "visual-fixture-chat-2", amountMicro: 96_000 },
  { kind: "debit", source: "image", refId: "visual-fixture-image-0", amountMicro: 1_200_000, meta: { kind: "image_generation" } },
  { kind: "debit", source: "image", refId: "visual-fixture-image-1", amountMicro: 1_200_000, meta: { kind: "image_generation" } },
  // Real two-word labels ("Character build", "Studio reply") and sub-cent
  // amounts, the shapes the settle path writes (source "inference", meta.kind
  // from creator-build.ts / task-executor.ts). The fake's one-word labels never
  // wrapped, so a wrapping row never reached a capture (VT-101).
  { kind: "debit", source: "inference", refId: "visual-fixture-build-0", amountMicro: 120_000, meta: { kind: "creator_build" } },
  { kind: "debit", source: "inference", refId: "visual-fixture-studio-0", amountMicro: 7_100, meta: { kind: "llm_task", task: "studio_turn" } },
  { kind: "debit", source: "inference", refId: "visual-fixture-studio-1", amountMicro: 9_800, meta: { kind: "llm_task", task: "studio_turn" } },
];
/** 21.904 USD — the signed sum of FIXTURE_LEDGER. The converged wallet is
 *  this plus the studio free grant (its amount is catalog-derived, so it is
 *  read back from the redemption row rather than hard-coded). */
const FIXTURE_BALANCE_MICRO = FIXTURE_LEDGER.reduce(
  (sum, r) => sum + (r.kind === "credit" ? r.amountMicro : -r.amountMicro),
  0,
);

/** The studio free-first-image campaign's fixed singleton id (not exported by
 *  lib/billing/promo/studio-free-grant.ts) and the ledger source its credit
 *  carries. */
const STUDIO_FREE_CAMPAIGN = "studio-first-free";
const PROMO_LEDGER_SOURCE = PROMO_SOURCE;

/** The ONE fixture idea: the hero's origin idea and the /ideas shelf's only row. */
const FIXTURE_IDEA_TEXT = "someone who maps places that don't exist any more";
/** The hero's cast member — created by session 4a, so its presence is what
 *  tells a current seed from a stale one (`alreadySeeded()`). */
const HERO_CAST_REF = fixedId("cast", 2);
/** The published, featured hero (characterSpecs[0]). Also the character the
 *  fixture usage rows are "about", so /admin/analytics/characters/<name> has a
 *  subject (the drilldown keys on usage_event.character_name). */
const HERO_NAME = "Seraphina of the Ninth Archive";
/** The model every fixture usage/task row names (/admin/analytics/models/<it>). */
const FIXTURE_MODEL = "visual-fixture-model";

const RESET = process.argv.includes("--reset");

const log = (msg: string): void => console.log(`  ${msg}`);

// ── Account provisioning over HTTP (the Better-Auth-owned half) ──────────────
// Lifted from scripts/two-factor-tests.mjs: same cookie jar, same enroll call,
// and the shared TOTP generator (scripts/totp.mjs). Only Better Auth may write
// a password hash or the encrypted `twoFactor` row, so this is the one part that
// needs a live server.

const EXTERNAL = process.env.CHAR_BASE ?? null;
const BASE = EXTERNAL ?? `http://localhost:${VISUAL_PORT}`;

interface Client {
  fetch(pathname: string, opts?: RequestInit): Promise<Response>;
}

function client(): Client {
  let cookie = "";
  return {
    async fetch(pathname, opts = {}) {
      const headers: Record<string, string> = {
        ...((opts.headers as Record<string, string> | undefined) ?? {}),
        Cookie: cookie,
      };
      if (opts.method && opts.method !== "GET") headers["Origin"] = BASE;
      const res = await fetch(`${BASE}${pathname}`, { ...opts, headers });
      const set = res.headers.getSetCookie();
      if (set.length) {
        const jar = new Map(
          cookie ? cookie.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : [],
        );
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

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

async function userIdFor(email: string): Promise<string | null> {
  const rows = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.email, email))
    .limit(1);
  return rows[0]?.id ?? null;
}

/**
 * Create the account if it's absent, then sign in. Returns a signed-in client
 * plus the user id. Sign-up is allowed to fail (the account already exists) —
 * the sign-in that follows is the assertion that the credentials are right.
 */
async function provision(f: Fixture, keepTwoFactor = false): Promise<{ c: Client; userId: string }> {
  const c = client();
  if (!(await userIdFor(f.email))) {
    const res = await c.fetch(
      "/api/auth/sign-up/email",
      json({ email: f.email, password: PASSWORD, name: f.name }),
    );
    if (!res.ok) throw new Error(`sign-up for ${f.email} failed: ${res.status} ${await res.text()}`);
    log(`created ${f.email}`);
  }
  const userId = await userIdFor(f.email);
  if (!userId) throw new Error(`no user row for ${f.email} after sign-up`);

  // Onboarding + the app's stat columns, straight on the row: the onboarding
  // FLOW is a separate suite's subject (scripts/onboarding-gate-tests.mjs), and
  // a fixture that has to walk it every reset is a fixture that breaks when the
  // flow changes. `lastActiveAt` at the anchor is determinism rule (c).
  await db
    .update(userTable)
    .set({
      emailVerified: true,
      birthdate: f.birthdate,
      gender: f.gender,
      handle: f.handle,
      shortId: f.shortId,
      role: f.admin ? "admin" : null,
      // Cleared so the sign-in below is a plain success rather than a
      // 2FA-pending session — see resetTwoFactor().
      ...(f.admin && !keepTwoFactor ? { twoFactorEnabled: false } : {}),
      lastActiveAt: ts(ANCHOR),
      // A minute apart in FIXTURES order: every admin user list sorts by
      // createdAt alone, and a three-way tie fell to heap order — /admin/billing
      // defaulted to visual-admin on one crawl and visual-rich on the next.
      createdAt: ts(daysBack(60) + FIXTURES.indexOf(f) * MINUTE_MS),
    })
    .where(eq(userTable.id, userId));
  if (f.admin && !keepTwoFactor) await resetTwoFactor(userId);

  const si = await c.fetch(
    "/api/auth/sign-in/email",
    json({ email: f.email, password: PASSWORD }),
  );
  if (!si.ok) {
    throw new Error(
      `sign-in for ${f.email} failed: ${si.status}. If the password was changed, ` +
        `set VISUAL_FIXTURE_PASSWORD or delete the account and re-seed.`,
    );
  }
  return { c, userId };
}

/**
 * Drop any existing enrollment before signing in.
 *
 * The stored secret is encrypted with BETTER_AUTH_SECRET and cannot be read
 * back, so an enrollment whose secret is not in the manifest leaves the crawl
 * unable to satisfy the second factor — which silently costs all 20 /admin/*
 * captures. Re-enrolling every run is what keeps the manifest authoritative,
 * and it has to happen at the DB because a signed-in-but-2FA-pending session
 * can't call `two-factor/disable` (401): the factor is exactly what it lacks.
 */
async function resetTwoFactor(userId: string): Promise<void> {
  await db.execute(sql`DELETE FROM "twoFactor" WHERE "userId" = ${userId}`);
}

/** Enroll the admin's TOTP factor and return the secret for the manifest. */
async function enrollTwoFactor(c: Client): Promise<{ secret: string; backupCodes: string[] }> {
  const res = await c.fetch("/api/auth/two-factor/enable", json({ password: PASSWORD }));
  const body: unknown = await res.json().catch(() => ({}));
  const bag = (body ?? {}) as { totpURI?: string; backupCodes?: string[] };
  const totpURI = bag.totpURI;
  if (!totpURI) throw new Error(`two-factor/enable returned no totpURI: ${res.status}`);
  const secret = new URL(totpURI).searchParams.get("secret");
  if (!secret) throw new Error("totpURI carried no secret");
  // enable() only ARMS the factor — twoFactorEnabled flips on the first verify.
  const vr = await c.fetch("/api/auth/two-factor/verify-totp", json({ code: totp(secret) }));
  if (!vr.ok) throw new Error(`verify-totp during enroll failed: ${vr.status}`);
  return { secret, backupCodes: bag.backupCodes ?? [] };
}

/** The admin's TOTP enrollment from a previous run's manifest, if readable.
 *  Parsed rather than trusted (rule 4): it is a file on disk, and a stale or
 *  hand-edited one must degrade to "re-enroll", never to a crash. */
function storedTwoFactor(): { secret: string; backupCodes: string[] } | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const parsed = z
      .object({
        accounts: z.object({
          admin: z.object({
            totpSecret: z.string().min(1),
            backupCodes: z.array(z.string()).default([]),
          }),
        }),
      })
      .safeParse(raw);
    if (!parsed.success) return null;
    const { totpSecret, backupCodes } = parsed.data.accounts.admin;
    return { secret: totpSecret, backupCodes };
  } catch {
    return null;
  }
}

/**
 * Sign the admin in and leave it 2FA-SATISFIED, with a secret the manifest can
 * hand the crawl.
 *
 * Reuses the previous run's secret when it still works — that is what makes a
 * plain re-run a true no-op, and it double-checks the manifest against the live
 * `twoFactor` row rather than assuming they agree. Anything else (no manifest,
 * a rotated secret, an account that was never enrolled) falls back to a clean
 * re-enrollment.
 */
async function ensureAdmin(): Promise<{
  admin: { c: Client; userId: string };
  twoFactor: { secret: string; backupCodes: string[] };
}> {
  const f = fixture("admin");
  const stored = storedTwoFactor();
  if (stored) {
    const kept = await provision(f, true);
    // A 2FA user's password sign-in returns a PENDING session; the challenge is
    // what turns it into a usable one (and proves the stored secret is live).
    const vr = await kept.c.fetch(
      "/api/auth/two-factor/verify-totp",
      json({ code: totp(stored.secret) }),
    );
    const session: unknown = await (await kept.c.fetch("/api/auth/get-session")).json();
    const ok =
      vr.ok &&
      z.object({ user: z.object({ twoFactorEnabled: z.literal(true) }) }).safeParse(session)
        .success;
    if (ok) {
      log("reused the enrolled TOTP secret from the existing manifest");
      return { admin: kept, twoFactor: stored };
    }
    log("the manifest's TOTP secret no longer verifies — re-enrolling");
  }
  const admin = await provision(f);
  const twoFactor = await enrollTwoFactor(admin.c);
  log(`enrolled a new TOTP secret (${twoFactor.backupCodes.length} backup codes)`);
  return { admin, twoFactor };
}

// ── Deterministic image bytes ────────────────────────────────────────────────
// The same bytes `fakeRender` makes (providers/dispatch.ts `fakeImagePng`): a
// flat-colour PNG at the image's REAL size, so every thumb, filmstrip, gallery
// tile and lightbox renders the shape it would in production — a 1×1 stretched
// into every box and hid aspect-ratio bugs (visual-regression.md §4.2). Unlike
// fakeRender's randomUUID the trailing suffix is fixed, so a re-seed produces
// the same hashes — and therefore the same /img/<hash> URLs. Stable per
// sharp/libvips version, not across platforms (§4.3); CI seeds its own DB and
// reads its URLs from the manifest, so a different hash there is harmless.
type Shape = "portrait" | "landscape" | "square";
/** The catalog's portrait-first dims, reframed by the product's own function. */
const FIXTURE_PARAMS = { width: 832, height: 1216 };
const imageBytes = async (tag: string, shape: Shape = "portrait"): Promise<Buffer> => {
  const { width, height } = renderDims(FIXTURE_PARAMS, shape);
  return Buffer.concat([await fakeImagePng(width, height, tag), Buffer.from(`char-visual-fixture-${tag}`)]);
};
const hashOf = (bytes: Buffer): string =>
  crypto.createHash("sha256").update(bytes).digest("hex");

/** Write one `generated_image` row + its blob, with a FIXED id and short ref.
 *  Direct insert rather than `insertGeneratedImage` for exactly that reason —
 *  that helper mints a random ref, which is the one thing a stable crawl URL
 *  can't have. Everything else matches what generate.ts writes. */
async function seedImage(args: {
  userId: string;
  tag: string;
  shortId: string;
  lineageId?: string;
  personaId?: string;
  prompt: string;
  /** The words the user typed (`generated_image.user_prompt`); absent = none. */
  userPrompt?: string;
  createdAt: number;
  shape?: Shape;
}): Promise<{ id: string; shortId: string; hash: string; bytes: Buffer }> {
  const shape = args.shape ?? "portrait";
  const bytes = await imageBytes(args.tag, shape);
  const hash = hashOf(bytes);
  await putBlob(hash, bytes);
  // The tile derivative beside it, exactly as deliver.ts writes one — the
  // serving route prefers it for thumbs, so a fixture without one would test a
  // fallback no real image takes.
  await putTile(hash, bytes);
  const dims = renderDims(FIXTURE_PARAMS, shape);
  const id = `visual-img-${args.tag}`;
  await db
    .insert(generatedImage)
    .values({
      id,
      shortId: args.shortId,
      userId: args.userId,
      characterLineageId: args.lineageId ?? null,
      personaId: args.personaId ?? null,
      hash,
      modelId: FIXTURE_MODEL,
      prompt: args.prompt,
      userPrompt: args.userPrompt ?? null,
      negative: null,
      params: {
        checkpoint: "visual-fixture",
        width: dims.width,
        height: dims.height,
        steps: 24,
        guidance: 5,
        sampler: "Euler a",
        seed: 1234,
      },
      explicit: false,
      screenVerdict: "allow",
      screenReason: null,
      createdAt: args.createdAt,
    })
    .onConflictDoNothing();
  return { id, shortId: args.shortId, hash, bytes };
}

// ── Character copy ──────────────────────────────────────────────────────────
// Long-content stress data is the point: real layout bugs come from real widths,
// so one card carries a maximum-plausible name and a wall of description and
// another carries the shortest thing the form accepts.
const LONG_NAME =
  "Seraphina Aurelia Marchetti-Vandenberg the Third, Keeper of the Ninth Astral Archive";
const LONG_DESCRIPTION = [
  "A cartographer of impossible places, Seraphina has spent forty years mapping the drift-currents between the waking world and the archive that sits behind it.",
  "She speaks in long, unhurried sentences that double back on themselves, and she has never once given a straight answer to a question about her own past — not because she is hiding anything, but because she genuinely believes the long way round is the only honest route.",
  "Her coat is stitched from forty-one separate map fragments, each one a place that no longer exists. She will tell you about every single one if you let her, and she will notice, precisely, the moment you stop listening.",
  "She is patient with beginners, merciless with people who pretend to know more than they do, and completely undone by anyone who brings her a genuinely new place to put on a chart.",
].join("\n\n");

const FAKE_REPLY = resolveFakeConfig().reply;
/** A reply shaped like real model prose, which the fake's one clean sentence
 *  never is (S11): speech that runs across a paragraph break and closes only
 *  in the second paragraph, then a curly opening quote closed by a straight
 *  one. Both are routine in real replies (6b, VT-098). */
const REAL_SHAPED_REPLY = [
  `*He closes the ledger on one finger, keeping the page.* "The harbourmaster keeps two books. One for the Guild, one for himself.`,
  `Only one of them balances." *He lets that sit.* “And before you ask which — it isn't the Guild's."`,
].join("\n\n");
const LONG_MESSAGE = [
  "*She unrolls the chart across the table, weighting each corner with a different stone, and only then does she look up.*",
  "You have to understand what you are asking me for. A map is not a picture of a place — it is an argument about a place, and every argument leaves something out. The one you are holding leaves out the part where the road ends.",
  "*A pause. She taps the blank quarter of the parchment twice.*",
  "I have been to the edge of that blank space eleven times. Nine of those, I came back. Ask me the right question and I will tell you about the other two.",
].join("\n\n");

// ── The manifest the crawler reads (shape: scripts/lib/visual-manifest.ts) ──

const TAGS = ["cartography", "slow-burn", "mystery"];

async function buildManifest(
  richId: string,
  twoFactor: { secret: string; backupCodes: string[] } | null,
): Promise<Manifest> {
  // An UNBORN lineage (a `draft` cast member is still writing into it) is
  // invisible product-wide, so an editor URL for one is not a page the crawl
  // should be pointed at. It is reachable — deliberately — through the cast
  // member URL below, which is where that state actually renders.
  const unborn = await unbornLineageIds(richId);
  const lineages = (
    await db
      .select({ id: characterLineage.id, shortId: characterLineage.shortId })
      .from(characterLineage)
      .where(eq(characterLineage.userId, richId))
      .orderBy(characterLineage.shortId)
  ).filter((l) => !unborn.has(l.id));
  const chats = await db
    .select({ shortId: chatTable.shortId, lineageId: chatTable.lineageId })
    .from(chatTable)
    .where(eq(chatTable.userId, richId))
    .orderBy(chatTable.shortId);
  const lineageRefById = new Map(
    (
      await db
        .select({ id: characterLineage.id, shortId: characterLineage.shortId })
        .from(characterLineage)
        .where(eq(characterLineage.userId, richId))
    ).map((r) => [r.id, r.shortId]),
  );
  const personas = await db
    .select({ shortId: personaTable.shortId })
    .from(personaTable)
    .where(eq(personaTable.userId, richId))
    .orderBy(personaTable.shortId);
  const books = await db
    .select({ shortId: lorebookTable.shortId })
    .from(lorebookTable)
    .where(eq(lorebookTable.userId, richId))
    .orderBy(lorebookTable.shortId);
  const images = await db
    .select({ shortId: generatedImage.shortId })
    .from(generatedImage)
    .where(eq(generatedImage.userId, richId))
    .orderBy(generatedImage.shortId);

  // The slug half of each canonical URL comes from the row itself, so the
  // manifest holds the address the page actually serves.
  const pubChar = await db
    .select({ publicId: publishedCharacter.publicId, name: sql<string>`card->>'name'` })
    .from(publishedCharacter)
    .innerJoin(schema.characterCard, eq(schema.characterCard.cardId, publishedCharacter.cardId))
    .where(eq(publishedCharacter.sourceUserId, richId))
    .limit(1);
  const pubStory = await db
    .select({ publicId: schema.publishedChat.publicId, title: schema.publishedChat.title })
    .from(schema.publishedChat)
    .where(eq(schema.publishedChat.publisherUserId, richId))
    .limit(1);
  const pubPersona = await db
    .select({ publicId: schema.publishedPersona.publicId, name: schema.publishedPersonaVersion.name })
    .from(schema.publishedPersona)
    .innerJoin(
      schema.publishedPersonaVersion,
      and(
        eq(schema.publishedPersonaVersion.publicId, schema.publishedPersona.publicId),
        eq(schema.publishedPersonaVersion.seq, schema.publishedPersona.currentSeq),
      ),
    )
    .where(eq(schema.publishedPersona.sourceUserId, richId))
    .limit(1);
  // Ordered by the SOURCE image's fixed short id, not the minted public id, so
  // images[i] is the same plate (and shape) on every database: [0] portrait,
  // [3] landscape, [6] square (seedImage's shape cycle).
  const pubImages = await db
    .select({ publicId: schema.publishedImage.publicId })
    .from(schema.publishedImage)
    .innerJoin(generatedImage, eq(generatedImage.id, schema.publishedImage.sourceImageId))
    .where(eq(schema.publishedImage.publisherUserId, richId))
    .orderBy(generatedImage.shortId);

  const studioRows = await db
    .select({
      shortId: studioSession.shortId,
      characterLineageId: studioSession.characterLineageId,
    })
    .from(studioSession)
    .where(eq(studioSession.userId, richId))
    .orderBy(studioSession.shortId);
  // The home (picker) plus each session by its own ref. `/studio/<characterRef>`
  // is deliberately absent: it 307s to the active session, and §2's rule is
  // crawl the destination, not the redirect.
  const studioUrls = [
    studioUrl(),
    ...studioRows.flatMap((r) => {
      const characterRef = lineageRefById.get(r.characterLineageId);
      return characterRef ? [studioUrl(characterRef, r.shortId)] : [];
    }),
  ];

  const ideaRows = await db
    .select({ id: creatorIdea.id, shortId: creatorIdea.shortId })
    .from(creatorIdea)
    .where(eq(creatorIdea.userId, richId))
    .orderBy(creatorIdea.shortId);
  const castRows = await db
    .select({ shortId: creatorCastMember.shortId, ideaId: creatorCastMember.ideaId })
    .from(creatorCastMember)
    .where(eq(creatorCastMember.userId, richId))
    .orderBy(creatorCastMember.shortId);
  const ideaRefById = new Map(ideaRows.map((r) => [r.id, r.shortId]));
  const ideaUrls = [
    creatorIdeasUrl(),
    ...ideaRows.flatMap((r) => [
      creatorIdeaUrl(r.shortId),
      creatorIdeaSparkUrl(r.shortId),
      creatorIdeaCastUrl(r.shortId),
    ]),
    ...castRows.flatMap((r) => {
      const ideaRef = ideaRefById.get(r.ideaId);
      return ideaRef ? [castMemberUrl(ideaRef, r.shortId)] : [];
    }),
  ];

  const account = (key: Fixture["key"]): Manifest["accounts"]["rich"] => {
    const f = fixture(key);
    return {
      email: f.email,
      handle: f.handle,
      userRef: f.shortId,
      profileUrl: profileUrl(f.handle),
      ...(key === "admin" && twoFactor
        ? { totpSecret: twoFactor.secret, backupCodes: twoFactor.backupCodes }
        : {}),
    };
  };
  const accounts: Manifest["accounts"] = {
    rich: account("rich"),
    empty: account("empty"),
    admin: account("admin"),
  };

  // Admin detail pages, each pointed at a fixture row that renders it: rich owns
  // the chats and the wallet, the one report is on the story (seedSocial), the
  // usage rows are the hero's turns on `visual-fixture-model` (seedAdminData +
  // converge), and the promo campaign is the studio grant's singleton. The
  // analytics/prompt/promo paths have no builder in app-urls.ts: their pages
  // spell them inline too.
  const richRef = fixture("rich").shortId;
  const firstChatRef = chats[0]?.shortId;
  if (!firstChatRef) throw new Error("manifest: visual-rich has no chat");
  const adminUrls: Manifest["adminUrls"] = {
    user: adminUserUrl(richRef),
    userChats: adminUserChatsUrl(richRef),
    userChat: adminUserChatsUrl(richRef, firstChatRef),
    billingUser: adminBillingUrl(richRef),
    moderationItem: pubStory[0] ? adminModerationItemUrl("chat", pubStory[0].publicId) : null,
    analyticsCharacter: `/admin/analytics/characters/${encodeURIComponent(HERO_NAME)}`,
    analyticsModel: `/admin/analytics/models/${encodeURIComponent(FIXTURE_MODEL)}`,
    promptTask: "/admin/prompts/enhance_description",
    promoCampaign: `/admin/promo/${encodeURIComponent(STUDIO_FREE_CAMPAIGN)}`,
  };

  return {
    displayNow: { iso: ts(DISPLAY_NOW_MS), epochMs: DISPLAY_NOW_MS },
    anchor: { iso: ts(ANCHOR), epochMs: ANCHOR, daysBeforeDisplay: ANCHOR_DAYS_BEFORE },
    password: PASSWORD,
    accounts,
    privateUrls: {
      characters: lineages.map((l) => characterEditorUrl(l.shortId)),
      chats: chats.map((c) =>
        chatUrl(lineageRefById.get(c.lineageId) ?? c.lineageId, c.shortId),
      ),
      personas: personas.map((p) => personaEditorUrl(p.shortId)),
      lorebooks: books.map((b) => lorebookEditorUrl(b.shortId)),
      images: images.map((i) => myImageUrl(i.shortId)),
      studio: studioUrls,
      ideas: ideaUrls,
    },
    publicUrls: {
      character: pubChar[0] ? characterUrl(pubChar[0].publicId, pubChar[0].name) : null,
      story: pubStory[0] ? publishedChatUrl(pubStory[0].publicId, pubStory[0].title) : null,
      persona: pubPersona[0] ? personaUrl(pubPersona[0].publicId, pubPersona[0].name) : null,
      images: pubImages.map((i) => publishedImageUrl(i.publicId)),
      tags: TAGS.map((t) => tagUrl(t)),
    },
    adminUrls,
  };
}

// ── The rich account's content ──────────────────────────────────────────────
async function seedRich(richId: string, adminId: string, emptyId: string): Promise<void> {
  // 1. Personas — one long, one minimal, one ordinary. The ordinary one is the
  //    ACTIVE persona, which is what a chat publish is "as".
  const personaSpecs = [
    { name: "Wren", description: "A quiet archivist.", title: "" },
    {
      name: "Doctor Ambrose Fairweather-Quill",
      description: LONG_DESCRIPTION,
      title: "Reader in Comparative Cartography, Ninth Astral Archive",
    },
    { name: "Kit", description: "", title: "" },
  ];
  const personaRefs: string[] = [];
  for (const [i, spec] of personaSpecs.entries()) {
    const created = await createPersona(richId, spec);
    const ref = fixedId("pers", i);
    await db
      .update(personaTable)
      .set({ shortId: ref })
      .where(and(eq(personaTable.userId, richId), eq(personaTable.shortId, created.id)));
    personaRefs.push(ref);
  }
  const activeRef = personaRefs[0];
  if (!activeRef) throw new Error("no persona seeded");
  await setActivePersona(richId, activeRef);
  const activePersona = await resolvePersonaRef(richId, activeRef);
  if (!activePersona) throw new Error("active persona did not resolve");
  log(`personas: ${personaRefs.join(", ")}`);

  // The persona's portrait, and its §10.2 provenance row: publishing a persona
  // WITH an avatar requires a generated image of the same bytes owned by the
  // publisher, so the row and the blob are the same bytes by construction.
  const personaImg = await seedImage({
    userId: richId,
    tag: "persona-1",
    shortId: fixedId("pimg", 0),
    personaId: activePersona.id,
    prompt: "a quiet archivist in a long coat, portrait",
    // +30 min: character 1's avatar image is at daysBack(6) exactly, and the
    // gallery occupies +0…+25 min of its days — no shared created_at.
    createdAt: daysBack(6) + 30 * MINUTE_MS,
  });
  await saveAvatar(richId, activeRef, personaImg.bytes);

  // 2. Characters. Index 0 is the SFW one that gets published and featured —
  //    the single-member spotlight pool (determinism rule b).
  const characterSpecs = [
    {
      name: HERO_NAME,
      description: LONG_DESCRIPTION,
      shortDescription: "A cartographer of impossible places, forty years at the drift-line.",
      firstMessage: LONG_MESSAGE,
      tags: TAGS,
    },
    {
      name: LONG_NAME,
      description: LONG_DESCRIPTION.repeat(2),
      shortDescription:
        "An unreasonably long tagline that exists to prove the card, the hero and the sidebar all wrap instead of clipping when a creator writes far more than anyone expected them to.",
      firstMessage: LONG_MESSAGE,
      tags: [...TAGS, "long-form", "worldbuilding", "epistolary", "archive"],
    },
    {
      name: "Pip",
      description: "A mouse.",
      shortDescription: "A mouse.",
      firstMessage: "Hello.",
      tags: ["short"],
    },
    {
      name: "Halloran Vex",
      description:
        "A dock-side fixer who knows exactly one useful thing about everyone on the waterfront.",
      shortDescription: "Knows one useful thing about everyone on the waterfront.",
      firstMessage: "*He does not look up from the ledger.* You're late. Sit.",
      tags: ["mystery", "noir"],
    },
  ];

  const characters: Array<{ ref: string; lineageId: string; cardId: string; name: string }> = [];
  for (const [i, spec] of characterSpecs.entries()) {
    const avatar = await imageBytes(`char-${i}`);
    const made = await createCharacterCard(
      richId,
      {
        name: spec.name,
        description: spec.description,
        personality: "",
        scenario: "",
        firstMessage: spec.firstMessage,
        messageExample: "",
        alternateGreetings: [],
        systemPrompt: "",
        postHistoryInstructions: "",
        creatorNotes: spec.shortDescription,
        creator: "Vivian Rich",
        characterVersion: "1",
        tags: spec.tags,
        talkativeness: 0.5,
        fav: false,
        world: "",
        depthPrompt: { prompt: "", depth: 4, role: "system" },
      },
      avatar,
    );
    const ref = fixedId("char", i);
    await db
      .update(characterLineage)
      .set({ shortId: ref })
      .where(eq(characterLineage.id, made.lineageId));
    // The §10.2 provenance row for the avatar: same bytes, so the publish gate's
    // hash lookup finds an image this user generated (the §10.3 crossover in
    // reverse — the store already copied the bytes into the avatar table).
    await seedImage({
      userId: richId,
      tag: `char-${i}`,
      shortId: fixedId("aimg", i),
      lineageId: made.lineageId,
      prompt: `portrait of ${spec.name}`,
      createdAt: daysBack(5 + i),
    });
    characters.push({ ref, lineageId: made.lineageId, cardId: made.cardId, name: spec.name });
  }
  log(`characters: ${characters.map((c) => c.ref).join(", ")}`);

  const hero = characters[0];
  if (!hero) throw new Error("no character seeded");

  // 3. A lorebook, linked to the hero character.
  const book = await createLorebook(richId, {
    name: "The Ninth Astral Archive",
    description: "Places, people and precedents from behind the waking world.",
    globallyEnabled: false,
  });
  await addEntry(richId, book.id, {
    title: "The drift-line",
    keys: ["drift", "drift-line"],
    content:
      "The boundary where charted geography stops agreeing with itself. Nine expeditions have crossed it; seven came back with maps that no longer matched each other.",
  });
  await addEntry(richId, book.id, {
    title: "Weighting stones",
    keys: ["stones"],
    content: "Archive cartographers weight a chart with a stone from each place it depicts.",
  });
  const bookRef = fixedId("bk", 0);
  await db
    .update(lorebookTable)
    .set({ shortId: bookRef })
    .where(and(eq(lorebookTable.userId, richId), eq(lorebookTable.shortId, book.id)));
  // The junction keys on the lineage PK, so this one takes the uuid, not the ref.
  await setLorebookLinksForCharacter(richId, hero.lineageId, [bookRef]);
  log(`lorebook: ${bookRef}`);

  // 4. Chats — one long thread mixing wall-of-text and one-liners, one short,
  //    one that is only an opener. Replies are the CHAR_FAKE_INFERENCE default
  //    string, imported rather than re-typed, so a transcript is byte-identical
  //    to what a faked turn would have produced.
  const threads: Array<{
    character: (typeof characters)[number];
    turns: string[];
    title: string;
    /** Per-turn reply overrides; a missing one is FAKE_REPLY. */
    replies?: string[];
  }> =
    [
      {
        character: hero,
        title: "The blank quarter",
        turns: [
          "Tell me about the two expeditions you didn't come back from.",
          "Ok.",
          LONG_MESSAGE,
          "Why?",
          "Go on.",
        ],
      },
      {
        character: characters[3] ?? hero,
        // No title: it is left to the product's deriveTitle, and the first
        // turn is how real players open — an *action* longer than any title
        // cut (VT-097). The last reply is real model prose (S11): speech
        // across a paragraph break, and a curly quote closed straight (VT-098).
        title: "",
        turns: [
          "*I push open the heavy archive door and shake the rain off my coat.* Evening. I was told you keep the records nobody else will touch.",
          "What do you know about the harbourmaster?",
        ],
        replies: [FAKE_REPLY, REAL_SHAPED_REPLY],
      },
      { character: characters[2] ?? hero, title: "", turns: [] },
    ];

  for (const [i, thread] of threads.entries()) {
    const session = await startNewChat(richId, thread.character.lineageId, thread.character.cardId, {
      seedFirstMessage: characterSpecs[characters.indexOf(thread.character)]?.firstMessage ?? null,
    });
    for (const [j, turn] of thread.turns.entries()) {
      await appendMessage(richId, session.id, { role: "user", content: turn });
      await appendMessage(richId, session.id, { role: "character", content: thread.replies?.[j] ?? FAKE_REPLY });
    }
    if (thread.title) await renameChat(richId, session.id, thread.title);
    await db
      .update(chatTable)
      .set({ shortId: fixedId("chat", i) })
      .where(eq(chatTable.id, session.id));
  }
  log(`chats: ${threads.map((_, i) => fixedId("chat", i)).join(", ")}`);

  // 5. Wallet — a real balance and a ledger with more than one spend category,
  //    so /settings/billing renders a chart instead of an empty state.
  const { cogsFromQuote } = await import("@/lib/billing/wallet");
  for (const row of FIXTURE_LEDGER) {
    if (row.kind === "credit") {
      await credit({ userId: richId, amountMicro: row.amountMicro, source: row.source, refId: row.refId });
      // The studio's free-first-image grant, claimed HERE through the product's
      // own path, before the debits. Left unclaimed, the crawl's first visit to
      // a studio room claimed it and CREDITED the wallet mid-crawl (measured:
      // the sidebar read $21.90 before /studio/<ref>/<ref> and $21.97 after),
      // so every later page's balance depended on crawl order. Claimed first,
      // the debits below consume it (promo credit is spent before cash), so
      // `eligible` is false forever after and a room visit writes nothing.
      const grant = await ensureStudioFreeGrant(richId);
      if (!grant.eligible) throw new Error("the studio free grant did not claim (no standard-tier image model?)");
    } else {
      await debit({
        userId: richId,
        amountMicro: row.amountMicro,
        source: row.source,
        refId: row.refId,
        cogs: cogsFromQuote(Math.round(row.amountMicro / 3), true),
        ...(row.meta ? { meta: row.meta } : {}),
      });
    }
  }
  log(`wallet: credited + ${FIXTURE_LEDGER.length - 1} debits across three spend categories`);

  // 5b. The hero's ORIGIN IDEA (migration 0092). `publishCharacter` copies
  //     `origin_idea_text` from `originIdeaForLineage()`, which reads a cast
  //     member linking the lineage to an idea — so the hero joins the fixture
  //     idea's cast (born, ready) BEFORE it publishes, and /c renders "Original
  //     idea" through the real publish path. Its cast row is also the marker
  //     `alreadySeeded()` keys on: a database seeded before it existed is stale.
  const { idea: originIdea } = await createOrReopenIdea(richId, FIXTURE_IDEA_TEXT);
  await db.update(creatorIdea).set({ shortId: fixedId("idea", 0) }).where(eq(creatorIdea.id, originIdea.id));
  const heroMember = await createCastMember(richId, { lineageId: hero.lineageId, ideaId: originIdea.id });
  if (!heroMember) throw new Error("createCastMember for the hero returned null");
  const heroSections: CreatorBuildSections = {};
  for (const key of CREATOR_BUILD_SECTIONS) heroSections[key] = { state: "done", at: daysBack(3) };
  await setBuildState(richId, heroMember.id, { status: "ready", sections: heroSections });
  await db
    .update(creatorCastMember)
    .set({ shortId: HERO_CAST_REF })
    .where(eq(creatorCastMember.id, heroMember.id));

  // 6. Publish. Order matters: the character's catalog entry is the landing page
  //    the gallery images attach to, and the chat publish gate needs BOTH a live
  //    catalog entry for its pinned card and a published active persona.
  //    Each public id is pinned right after its publish, before anything copies
  //    it (publishChat/publishImage take the character's; the social rows below
  //    take all of them).
  const pubPersona = await publishPersona(richId, activePersona.id);
  if (!pubPersona.ok) throw new Error(`publishPersona failed: ${pubPersona.code}`);
  await pinPublicId("published_persona", pubPersona.publicId, fixedId("pper", 0));

  const pubChar = await publishCharacter(richId, hero.lineageId, {
    avatarGate: true,
    allowImageGeneration: true,
  });
  if (!pubChar.ok) throw new Error(`publishCharacter failed: ${pubChar.code} — ${pubChar.message}`);
  const charPublicId = await pinPublicId("published_character", pubChar.publicId, fixedId("pchr", 0));

  const firstChat = (
    await db
      .select({ id: chatTable.id })
      .from(chatTable)
      .where(and(eq(chatTable.userId, richId), eq(chatTable.shortId, fixedId("chat", 0))))
      .limit(1)
  )[0];
  if (!firstChat) throw new Error("the story chat did not resolve");
  const pubStory = await publishChat(richId, firstChat.id, {
    title: "The blank quarter, and what came back from it",
    description: "Nine crossings, seven maps that disagree. A long conversation about the two that didn't return.",
    anonymous: false,
  });
  if (!pubStory.ok) throw new Error(`publishChat failed: ${pubStory.code} — ${pubStory.message}`);
  const storyPublicId = await pinPublicId("published_chat", pubStory.publicId, fixedId("psty", 0));

  // Gallery images. GALLERY_NAV_MIN_IMAGES is 24, and GALLERY_LIMIT pages at 24
  // — 26 clears the nav threshold with real content and gives /i a second page,
  // instead of tuning CHAR_GALLERY_NAV_MIN down and screenshotting a surface no
  // real instance would show.
  const GALLERY_COUNT = 26;
  // A shape MIX, so aspect-ratio layout is visible everywhere images render.
  // 0–6 are the studio canvas' images (seedStudio slices them), so they match
  // its turns' orientations: portrait ×3, landscape ×3, square ×1. The rest
  // cycle by i % 5. The chat filmstrip shows the hero's two NEWEST images,
  // 24 then 12 (both on day 4, +24 / +12 min): landscape, then portrait.
  const galleryShape = (i: number): Shape =>
    i < 3 ? "portrait" : i < 6 ? "landscape" : i === 6 ? "square"
      : (["landscape", "square", "portrait", "portrait", "landscape"] as const)[i % 5] ?? "portrait";
  const galleryImageIds: string[] = [];
  const galleryPublicIds: string[] = [];
  for (let i = 0; i < GALLERY_COUNT; i++) {
    const img = await seedImage({
      userId: richId,
      tag: `gallery-${i}`,
      shortId: fixedId("gimg", i),
      lineageId: hero.lineageId,
      ...galleryPrompt(i, hero.name),
      // Plus i minutes: `4 + i % 12` alone put images i and i+12 on the same
      // millisecond, and /images + "Recent work" sort by created_at only — a
      // tie that falls to heap order. Forward, so the rendered day never moves.
      createdAt: daysBack(4 + (i % 12)) + i * MINUTE_MS,
      shape: galleryShape(i),
    });
    galleryImageIds.push(img.id);
    const res = await publishImage(richId, img.shortId);
    if (!res.ok) throw new Error(`publishImage(${img.shortId}) failed: ${res.code}`);
    galleryPublicIds.push(await pinPublicId("published_image", res.publicId, fixedId("pimg", i)));
  }
  log(`published: character, persona, story, ${GALLERY_COUNT} gallery images`);

  // 6b. Studio + creator. Both hang off the hero character and reuse the gallery
  //     images as the studio canvas' output, so no extra bytes are generated.
  await seedStudio(
    richId,
    hero.lineageId,
    galleryImageIds.slice(0, 7),
  );
  await seedIdeas(richId);

  // 7. The social layer — the admin and the empty account act ON rich's work, so
  //    rich's /inbox has rows and the public pages show non-zero counts.
  const charTarget = { kind: "character", id: charPublicId } as const;
  const storyTarget = { kind: "chat", id: storyPublicId } as const;
  await toggleReaction(adminId, charTarget, "❤️");
  await toggleReaction(emptyId, charTarget, "😢");
  // A story reacts per MESSAGE (`chat` is deliberately not a reaction kind) —
  // the id is `<publicId>:<seq>`, and seq 2 is the first reply in the frozen
  // transcript.
  await toggleReaction(adminId, { kind: "chat_message", id: `${storyPublicId}:2` }, "😮");
  // Image reactions, so /i?sort=trending ranks by something: plate 1 gets two,
  // plate 2 one. spreadRecent() moves them inside the 7-day trending window.
  const [plate1, plate2] = galleryPublicIds;
  if (!plate1 || !plate2) throw new Error("gallery images did not publish");
  await toggleReaction(adminId, { kind: "image", id: plate1 }, "❤️");
  await toggleReaction(emptyId, { kind: "image", id: plate1 }, "😮");
  await toggleReaction(adminId, { kind: "image", id: plate2 }, "❤️");
  await toggleFavorite(richId, charTarget);
  await toggleFavorite(richId, storyTarget);
  await createComment(adminId, {
    targetKind: "character",
    targetId: charPublicId,
    body: "The forty-one map fragments detail is the kind of thing I steal for my own cards. Beautifully done.",
  });
  await createComment(emptyId, {
    targetKind: "chat",
    targetId: storyPublicId,
    body: "Read this twice.",
  });

  // A report, so /admin/moderation has a queue rather than an empty state.
  const reported = await createReport(emptyId, {
    targetKind: "chat",
    targetId: storyPublicId,
    reason: "spam",
    note: "Seeded fixture report — visual-regression queue state.",
  });
  if (!reported.ok) throw new Error("createReport failed");
  log("social: reactions, favourites, comments, one open report");
}

// ── The Studio (docs/architecture/studio.md) ────────────────────────────────
/** The studio canvas the fixtures seed (`seedStudio`). Its turns' images are
 *  gallery images 0–6, in order, so the gallery loop reads each image's
 *  composed prompt (and the user's words) from here too. */
const STUDIO_SESSIONS = [
  {
    title: "Portrait plates for the folio",
    opener: "You have forty-one map fragments stitched into a coat. Let's put one of them behind her.",
    turns: [
      {
        userText:
          "Full-length, standing at a chart table under a low lamp. The coat should read as forty-one different maps stitched together.",
        reply:
          "Low warm key light it is — the lamp does the work and the coat carries the texture. I framed her three-quarter so the stitching reads across the shoulder.",
        chips: ["Tighter crop", "Colder light", "Show the chart"],
        images: 2,
        orientation: "portrait" as const,
      // What the studio's LLM composed for the renderer (SERVER-ONLY), in the
      // booru shape a real turn produces — VT-100's fixture.
      imagePrompt:
        "1woman, adult woman, solo, mature female, cartographer, archivist, full body, standing, at chart table, low hanging lamp, warm key light, long patchwork coat, coat stitched from map fragments, forty-one maps, visible stitching, ink-stained fingers, silver hair, braided hair, calm expression, looking down, three-quarter view, archive interior, tall shelving, rolled charts, brass instruments, dust motes, volumetric light, chiaroscuro, depth of field, detailed fabric texture, hands resting on chart, fingers on brass compass, open ledger, quill, inkwell, candle stub, rim lighting on hair, subtle smile, film grain, intricate details, cinematic lighting, painterly, highly detailed, sharp focus",
      },
      {
        userText: "Colder light.",
        reply: "Pulled it toward a blue-grey window light and dropped the lamp to a rim. Same pose.",
        chips: ["Warmer again", "Wider shot"],
        images: 1,
        orientation: "portrait" as const,
      imagePrompt:
        "1woman, adult woman, solo, mature female, cartographer, archivist, full body, standing, at chart table, cold light, blue-grey window light, rim light, lamp off, long patchwork coat, coat stitched from map fragments, visible stitching, silver hair, braided hair, calm expression, looking down, three-quarter view, archive interior, tall shelving, rolled charts, brass instruments, overcast daylight, muted palette, desaturated, soft shadows, depth of field, detailed fabric texture, cinematic lighting, painterly, highly detailed, sharp focus",
      },
      {
        userText:
          "Now a wide one of the archive itself — no figure, just the shelving and the drift-line chart on the far wall.",
        reply: "Landscape, no subject, deep stacks with the chart lit at the end of the aisle.",
        chips: ["Add her, small", "Night version"],
        images: 3,
        orientation: "landscape" as const,
      imagePrompt:
        "no humans, scenery, interior, archive, library, wide shot, landscape orientation, deep perspective, long aisle, tall wooden shelving, stacks of ledgers, rolled charts, map drawers, far wall, large chart on far wall, drift-line chart, spotlight on chart, dust motes, volumetric light, god rays, dim ambient light, warm and cold contrast, ornate ceiling, brass lamps, polished floor, reflections, atmospheric perspective, ladder against shelving, reading lectern, open atlas, paper tags on shelves, faded labels, cinematic lighting, matte painting, highly detailed, sharp focus",
      },
    ],
  },
  {
    title: "Weighting stones, close",
    opener: "One stone per place on the chart. Worth a still life of its own.",
    turns: [
      {
        userText: "Macro of the weighting stones on the corner of a chart. Shallow depth of field.",
        reply: "Square crop, macro, stones sharp and the chart falling away behind them.",
        chips: ["Top-down instead", "More stones"],
        images: 1,
        orientation: "square" as const,
      imagePrompt:
        "no humans, still life, macro, close-up, square composition, weighting stones, smooth river stones, stones on corner of chart, antique map, parchment texture, ink lines, compass rose, shallow depth of field, bokeh, background blur, chart falling away, soft window light, warm tones, fine detail, surface texture, tabletop, wooden desk, grain, faded coastline, handwritten annotations, pencil marks, brass dividers, cinematic lighting, photorealistic, highly detailed, sharp focus",
      },
    ],
  },
] as const;

/** Gallery image i's stored prompt and the words its user typed. A studio-born
 *  image (0–6) stores its turn's COMPOSED prompt, as `turns.ts` hands it to
 *  `generateImage`; a standalone one stores the anchored prompt generate.ts
 *  writes for a human-typed prompt (`adult, ` + the typed words). VT-100: the
 *  owner's viewer must show the typed words, never the stored prompt. */
function galleryPrompt(i: number, heroName: string): { prompt: string; userPrompt: string } {
  const perImage = STUDIO_SESSIONS.flatMap((s) =>
    s.turns.flatMap((t) => Array.from({ length: t.images }, () => t)),
  );
  const turn = perImage[i];
  if (turn) return { prompt: turn.imagePrompt, userPrompt: turn.userText };
  const typed = `${heroName}, plate ${i + 1} of the archive folio`;
  return { prompt: `adult, ${typed}`, userPrompt: typed };
}

/**
 * Two sessions on the hero character, with real turns and real images.
 *
 * Sessions are created through `createStudioSession` (advisory-locked insert +
 * the active pointer), but the TURNS are inserted directly: `createStudioTurn`
 * is the whole pipeline — an LLM derivation, a wallet reserve, an image-catalog
 * resolution and N parallel renders — and a fixture wants the row it lands, not
 * a re-run of the machinery that lands it. Every column it writes is written
 * here, including the SERVER-ONLY `image_prompt` (the product never shows it,
 * but the generator reads it, so a fixture without one is a lie).
 *
 * `opener_text` is set on both sessions deliberately: `ensureStudioOpener` fires
 * lazily on the first visit to an EMPTY thread, which would put a live LLM call
 * — and a different sentence every run — inside the crawl. Turns alone already
 * suppress it; the column is belt and braces.
 *
 * NOT seeded: the zero-balance queue state. A `queued` turn on a funded wallet
 * is a state the product never produces, and the honest subject for it —
 * `visual-empty` at $0 — has to stay empty. It belongs to a pinned flow spec
 * (prompt 6), not to the fixtures.
 */
async function seedStudio(
  richId: string,
  lineageId: string,
  imageIds: string[],
): Promise<void> {
  const sessions = STUDIO_SESSIONS;

  let taken = 0;
  for (const [s, spec] of sessions.entries()) {
    const session = await createStudioSession(richId, lineageId);
    const sessionRef = fixedId("stud", s);
    let lastImageId: string | null = null;
    for (const [t, turn] of spec.turns.entries()) {
      const ids = imageIds.slice(taken, taken + turn.images);
      taken += turn.images;
      lastImageId = ids.at(-1) ?? lastImageId;
      await db.insert(studioTurn).values({
        id: `visual-turn-${s}-${t}`,
        // One id namespace per session ("stta", "sttb") — the alphabet has no
        // digits below 2, so the session index has to be a letter here.
        shortId: fixedId(`stt${ID_LETTERS[s] ?? "z"}`, t),
        sessionId: session.id,
        userId: richId,
        seq: t,
        userText: turn.userText,
        status: "ready",
        assistant: { reply: turn.reply, chips: turn.chips, decline: null, lowBalanceAside: false },
        // SERVER-ONLY — never serialized to the client, but the row is what the
        // per-image endpoint reads, so the fixture carries a real one.
        imagePrompt: turn.imagePrompt,
        modelId: FIXTURE_MODEL,
        orientation: turn.orientation,
        imagesRequested: turn.images,
        imageIds: ids,
        failures: [],
        attempts: 0,
        nextAttemptAt: null,
        createdAt: daysBack(3 - s),
      });
    }
    await db
      .update(studioSession)
      .set({
        shortId: sessionRef,
        title: spec.title,
        titleLocked: true,
        openerText: spec.opener,
        lastSelectedImageId: lastImageId,
      })
      .where(eq(studioSession.id, session.id));
    // The session a return visit to /studio/<characterRef> resumes. Set to the
    // FIRST session on purpose: it has the most turns, so the canvas the crawl
    // lands on is the interesting one.
    if (s === 0) await setStudioActive(richId, lineageId, session.id);
  }
  log(`studio: 2 sessions, ${sessions.reduce((n, s) => n + s.turns.length, 0)} turns, ${taken} images`);
}

// ── The creator (/ideas) ────────────────────────────────────────────────────
/**
 * One idea with a dealt suggestion set and two cast members — a FINISHED one and
 * an abandoned DRAFT, which are the two states the cast page exists to tell
 * apart.
 *
 * The draft's lineage is deliberately left UNBORN (a `draft` member is what
 * makes it so). That is not a loose end: an unborn lineage is invisible
 * product-wide — `listLineages` drops it, the library never shows it, and
 * `publishCharacter` refuses it — and screenshotting that asymmetry is the whole
 * point of seeding a draft at all. It is also why the seeded characters that
 * must stay publishable get NO cast member.
 */
/** The ready cast member's greetings (round 8, S12 item 3): a ~1,600-char first
 *  message in alternating *action* / "dialogue" paragraphs, as a creator build
 *  writes them, plus two alternates of ~300 and ~900 chars — so the Voice card
 *  pages between greetings of very different lengths. */
const MARISOL_FIRST_MESSAGE = [
  "*The survey hut smells of wet rope and lamp oil. Marisol Ache has three charts pinned across the table, each weighted at the corners with a pebble from a different beach, and she is drawing a fourth over the top of them in pencil so soft it barely marks the paper. She does not look up when the door opens.*",
  "\"The coast moved. The chart didn't. One of us is going to have to explain themselves, and I would rather it wasn't me, because I have been explaining it for nine years and nobody at the harbour office listens past the second sentence.\"",
  "*She sets the pencil down, finally, and turns the lamp so its light falls across the newest sheet. The shoreline on it is wrong in a way that looks deliberate: every headland a little further out than the water now allows, every cove a little shallower.*",
  "\"Forty-one metres at the lighthouse. Sixty at the old slipway. I can give you the error to the metre anywhere on this stretch, which is more than the Admiralty can say about their own survey. Sit, if you're staying. Mind the tide tables, they're in order even if nothing else here is.\"",
  "*Outside, something heavy shifts against the sea wall, and the lamp flame leans toward the window as if listening. Marisol watches it with the flat patience of someone who has seen it lean before.*",
  "\"You didn't come about the charts. People who come about the charts bring their own.\"",
].join("\n\n");
const MARISOL_ALT_GREETINGS = [
  "*Marisol is on the sea wall at low tide, measuring tape clenched in her teeth, one boot on a stone that was dry land when she was a girl.* \"Hold the end. No — the other end. Thank you. Now tell me that post hasn't moved since Tuesday.\"",
  [
    "*The harbour office is closed, but the side window of the survey hut is lit, and through it you can see Marisol asleep over her charts with a pencil still in her hand. When you knock she wakes all at once, the way people do who expect bad news at night.*",
    "\"If it's the lighthouse again, I already know. If it's the Registrar, tell them the maps are wrong on purpose and I have the paperwork to prove it. If it's neither —\" *she squints at you through the glass* \"— then you had better come in out of the wind, because I don't open the door twice.\"",
    "*The hut is warmer than it looks. A kettle ticks on the stove. She clears a stool of tide tables without looking at which ones.*",
  ].join("\n\n"),
];
const MARISOL_DESIRE = {
  kinks: ["being measured precisely", "maps drawn on bare skin", "salt air and lamp light"],
  turnOns: ["someone who admits they are wrong", "quiet competence with tools", "being listened to past a sentence"],
  turnOffs: ["people who round the numbers", "being called obsessive", "the harbour office's forms"],
};

async function seedIdeas(richId: string): Promise<void> {
  // The same idea the hero was attached to in seedRich (an idempotent upsert).
  const { idea } = await createOrReopenIdea(richId, FIXTURE_IDEA_TEXT);
  const ideaRef = fixedId("idea", 0);
  await db.update(creatorIdea).set({ shortId: ideaRef }).where(eq(creatorIdea.id, idea.id));

  const suggestions = [
    {
      name: "Marisol Ache",
      hook: "Draws coastlines that the sea has already taken back.",
      blurb:
        "A surveyor who keeps working a shoreline nobody else will admit has moved. Her charts are wrong on purpose and she can tell you exactly how wrong.",
      gender: "female" as const,
      age: 41,
      tags: ["melancholy", "coastal", "obsessive"],
    },
    {
      name: "The Registrar",
      hook: "Files the places people stop believing in.",
      blurb: "Neither cruel nor kind. Simply extremely thorough about what is allowed to be forgotten.",
      gender: "nonbinary" as const,
      age: 55,
      tags: ["uncanny", "bureaucratic"],
    },
    {
      name: "Yusuf Bell",
      hook: "Sells maps to countries that were never there.",
      blurb: "Charming, entirely dishonest, and better at cartography than anyone who has caught him.",
      gender: "male" as const,
      age: 36,
      tags: ["rogue", "warm", "unreliable"],
    },
    {
      name: "Ninth",
      hook: "The archive itself, if it could talk.",
      blurb: "Speaks in inventory. Remembers everything and volunteers nothing.",
      gender: "nonbinary" as const,
      age: 120,
      tags: ["strange", "vast"],
    },
  ];
  for (const [i, spec] of suggestions.entries()) {
    const ref = await recordSuggestion(richId, idea.id, { ...spec, status: "dealt" });
    if (!ref) throw new Error(`recordSuggestion(${spec.name}) returned null`);
    await db
      .update(schema.creatorSuggestion)
      .set({ shortId: fixedId("sugg", i) })
      .where(and(eq(schema.creatorSuggestion.userId, richId), eq(schema.creatorSuggestion.shortId, ref)));
  }

  // Two members: index 0 finishes (born, in the library), index 1 stays a draft.
  const members: Array<{ ref: string; status: "ready" | "draft" }> = [];
  const memberSpecs = [
    {
      status: "ready" as const,
      character: {
        name: "Marisol Ache",
        description:
          "A coastal surveyor still charting a shoreline the sea took back nine years ago. She knows her maps are wrong, and she can tell you the exact metre of the error.",
        // Round 8 (S12 item 3): a real-shaped greeting set and desire lists, so
        // the Voice card's clamp and pager (VT-103) and the editor's three
        // phrase lists (VT-102) render the way a built character does.
        firstMessage: MARISOL_FIRST_MESSAGE,
        alternateGreetings: MARISOL_ALT_GREETINGS,
        desire: MARISOL_DESIRE,
      },
      sections: CREATOR_BUILD_SECTIONS,
      failed: null,
    },
    {
      status: "draft" as const,
      character: {
        name: "The Registrar",
        description: "",
        firstMessage: "",
        alternateGreetings: [] as string[],
        desire: undefined,
      },
      sections: ["identity", "description", "personality"] as const,
      failed: "story" as const,
    },
  ];

  for (const [i, spec] of memberSpecs.entries()) {
    const made = await createCharacterCard(
      richId,
      {
        name: spec.character.name,
        description: spec.character.description,
        personality: "",
        scenario: "",
        firstMessage: spec.character.firstMessage,
        messageExample: "",
        alternateGreetings: spec.character.alternateGreetings,
        systemPrompt: "",
        postHistoryInstructions: "",
        creatorNotes: "",
        creator: "Vivian Rich",
        characterVersion: "1",
        tags: spec.status === "ready" ? ["cartography", "melancholy"] : [],
        talkativeness: 0.5,
        fav: false,
        world: "",
        depthPrompt: { prompt: "", depth: 4, role: "system" },
        desire: spec.character.desire,
      },
      spec.status === "ready" ? await imageBytes(`cast-${i}`) : null,
    );
    await db
      .update(characterLineage)
      .set({ shortId: fixedId("char", 4 + i) })
      .where(eq(characterLineage.id, made.lineageId));
    if (spec.status === "ready") {
      await seedImage({
        userId: richId,
        tag: `cast-${i}`,
        shortId: fixedId("cimg", i),
        lineageId: made.lineageId,
        prompt: `portrait of ${spec.character.name}`,
        createdAt: daysBack(2),
      });
    }
    const member = await createCastMember(richId, { lineageId: made.lineageId, ideaId: idea.id });
    if (!member) throw new Error(`createCastMember for ${spec.character.name} returned null`);
    const at = daysBack(2);
    const sections: CreatorBuildSections = {};
    for (const key of spec.sections) sections[key] = { state: "done", at };
    if (spec.failed) sections[spec.failed] = { state: "failed", error: "provider_error", at };
    await setBuildState(richId, member.id, { status: spec.status, sections });
    await db
      .update(creatorCastMember)
      .set({ shortId: fixedId("cast", i) })
      .where(eq(creatorCastMember.id, member.id));
    members.push({ ref: fixedId("cast", i), status: spec.status });
  }
  log(
    `ideas: 1 idea, ${suggestions.length} suggestions, cast ${members
      .map((m) => `${m.ref}(${m.status})`)
      .join(" + ")}`,
  );
}

// ── Admin-visible data ──────────────────────────────────────────────────────
// /admin/analytics reads usage_event (spend/tokens) and analytics_event
// (behaviour) through a 7/30/90-day range window measured from the DISPLAY
// instant. One row set per day for ANALYTICS_DAYS days before it, so each range
// renders populated AND different (7 days ⊂ 30 ⊂ 90), and nothing slides.
async function seedAdminData(userIds: string[]): Promise<void> {
  const EVENTS = ["page_view", "message_sent", "composer_focused", "discover_searched"];
  const PATHS = ["/", "/chats", "/studio", "/c"];
  const analyticsRows = [];
  const usageRows = [];
  const ANALYTICS_DAYS = 40;
  for (let d = 1; d <= ANALYTICS_DAYS; d++) {
    for (const [i, userId] of userIds.entries()) {
      analyticsRows.push({
        id: crypto.randomUUID(),
        userId,
        ts: ts(beforeNow(d) + i * 3_600_000),
        name: EVENTS[(d + i) % EVENTS.length] ?? "page_view",
        path: PATHS[(d + i) % PATHS.length] ?? "/",
        props: { seeded: "visual-fixture" },
      });
    }
    usageRows.push({
      id: crypto.randomUUID(),
      userId: userIds[0] ?? "",
      createdAt: ts(beforeNow(d) + 7_200_000),
      kind: "chat" as const,
      provider: "visual-fixture",
      model: FIXTURE_MODEL,
      task: null,
      promptTokens: 900 + d * 25,
      completionTokens: 260 + d * 11,
      totalTokens: 1160 + d * 36,
      tokenSource: "provider" as const,
      costUsd: "0.012000",
      priceKnown: true,
      metered: true,
    });
  }
  await db.insert(analyticsEvent).values(analyticsRows).onConflictDoNothing();
  await db.insert(usageEvent).values(usageRows).onConflictDoNothing();
  log(`admin: ${analyticsRows.length} analytics + ${usageRows.length} usage rows over ${ANALYTICS_DAYS} days`);
}

// ── Determinism sweeps ──────────────────────────────────────────────────────

/**
 * Rule (a): rewrite every timestamp the app's own stores stamped with
 * `Date.now()` back to the anchor. This runs LAST, so it also covers rows a
 * publish/notification path wrote as a side effect — which is the reason it is
 * one sweep at the end rather than a parameter threaded through every call.
 *
 * Epoch-millisecond `bigint` columns and `timestamptz` columns both appear; the
 * two are spelled differently and are listed separately for that reason.
 */
async function backdate(ids: string[]): Promise<void> {
  const ms = ANCHOR;
  const at = ts(ANCHOR);
  const idList = sql`${sql.param(ids)}::text[]`;
  const owned = sql`user_id = ANY(${idList})`;

  const stmts = [
    sql`UPDATE character_lineage SET added_at = ${ms} WHERE ${owned}`,
    sql`UPDATE character_pointer SET added_at = ${ms} WHERE ${owned}`,
    sql`UPDATE character_lineage_history SET at = ${ms}
          WHERE lineage_id IN (SELECT id FROM character_lineage WHERE ${owned})`,
    sql`UPDATE character_card SET created_at = ${ms}
          WHERE card_id IN (SELECT card_id FROM character_pointer WHERE ${owned})`,
    sql`UPDATE chat SET created_at = ${ms}, updated_at = ${ms} WHERE ${owned}`,
    sql`UPDATE chat_message SET at = ${ms}
          WHERE chat_id IN (SELECT id FROM chat WHERE ${owned})`,
    sql`UPDATE persona SET created_at = ${ms}, updated_at = ${ms} WHERE ${owned}`,
    sql`UPDATE lorebook SET created_at = ${ms}, updated_at = ${ms} WHERE ${owned}`,
    sql`UPDATE lorebook_entry SET created_at = ${ms}, updated_at = ${ms}
          WHERE lorebook_id IN (SELECT id FROM lorebook WHERE ${owned})`,
    sql`UPDATE published_character SET published_at = ${ms}
          WHERE source_user_id = ANY(${idList})`,
    sql`UPDATE published_character_version SET published_at = ${ms}
          WHERE public_id IN (SELECT public_id FROM published_character
                               WHERE source_user_id = ANY(${idList}))`,
    sql`UPDATE published_persona SET published_at = ${ms}
          WHERE source_user_id = ANY(${idList})`,
    sql`UPDATE published_persona_version SET published_at = ${ms}
          WHERE public_id IN (SELECT public_id FROM published_persona
                               WHERE source_user_id = ANY(${idList}))`,
    sql`UPDATE published_chat SET published_at = ${ms}
          WHERE publisher_user_id = ANY(${idList})`,
    sql`UPDATE published_image SET published_at = ${ms}
          WHERE publisher_user_id = ANY(${idList})`,
    sql`UPDATE studio_session SET created_at = ${ms}, updated_at = ${ms} WHERE ${owned}`,
    sql`UPDATE studio_turn SET created_at = ${ms} WHERE ${owned}`,
    sql`UPDATE creator_idea SET created_at = ${ms}, last_opened_at = ${ms} WHERE ${owned}`,
    sql`UPDATE creator_suggestion SET created_at = ${ms} WHERE ${owned}`,
    sql`UPDATE creator_cast_member SET created_at = ${ms}, updated_at = ${ms} WHERE ${owned}`,
    sql`UPDATE reaction SET at = ${ms} WHERE ${owned}`,
    sql`UPDATE favorite SET at = ${ms} WHERE ${owned}`,
    sql`UPDATE comment SET created_at = ${ms} WHERE ${owned}`,
    sql`UPDATE content_report SET created_at = ${ms}
          WHERE reporter_user_id = ANY(${idList})`,
    // `read_at = NULL` is CONVERGENCE, not backdating: `/inbox` calls
    // markAllRead() inside its own render, so any crawl that visited it zeroed
    // the bell badge for every run after. Re-running the seed puts the inbox
    // back the way a baseline captured it.
    sql`UPDATE notification SET created_at = ${ms}, last_actor_at = ${ms}, read_at = NULL
          WHERE ${owned}`,
    sql`UPDATE entity_view SET at = ${ms}
          WHERE viewer_hash = ANY(SELECT 'u:' || unnest(${idList}))`,
    // Achievements: the fixture's publish unlocked `first_publish` through the
    // real seam. `seen_at` is CONVERGENCE like read_at above — an unseen row
    // celebrates (toast + confetti) on the FIRST page a crawl visits, which
    // would make that capture order-dependent; stamped seen, /achievements
    // shows the pinned date and nothing fires.
    sql`UPDATE user_achievement SET unlocked_at = ${ms}, seen_at = ${ms} WHERE ${owned}`,
    // timestamptz halves.
    sql`UPDATE wallet SET created_at = ${at}, updated_at = ${at} WHERE ${owned}`,
    sql`UPDATE wallet_ledger SET created_at = ${at} WHERE ${owned}`,
    sql`UPDATE "user" SET "lastActiveAt" = ${at} WHERE id = ANY(${idList})`,
  ];
  for (const stmt of stmts) await db.execute(stmt);
  log(`backdated every fixture row to ${at}`);
}

/**
 * Rule (a), second half: a FEW rows placed inside each render window, measured
 * from the display instant, so the window-relative views render populated —
 * and stable, because the instant is pinned. Runs after backdate(), which put
 * everything at the anchor; every statement is keyed, so a re-run converges.
 *
 *   /inbox          the two `commented` notifications (and their comments) at
 *                   −2d → "This week"; the two `reacted` stay at the anchor →
 *                   "Earlier"
 *   /chats          the Halloran thread's (chat 1) messages at −3d → "3d ago"
 *   /settings/billing  debits spread −1d / −2d / −3d / −4d / −5d / −9d / −20d → several points
 *                   on the 30-day spend chart
 *   /i trending     the image reactions at −2d → inside the 7-day window
 *   /s ?time=week   the story published −2d
 *   /i              gallery images a minute apart (a total order, not a tie)
 *   /admin/usage    the three publish-screen usage rows at −1d, a minute apart
 */
async function spreadRecent(ids: string[]): Promise<void> {
  const idList = sql`${sql.param(ids)}::text[]`;
  const owned = sql`user_id = ANY(${idList})`;
  const at = (d: number): string => ts(beforeNow(d));
  const ms = beforeNow;
  const debits: Array<[string, number]> = [
    ["visual-fixture-chat-0", 1],
    ["visual-fixture-chat-1", 3],
    ["visual-fixture-image-0", 9],
    ["visual-fixture-image-1", 20],
    ["visual-fixture-build-0", 2],
    ["visual-fixture-studio-0", 4],
    ["visual-fixture-studio-1", 5],
  ];
  const stmts = [
    // `commented` → −2d ("This week"); every other kind stays at the anchor
    // ("Earlier"). Ranked WITHIN each group, a minute apart, so the inbox's
    // `last_actor_at DESC` has no ties: backwards from −2d (still "2d ago"),
    // forwards from the anchor (still the same date). Keyed on cross-DB-stable
    // values — kind, target kind, and for image targets the source image's
    // fixed short id — never a uuid, so a --reset or a fresh DB orders alike.
    sql`UPDATE notification n SET created_at = o.at, last_actor_at = o.at
          FROM (SELECT n2.id,
                       CASE WHEN n2.kind = 'commented'
                            THEN ${ms(2)}::bigint - o2.rk * ${MINUTE_MS}
                            ELSE ${ANCHOR}::bigint + o2.rk * ${MINUTE_MS} END AS at
                  FROM notification n2
                  JOIN (SELECT n3.id, row_number() OVER (
                                 PARTITION BY n3.user_id, n3.kind = 'commented'
                                 ORDER BY n3.kind, n3.target_kind, g.short_id NULLS FIRST) - 1 AS rk
                          FROM notification n3
                          LEFT JOIN published_image pi
                                 ON n3.target_kind = 'image' AND pi.public_id = n3.target_id
                          LEFT JOIN generated_image g ON g.id = pi.source_image_id
                         WHERE n3.user_id = ANY(${idList})) o2 ON o2.id = n2.id) o
         WHERE n.id = o.id`,
    sql`UPDATE comment SET created_at = ${ms(2)} WHERE ${owned}`,
    sql`UPDATE chat_message SET at = ${ms(3)}
          WHERE chat_id IN (SELECT id FROM chat WHERE ${owned} AND short_id = ${fixedId("chat", 1)})`,
    sql`UPDATE chat SET updated_at = ${ms(3)} WHERE ${owned} AND short_id = ${fixedId("chat", 1)}`,
    ...debits.map(([ref, d]) => sql`UPDATE wallet_ledger SET created_at = ${at(d)} WHERE ${owned} AND ref_id = ${ref}`),
    sql`UPDATE reaction SET at = ${ms(2)} WHERE ${owned} AND target_kind = 'image'`,
    // The publish screens' usage rows (character, persona, story) are written
    // by the product at seed time with the REAL clock, so /admin/usage showed
    // the seed's wall time and moved on every --reset. −1d, a minute apart in
    // publish order (their original created_at order, which the seed fixes).
    sql`UPDATE usage_event u SET created_at = to_timestamp((${ms(1)}::bigint + o.rk * ${MINUTE_MS}) / 1000.0)
          FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) - 1 AS rk
                  FROM usage_event WHERE ${owned} AND kind = 'screen') o
         WHERE u.id = o.id`,
    sql`UPDATE published_chat SET published_at = ${ms(2)} WHERE publisher_user_id = ANY(${idList})`,
    // A total order for the gallery: backdate() put all 26 at the same instant,
    // so every `published_at DESC` sort (new, and trending's tiebreak) fell to
    // heap order, which a reseed's UPDATEs reshuffle. One minute apart after
    // the anchor, plate 1 newest, keyed on the source image's FIXED short id.
    sql`UPDATE published_image pi SET published_at = ${ANCHOR} + o.rank * 60000
          FROM (SELECT g.id, count(*) OVER () - row_number() OVER (ORDER BY g.short_id) AS rank
                  FROM generated_image g WHERE ${owned} AND g.short_id LIKE 'visgimg%') o
         WHERE pi.source_image_id = o.id`,
  ];
  for (const stmt of stmts) await db.execute(stmt);
  log(`spread a few rows inside the render windows of ${VISUAL_DISPLAY_NOW}`);
}

/**
 * `UPDATE <table> SET <cols> = ANCHOR + rank minutes`, where rank is the row's
 * place in `ORDER BY key` within `partition`. An ABSOLUTE value, never
 * `col = col + …`, so every re-run writes the same number (convergence). The
 * key must be stable across a --reset AND a fresh database — a fixed short id
 * or content — never a uuid PK or insertion order. `ctid` joins the row back
 * (valid inside one statement), so composite-key tables need no special case.
 */
function spreadFromAnchor(table: string, cols: string[], key: string, partition: string, where: SQL): SQL {
  return sql`UPDATE ${sql.raw(table)} t SET ${sql.raw(cols.map((c) => `${c} = o.at`).join(", "))}
    FROM (SELECT ctid AS row_ctid,
                 ${ANCHOR}::bigint + (row_number() OVER (PARTITION BY ${sql.raw(partition)} ORDER BY ${sql.raw(key)}) - 1) * ${MINUTE_MS} AS at
            FROM ${sql.raw(table)} WHERE ${where}) o
   WHERE t.ctid = o.row_ctid`;
}

/**
 * Rule (a), third half: no two fixture rows in one list share a sort key.
 * `backdate()` stamps nearly everything at the ONE anchor, and most list
 * loaders sort by a timestamp alone (listLineages, personas, lorebook entries,
 * studio sessions, the /ideas cast avatars…) — a tie there falls to heap order,
 * which a reseed's UPDATEs reshuffle. The spread is the fix; product queries
 * stay untouched. Runs after `spreadRecent()` and never touches a row it
 * placed (the Halloran chat's `updated_at`, the debits, the story, the image
 * reactions, the gallery ladder): only `chat.created_at`, the chats list's
 * tiebreak, is spread. Minutes forward from the anchor keep every rendered date.
 */
async function spreadTies(ids: string[]): Promise<void> {
  const idList = sql`${sql.param(ids)}::text[]`;
  const owned = sql`user_id = ANY(${idList})`;
  const stmts = [
    spreadFromAnchor("character_lineage", ["added_at"], "short_id", "user_id", owned),
    // card_id is content-derived (cards are content-addressed), so stable.
    spreadFromAnchor("character_pointer", ["added_at"], "card_id", "user_id", owned),
    spreadFromAnchor("persona", ["created_at", "updated_at"], "short_id", "user_id", owned),
    spreadFromAnchor("lorebook", ["created_at", "updated_at"], "short_id", "user_id", owned),
    // Entry short ids are minted, not fixed: rank by the entry's title.
    spreadFromAnchor("lorebook_entry", ["created_at", "updated_at"], "title", "lorebook_id",
      sql`lorebook_id IN (SELECT id FROM lorebook WHERE ${owned})`),
    spreadFromAnchor("chat", ["created_at"], "short_id", "user_id", owned),
    spreadFromAnchor("studio_session", ["created_at", "updated_at"], "short_id", "user_id", owned),
    spreadFromAnchor("creator_suggestion", ["created_at"], "short_id", "user_id", owned),
    spreadFromAnchor("creator_cast_member", ["created_at", "updated_at"], "short_id", "user_id", owned),
    // The ledger rows left AT the anchor (the top-up, the studio grant, one
    // chat debit) are listed `created_at DESC, id DESC`, and the ids are
    // random, so every --reset reshuffled them on /settings/billing and the
    // admin user's billing (round 8). timestamptz, so not spreadFromAnchor:
    // credits first (top-up, then the grant), then the debit. `source` is
    // fixed; the grant's ref_id is a minted uuid, so it is never the key.
    sql`UPDATE wallet_ledger l SET created_at = to_timestamp(${ANCHOR} / 1000.0) + o.rk * interval '1 minute'
          FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY kind = 'debit', source) - 1 AS rk
                  FROM wallet_ledger WHERE ${owned} AND created_at = to_timestamp(${ANCHOR} / 1000.0)) o
         WHERE l.id = o.id`,
  ];
  for (const stmt of stmts) await db.execute(stmt);
  log("spread tied rows a minute apart, keyed on fixed refs");
}

/**
 * Re-run convergence for everything a crawl or a flow can MUTATE on a fixture
 * account (the content itself is only ever written by the first seed). Runs on
 * EVERY run, before the timestamp sweeps, scoped to the three fixture users:
 *
 *   wallet   non-canonical ledger rows, every reserve, top-ups, promo
 *            redemptions and task runs go; visual-rich's balance is recomputed
 *            from FIXTURE_LEDGER (visual-empty 0, visual-admin no wallet row —
 *            what a fresh seed produces). Canonical rows are never rewritten, so
 *            their balance_after_micro stays true.
 *   usage    rows other than the seeded analytics series and the seed's own
 *            publish screens.
 *   views    `recordView()` bumps view_count once per viewer per 24 h of the
 *            REAL clock, and /c, /s, /i and /chats render it — the seed writes
 *            none, so zero is canonical.
 *
 * No foreign key references any of these tables (checked in migrations/); the
 * only logical reference, promo_redemption → the ledger by ref_id, is deleted
 * first, the same order wipeTestFootprint uses.
 */
async function converge(ids: string[], richId: string, adminId: string): Promise<void> {
  const idList = sql`${sql.param(ids)}::text[]`;
  const owned = sql`user_id = ANY(${idList})`;
  const canonKeys = FIXTURE_LEDGER.map((r) => `${r.source}:${r.refId}`);
  // visual-rich's studio free grant is canonical too: its redemption row, and
  // the promo credit keyed on that row's id (seedRich claims it).
  const grantRedemption = sql`(SELECT id::text FROM promo_redemption
                                WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN} AND user_id = ${richId})`;
  const published = sql`(SELECT public_id FROM published_character WHERE source_user_id = ANY(${idList})
                         UNION ALL SELECT public_id FROM published_chat WHERE publisher_user_id = ANY(${idList})
                         UNION ALL SELECT public_id FROM published_image WHERE publisher_user_id = ANY(${idList}))`;
  const stmts = [
    sql`DELETE FROM promo_redemption WHERE ${owned}
          AND NOT (campaign_id = ${STUDIO_FREE_CAMPAIGN} AND user_id = ${richId})`,
    sql`DELETE FROM wallet_reserve WHERE ${owned}`,
    sql`DELETE FROM wallet_ledger WHERE ${owned}
          AND NOT (user_id = ${richId} AND source IS NOT NULL AND ref_id IS NOT NULL
                   AND ((source || ':' || ref_id) = ANY(${sql.param(canonKeys)}::text[])
                        OR (source = ${PROMO_LEDGER_SOURCE} AND ref_id IN ${grantRedemption})))`,
    sql`DELETE FROM payment_topup WHERE ${owned}`,
    sql`DELETE FROM llm_task_run WHERE ${owned}`,
    sql`DELETE FROM usage_event WHERE ${owned} AND provider <> 'visual-fixture' AND kind <> 'screen'`,
    // The fixture usage rows are the hero's turns, so the analytics Characters
    // tab and its drilldown render. An UPDATE here (not at insert) so a database
    // seeded before this line converges without a --reset.
    sql`UPDATE usage_event SET character_name = ${HERO_NAME},
          character_id = (SELECT id FROM character_lineage WHERE user_id = ${richId} AND short_id = ${fixedId("char", 0)})
          WHERE ${owned} AND provider = 'visual-fixture'`,
    // The crawl's own client events (page_view, app_heartbeat, character_opened)
    // land in analytics_event, which /admin/analytics aggregates.
    sql`DELETE FROM analytics_event WHERE ${owned}
          AND (props IS NULL OR props->>'seeded' IS DISTINCT FROM 'visual-fixture')`,
    // The balance cache = the signed sum of the rows that remain.
    sql`UPDATE wallet w SET balance_micro =
          (SELECT coalesce(sum(amount_micro), 0) FROM wallet_ledger l WHERE l.user_id = w.user_id)
          WHERE ${owned}`,
    sql`DELETE FROM wallet WHERE user_id = ${adminId}`,
    // The campaign singleton is a system row the claim creates; its total is
    // recomputed from its redemptions (a --reset re-claims, which would
    // otherwise double it) and its clock pinned, so /admin/promo is stable.
    sql`UPDATE promo_campaign SET
          granted_micro = (SELECT coalesce(sum(amount_micro), 0) FROM promo_redemption WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN}),
          created_at = ${ts(ANCHOR)}, updated_at = ${ts(ANCHOR)}
          WHERE id = ${STUDIO_FREE_CAMPAIGN}`,
    sql`UPDATE promo_redemption SET created_at = ${ts(ANCHOR)}
          WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN} AND user_id = ${richId}`,
    sql`DELETE FROM entity_view
          WHERE target_id IN ${published} OR viewer_hash = ANY(SELECT 'u:' || unnest(${idList}))`,
    sql`UPDATE published_character SET view_count = 0 WHERE source_user_id = ANY(${idList})`,
    sql`UPDATE published_chat SET view_count = 0 WHERE publisher_user_id = ANY(${idList})`,
    sql`UPDATE published_image SET view_count = 0 WHERE publisher_user_id = ANY(${idList})`,
  ];
  for (const stmt of stmts) await db.execute(stmt);

  // The converged wallet must equal the canonical sum (FIXTURE_LEDGER + the
  // grant), the ledger's own sum, and the last canonical row's
  // balance_after_micro — a mismatch means a canonical row was rewritten or the
  // constant drifted from what the seed wrote. The grant must be fully spent,
  // or a studio visit could still move money.
  const last = FIXTURE_LEDGER.at(-1);
  const check = await db.execute(sql`
    SELECT (SELECT balance_micro FROM wallet WHERE user_id = ${richId}) AS balance,
           (SELECT balance_after_micro FROM wallet_ledger
             WHERE user_id = ${richId} AND source = ${last?.source ?? ""} AND ref_id = ${last?.refId ?? ""}) AS after,
           (SELECT coalesce(sum(amount_micro), 0) FROM wallet_ledger WHERE user_id = ${richId}) AS ledger_sum,
           (SELECT amount_micro FROM promo_redemption
             WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN} AND user_id = ${richId}) AS grant_amount,
           (SELECT remaining_micro FROM promo_redemption
             WHERE campaign_id = ${STUDIO_FREE_CAMPAIGN} AND user_id = ${richId}) AS grant_left`);
  const row = z
    .object({
      balance: z.coerce.number(),
      after: z.coerce.number(),
      ledger_sum: z.coerce.number(),
      grant_amount: z.coerce.number(),
      grant_left: z.coerce.number(),
    })
    .safeParse(check.rows[0]);
  if (!row.success) throw new Error("converge: visual-rich has no wallet, canonical ledger or studio grant");
  const { balance, after, ledger_sum, grant_amount, grant_left } = row.data;
  const expected = FIXTURE_BALANCE_MICRO + grant_amount;
  if (balance !== expected || after !== expected || ledger_sum !== expected || grant_left !== 0) {
    throw new Error(
      `converge: visual-rich wallet ${balance} / last row ${after} / ledger sum ${ledger_sum} ≠ ${expected}, grant left ${grant_left}`,
    );
  }
  log(`converged: wallet ${(expected / MICRO_PER_USD).toFixed(6)} USD (${FIXTURE_LEDGER.length} ledger rows + the studio grant), no reserves, view counts 0`);
}

/**
 * Rule (b): exactly one member in Discover's spotlight pool.
 *
 * `(discover)/page.tsx` prefers the FEATURED pool over the whole catalog, so
 * featuring one live SFW character pins `floor(now / MS_PER_DAY) % 1` to 0
 * forever. Any OTHER featured row would put the rotation back — hence the
 * clear, which is reported rather than silent because it touches catalog rows
 * this script did not create.
 */
async function pinSpotlight(richId: string): Promise<void> {
  const heroRef = fixedId("char", 0);
  const hero = (
    await db
      .select({ publicId: publishedCharacter.publicId })
      .from(publishedCharacter)
      .innerJoin(characterLineage, eq(characterLineage.id, publishedCharacter.sourceLineageId))
      .where(and(eq(publishedCharacter.sourceUserId, richId), eq(characterLineage.shortId, heroRef)))
      .limit(1)
  )[0];
  if (!hero) throw new Error("the spotlight character has no catalog row");

  const cleared = await db
    .update(publishedCharacter)
    .set({ featuredAt: null })
    .where(and(isNotNull(publishedCharacter.featuredAt), ne(publishedCharacter.publicId, hero.publicId)))
    .returning({ publicId: publishedCharacter.publicId });
  await db
    .update(publishedCharacter)
    .set({ featuredAt: ANCHOR })
    .where(eq(publishedCharacter.publicId, hero.publicId));

  log(
    `spotlight pinned to /c/${hero.publicId}` +
      (cleared.length ? ` (cleared featured_at on ${cleared.length} other catalog row(s))` : ""),
  );
}

/** Whether the fixtures' content is in place (a plain re-run's no-op check).
 *  "none" keys on the hero character's FIXED ref: the first thing seedRich
 *  creates and the last thing a --reset removes. "stale" is a hero with no
 *  HERO_CAST_REF cast member: content from before session 4a — 1×1 images
 *  labelled 832×1216 and no origin idea — which a plain run would otherwise
 *  keep forever, silently producing stale captures. */
async function seedState(richId: string): Promise<"none" | "current" | "stale"> {
  const hero = await db
    .select({ id: characterLineage.id })
    .from(characterLineage)
    .where(and(eq(characterLineage.userId, richId), eq(characterLineage.shortId, fixedId("char", 0))))
    .limit(1);
  if (hero.length === 0) return "none";
  const marker = await db
    .select({ id: creatorCastMember.id })
    .from(creatorCastMember)
    .where(and(eq(creatorCastMember.userId, richId), eq(creatorCastMember.shortId, HERO_CAST_REF)))
    .limit(1);
  if (marker.length === 0) return "stale";
  // Session 7 round 7's real-shaped rows (the labelled debits, the Halloran
  // thread's derived title and real-prose reply) are seed-time only, so a
  // database seeded before them needs a --reset too. The last ledger row stands
  // for all of them.
  const lastRow = FIXTURE_LEDGER.at(-1);
  const round7 = await db.execute(sql`SELECT 1 FROM wallet_ledger
    WHERE user_id = ${richId} AND source = ${lastRow?.source ?? ""} AND ref_id = ${lastRow?.refId ?? ""}`);
  if (round7.rows.length === 0) return "stale";
  // Round 8's card fields (the ready cast member's greetings + desire) are
  // create-time only too; its desire block stands for them.
  const round8 = await db.execute(sql`SELECT 1 FROM character_lineage l
    JOIN character_card c ON c.card_id = l.current_card_id
    WHERE l.user_id = ${richId} AND l.short_id = ${fixedId("char", 4)}
      AND c.card #> '{data,extensions,desire}' IS NOT NULL`);
  if (round8.rows.length === 0) return "stale";
  // Round 10's composed image prompts + the user's words beside them (VT-100)
  // are insert-time only as well. A standalone gallery image stands for them:
  // migration 0094 backfills only the studio-born ones.
  const round10 = await db.execute(sql`SELECT 1 FROM generated_image
    WHERE user_id = ${richId} AND short_id = ${fixedId("gimg", 7)} AND user_prompt IS NOT NULL`);
  return round10.rows.length > 0 ? "current" : "stale";
}

// ── Run ─────────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  let server: VisualServer | null = null;
  try {
    if (!EXTERNAL) server = await startVisualServer();
    console.log(`\nProvisioning accounts against ${BASE}`);
    const rich = await provision(fixture("rich"));
    const empty = await provision(fixture("empty"));

    console.log("\nSigning in the admin with its second factor");
    const { admin, twoFactor } = await ensureAdmin();

    const ids = [rich.userId, empty.userId, admin.userId];

    if (RESET) {
      console.log("\n--reset: wiping fixture content (accounts and 2FA are kept)");
      const { failures } = await wipeTestFootprint(pgPool, { ids, keepUsers: true });
      if (failures.length) throw new Error(`cleanup failed for: ${failures.join(", ")}`);
      // wipeTestFootprint deletes ROWS, never image bytes (for any suite). The
      // program owns this dir outright and the seed rewrites every blob it
      // needs, so the whole dir goes.
      // ponytail: assumes nothing else in char_visual needs these bytes; a later
      // session keeping non-fixture images across a --reset must purge by hash instead.
      rmSync(VISUAL_BLOB_DIR, { recursive: true, force: true });
    }

    const state = await seedState(rich.userId);
    if (state === "stale") {
      throw new Error(
        "the fixtures were seeded by an older version of this script (no hero origin idea, no real-shaped ledger rows, or no real-shaped cast-member card) — run `npm run seed:visual -- --reset`",
      );
    }
    if (state === "current") {
      console.log("\nContent already seeded — nothing to create (pass --reset to rebuild)");
    } else {
      console.log("\nSeeding visual-rich");
      await seedRich(rich.userId, admin.userId, empty.userId);
      console.log("\nSeeding admin-visible data");
      await seedAdminData(ids);
    }

    // The empty account gets a wallet ROW at zero — /settings/billing must
    // render "$0.00", not the "couldn't load" state (fragility rule 7).
    await db
      .insert(schema.wallet)
      .values({ userId: empty.userId, balanceMicro: 0 })
      .onConflictDoNothing();

    console.log("\nApplying the determinism sweeps");
    await converge(ids, rich.userId, admin.userId);
    await backdate(ids);
    await spreadRecent(ids);
    await spreadTies(ids);
    await pinSpotlight(rich.userId);

    const manifest = await buildManifest(rich.userId, twoFactor);
    mkdirSync(path.dirname(MANIFEST_PATH), { recursive: true });
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`\n✓ manifest → ${path.relative(process.cwd(), MANIFEST_PATH)}`);
    console.log(`  spotlight/character ${manifest.publicUrls.character ?? "—"}`);
    console.log(`  story               ${manifest.publicUrls.story ?? "—"}`);
    console.log(`  persona             ${manifest.publicUrls.persona ?? "—"}`);
    console.log(`  gallery images      ${manifest.publicUrls.images.length}`);
    console.log(`  profile             ${profileUrl(fixture("rich").handle)}`);
  } finally {
    await server?.stop();
    await pgPool.end().catch(() => {});
  }
}

await main();
