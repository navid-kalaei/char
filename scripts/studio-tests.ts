// Regression tests for the CHAT-DRIVEN IMAGE STUDIO (slice 1 —
// docs/architecture/studio.md) over the real HTTP stack plus the
// in-process queue/webhook pipeline:
//
//   - session CRUD: create / list / rename (title-lock) / delete, auto-title
//     from the first message, the studio_active resume pointer;
//   - CROSS-USER ISOLATION on every session/turn route (foreign ≡ absent, 404);
//   - the turn pipeline: assistant reply persisted, N per-turn image POSTs land
//     on the turn AND in the library, over-count 409, and the wire NEVER
//     carrying imagePrompt/modelId (the product hides prompt engineering);
//   - decline / two-strike derivation (in-process, fake reply swapped per call);
//   - the ZERO-BALANCE QUEUE: a broke send persists a queued turn; a constructed
//     Stripe checkout.session.completed credits the wallet AND kicks the queue;
//     the runner then derives + generates; the event replay is a no-op;
//   - session delete keeps images + blobs (thread-only delete);
//   - the 24h reaper (payment_timeout);
//   - studio settings round-trip + invalid images-per-turn rejected;
//   - failed generations never charge (fake provider failure marker);
//   - ↪ REFERENCE (slice 3, img2img): a foreign/refused/unknown referenceImageId
//     is the same 404; the wire carries only reference {id,url} (never the
//     column); the generated row's params record referenceImageId + strength +
//     the reference's dims; a reference on a NON-img2img model (Venice) renders
//     prompt-only on that model, replaying its seed (+index) and dims, with
//     referenceImageId and no strength; a reference deleted between queueing
//     and generating fails as generation_failed and charges nothing.
//
//   npm run test:studio
//
// Boots its own `next dev` on an isolated port + NEXT_DIST_DIR with
// CHAR_FAKE_IMAGE + CHAR_FAKE_INFERENCE (canned studio_turn JSON) and a TEMP
// image roster (standard + ultra tiers). REQUIRES DATABASE_URL.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { ensureDatabaseUrl } from "./test-support.ts";
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";
import { shortIdOf, shortIdSql } from "./lib/test-ids.mjs";
import { isPublicId } from "../src/lib/short-id.ts";

// The in-process half decrypts the REAL image-catalog doc (the dev roster with
// its tiered models is the suite's roster — no temp catalog to juggle), so the
// full dev env (BETTER_AUTH_SECRET etc.) must be present, not just DATABASE_URL.
function loadEnvLocal(): void {
  let raw = "";
  try {
    raw = readFileSync(".env.local", "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m?.[1] && m[2] !== undefined && !process.env[m[1]]) {
      process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  }
}
loadEnvLocal();
ensureDatabaseUrl();
process.env.CHAR_FAKE_IMAGE = "1";
// The suite fires many assistant tasks for ONE user in seconds — the per-user
// task brake (default 10/min) is not what's under test and must not flake it.
process.env.CHAR_LLM_TASK_RATE_PER_MIN = "1000";
// The visual-consistency section renders in-process (generateImage reads its
// per-user bucket at module load) — same raise the booted server gets below.
process.env.CHAR_IMAGE_RATE_PER_MIN = "1000";
process.env.CHAR_IMAGE_RATE_PER_DAY = "100000";

/** One canned studio_turn JSON per phase — the test process swaps its OWN env
 *  between in-process calls; the booted server keeps READY for the whole run. */
const REPLY_READY = JSON.stringify({
  reply: "Making it now.",
  imagePrompt: "a striking portrait, warm light",
  style: "photorealistic",
  orientation: "portrait",
  chips: ["More like this"],
  decline: null,
  useReference: true,
  traitChange: null,
});
const REPLY_DECLINE = JSON.stringify({
  reply: "I can't make it that graphic — want me to adjust it?",
  imagePrompt: null,
  style: null,
  orientation: null,
  chips: ["A calmer scene", "A different outfit"],
  decline: "content",
  useReference: true,
  traitChange: null,
});
// 3 chips on purpose: the live probe showed real models drift past "exactly 2"
// at strike ≥ 2, so deriveAssistant clamps — this reply proves the clamp.
const REPLY_DECLINE_3CHIPS = JSON.stringify({
  reply: "Still can't do that one.",
  imagePrompt: null,
  style: null,
  orientation: null,
  chips: ["A calmer scene", "A different outfit", "A new setting"],
  decline: "content",
  useReference: true,
  traitChange: null,
});
// A generating reply that drifts to 3 chips — the READY half of the ST4 clamp.
const REPLY_READY_3CHIPS = JSON.stringify({
  reply: "Here it is at night.",
  imagePrompt: "a striking portrait, lamplight",
  style: "photorealistic",
  orientation: "portrait",
  chips: ["put her by the water", "same look in the rain", "a wider shot of the quay"],
  decline: null,
  useReference: true,
  traitChange: null,
});
const REPLY_FAILGEN = JSON.stringify({
  reply: "On it.",
  imagePrompt: "FAKE_IMAGE_FAIL portrait",
  style: null,
  orientation: null,
  chips: [],
  decline: null,
  useReference: true,
  traitChange: null,
});
const fakeEnv = (reply: string) => `prompt=200;completion=80;cost=0.0005;reply=${reply}`;
process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);

const { pgPool } = await import("@/lib/auth/db");
const { getPublicImageCatalog, loadImageCatalog } = await import("@/lib/images/image-catalog");

/** The first enabled row that can img2img, in catalog order — the model a
 *  reference turn must land on (studio/turns.ts). Reads the FULL catalog on
 *  purpose: `capabilities` is deliberately absent from the public projection. */
async function firstImg2ImgModelId(): Promise<string> {
  const cfg = await loadImageCatalog();
  const row = (cfg?.catalog ?? []).find((m) => m.enabled && m.capabilities.includes("img2img"));
  if (!row) throw new Error("dev catalog has no enabled img2img-capable row — the ↪ Reference path cannot be tested");
  return row.id;
}
const { adjust, credit, getBalance } = await import("@/lib/billing/wallet");
const { handleStripeEvent } = await import("@/lib/billing/stripe");
const { seedPromptsIfAbsent } = await import("@/lib/prompts/prompt-store");
const { createStudioTurn, deriveStrikes, generateStudioTurnImage, TRAIT_CHANGE_REJECTED_REPLY } = await import("@/lib/studio/turns");
const { resolveStudioSession } = await import("@/lib/studio/sessions");
const { createOrReopenIdea, createCastMember } = await import("@/lib/characters/creator-store");
const { updateBuildLook } = await import("@/lib/characters/creator-build");

// §10 A2: the API hands out short refs, but `studio_turn.session_id` /
// `reference_image_id` are uuid FKs. Comparing a ref to a uuid column matches
// ZERO rows — silently, so an "it cascaded" assertion would pass vacuously.
const sessionUuid = async (userId: string, ref: string): Promise<string> => {
  const row = await resolveStudioSession(userId, ref);
  if (!row) throw new Error(`no studio session for ref ${ref}`);
  return row.id;
};
const imageUuid = async (ref: string): Promise<string> =>
  (await pgPool.query<{ id: string }>(`SELECT id FROM generated_image WHERE short_id = $1`, [ref]))
    .rows[0]!.id;
const turnUuid = async (ref: string): Promise<string> =>
  (await pgPool.query<{ id: string }>(`SELECT id FROM studio_turn WHERE short_id = $1`, [ref]))
    .rows[0]!.id;
const { leaseDueStudioTurn, runQueuedStudioTurn, expireStaleStudioTurns, kickQueuedStudioTurns } = await import(
  "@/lib/studio/queue"
);
const { ensureStudioFreeGrant, freeGrantTaskHeadroomMicro } = await import("@/lib/billing/promo/studio-free-grant");
const { activePromoGrants } = await import("@/lib/billing/promo/promo");
const { tierPriceMicro } = await import("@/lib/studio/models");
const { modelsForTier } = await import("@/lib/studio/tier");
const { ensureStudioOpener } = await import("@/lib/studio/opener");

const PORT = Number(process.env.STUDIO_PORT ?? 3187);
// ALWAYS self-boot — CHAR_BASE is deliberately ignored (unlike the other HTTP
// suites in ci-http-suites.mjs). This suite cannot share a server: its HTTP
// turns need the server's CHAR_FAKE_INFERENCE to be the canned STUDIO JSON
// (a shared server's generic reply makes every turn die invalid_output — the
// nightly failure of 2026-08-17), its per-phase reply swaps (DECLINE/FAILGEN)
// only work because the in-process half reads THIS process's env, and it
// drives the queue runner BY HAND, which a shared server's live queue loop
// would race. Owning the server is the suite's design, not an optimization.
const BASE = `http://localhost:${PORT}`;
const RUN = Date.now();
const PASSWORD = "password12345";
const OWNER_EMAIL = `studio-${RUN}-owner@local.dev`;
const OTHER_EMAIL = `studio-${RUN}-other@local.dev`;
const POOR_EMAIL = `studio-${RUN}-poor@local.dev`;
const FRESH_EMAIL = `studio-${RUN}-fresh@local.dev`;

/** Published rows seeded by the community section — swept by cleanup. */
const SEEDED_PUBLIC_IDS: string[] = [];

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

let creditSeq = 0;
async function fund(userId: string, micro: number): Promise<void> {
  await credit({ userId, amountMicro: micro, source: "admin", refId: `studio-seed-${userId}-${creditSeq++}` });
}

// ── HTTP client with a cookie jar (the house harness) ────────────────────────
function cookiesFrom(res: Response, prev = ""): string {
  const set = res.headers.getSetCookie?.() ?? [];
  if (!set.length) return prev;
  const jar = new Map(prev ? prev.split("; ").map((c) => [c.split("=")[0] ?? "", c]) : []);
  for (const c of set) {
    const first = c.split(";")[0] ?? "";
    jar.set(first.split("=")[0] ?? "", first);
  }
  return [...jar.values()].join("; ");
}

function client(initial = "") {
  let cookie = initial;
  return {
    async fetch(p: string, opts: RequestInit = {}): Promise<Response> {
      const headers: Record<string, string> = {
        ...((opts.headers as Record<string, string>) ?? {}),
        Cookie: cookie,
      };
      if (opts.method && opts.method !== "GET") headers.Origin = BASE;
      const res = await fetch(`${BASE}${p}`, { ...opts, redirect: "manual", headers });
      cookie = cookiesFrom(res, cookie);
      return res;
    },
  };
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});
const patchReq = (body: unknown): RequestInit => ({ ...json(body), method: "PATCH" });

let handleSeq = 0;
async function makeUser(email: string, name: string) {
  const c = client();
  // First contact after boot: tolerate a few 404s while `next dev` compiles
  // the auth route on demand (bounded — a persistent 404 is a real failure).
  let su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  for (let i = 0; su.status === 404 && i < 5; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    su = await c.fetch("/api/auth/sign-up/email", json({ email, password: PASSWORD, name }));
  }
  if (su.status !== 200) throw new Error(`sign-up failed for ${email}: ${su.status}`);
  const ob = await c.fetch("/api/onboarding", json({ birthdate: "1995-06-15", gender: "female" }));
  if (ob.status >= 300) throw new Error(`onboarding failed for ${email}: ${ob.status}`);
  // Onboarding also needs a handle (needsOnboarding checks birthdate/gender/
  // handle) — page-level layouts (StudioLayout included) 307 to /onboarding
  // until all three are set, which would otherwise silently blank out every
  // full-page HTML fetch this suite makes.
  const hd = await c.fetch(
    "/api/community/handle",
    json({ handle: `s${RUN.toString(36)}${handleSeq++}` }),
  );
  if (hd.status >= 300) throw new Error(`handle claim failed for ${email}: ${hd.status}`);
  return c;
}

async function userId(email: string): Promise<string> {
  const r = await pgPool.query<{ id: string }>(`SELECT id FROM "user" WHERE email = $1`, [email]);
  const id = r.rows[0]?.id;
  if (!id) throw new Error(`no user for ${email}`);
  return id;
}

async function seedCharacter(
  uid: string,
  tag: string,
  name: string,
  /** `data.extensions.identity` — the age/pronouns pair the studio sheet quotes (ST2). */
  identity?: { age: string; pronouns: string; hook: string },
) {
  const cardId = `studio${RUN}${tag}`;
  const now = Date.now();
  await pgPool.query(
    `INSERT INTO character_card (card_id, card, avatar_hash, created_at) VALUES ($1, $2, NULL, $3)
       ON CONFLICT (card_id) DO NOTHING`,
    [
      cardId,
      JSON.stringify({
        name,
        spec: "chara_card_v3",
        description: `${name} description`,
        ...(identity ? { data: { extensions: { identity } } } : {}),
      }),
      now,
    ],
  );
  const lineageId = `studio-${RUN}-lin-${tag}`;
  const shortId = `s${RUN.toString(36)}${tag}`.slice(0, 12);
  await pgPool.query(
    `INSERT INTO character_lineage (id, short_id, user_id, current_card_id, source, tags_override, added_at)
     VALUES ($1, $2, $3, $4, 'created', NULL, $5)`,
    [lineageId, shortId, uid, cardId, now],
  );
  await pgPool.query(
    `INSERT INTO character_pointer (user_id, card_id, source, tags_override, added_at)
     VALUES ($1, $2, 'created', NULL, $3) ON CONFLICT DO NOTHING`,
    [uid, cardId, now],
  );
  await pgPool.query(
    `INSERT INTO character_lineage_history (lineage_id, card_id, seq, at) VALUES ($1, $2, 1, $3)`,
    [lineageId, cardId, now],
  );
  return { lineageId, shortId, cardId };
}

/** The variables runTask actually substituted for the turn whose user message was
 *  `message` — the server-assembled strings audit ST1/ST2 are about. Read off
 *  `llm_task_run.variables`, where the executor records the validated set; keyed
 *  on the message because that is what makes ONE turn identifiable from outside. */
async function taskVariables(message: string): Promise<{ history: string; character_sheet: string; pinned_look: string }> {
  const { rows } = await pgPool.query<{ variables: Record<string, string> | null }>(
    `SELECT variables FROM llm_task_run
      WHERE task = 'studio_turn' AND variables->>'message' = $1
      ORDER BY created_at DESC LIMIT 1`,
    [message],
  );
  const v = rows[0]?.variables ?? {};
  return { history: v.history ?? "", character_sheet: v.character_sheet ?? "", pinned_look: v.pinned_look ?? "" };
}

/** Raw catalog seed (the character-publish suite's pattern): a published
 *  character over an owned source lineage, with the slice-4 flag + liveness
 *  knobs. */
async function seedPublished(
  uid: string,
  tag: string,
  name: string,
  opts: { allow: boolean; archived?: boolean; removed?: boolean },
) {
  const seeded = await seedCharacter(uid, tag, name);
  const publicId = `studio-${RUN}-pub-${tag}`;
  const now = Date.now();
  await pgPool.query(
    `INSERT INTO published_character
       (public_id, card_id, source_user_id, source_lineage_id, tags_override,
        archived_at, published_at, current_seq, allow_image_generation, removed_at, removed_kind)
     VALUES ($1, $2, $3, $4, NULL, $5, $6, 1, $7, $8, $9)`,
    [
      publicId,
      seeded.cardId,
      uid,
      seeded.lineageId,
      opts.archived ? now : null,
      now,
      opts.allow,
      opts.removed ? now : null,
      opts.removed ? "moderation" : null,
    ],
  );
  await pgPool.query(
    `INSERT INTO published_character_version (public_id, seq, card_id, screen_verdict, published_at)
     VALUES ($1, 1, $2, 'allow', $3)`,
    [publicId, seeded.cardId, now],
  );
  SEEDED_PUBLIC_IDS.push(publicId);
  return { ...seeded, publicId };
}

async function waitForServer(timeoutMs = 180_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      // 200 ONLY: a cold `next dev` serves 404s while its route manifest is
      // still building, and `status < 500` read that as "healthy" — the suite
      // then hit /api/auth before it resolved and died "sign-up failed: 404"
      // (nightly run 32015814612; the previous run passed on timing luck).
      if (r.status === 200) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function bootServer() {
  console.log(`Booting isolated next dev on :${PORT} (NEXT_DIST_DIR=.next-studio)…`);
  const child = spawn("npx", ["next", "dev", "-p", String(PORT)], {
    env: {
      ...process.env,
      NEXT_DIST_DIR: ".next-studio",
      PORT: String(PORT),
      TURNSTILE_SECRET_KEY: "",
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
      AUTH_DISABLE_RATELIMIT: "1",
      CHAR_FAKE_IMAGE: "1",
      CHAR_FAKE_INFERENCE: fakeEnv(REPLY_READY),
      CHAR_IMAGE_RATE_PER_MIN: "1000",
      CHAR_IMAGE_RATE_PER_DAY: "100000",
      CHAR_LLM_TASK_RATE_PER_MIN: "1000",
      // The suite drives the queue runner BY HAND (deterministic); the loop
      // must not race it.
      CHAR_STUDIO_QUEUE_INTERVAL_MS: "0",
    },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", () => {});
  return child;
}

type Turn = {
  id: string;
  seq: number;
  userText: string;
  status: string;
  assistant: { reply: string; chips: string[]; decline: string | null } | null;
  imagesRequested: number;
  images: { id: string; url: string }[];
  failures: { code: string; at: number }[];
};

const asJson = async (res: Response) => (await res.json().catch(() => ({}))) as Record<string, unknown>;

async function run(): Promise<void> {
  console.log("\n=== Studio slice 1 — sessions, turns, queue, money ===\n");
  await seedPromptsIfAbsent(); // studio_turn's prompt row (idempotent)

  // The live roster's standard-tier ceiling — the price every money assertion
  // is phrased against (no constant to drift from the real catalog).
  // Same rule the server and the studio room use (studio/tier.ts): an empty
  // tier falls back to every enabled model, so the roster only has to be non-empty.
  const roster = await getPublicImageCatalog();
  const stdModels = modelsForTier(roster, "standard");
  if (stdModels.length === 0) throw new Error("dev catalog has no enabled image model (seed it)");
  const STD_PRICE = Math.max(...stdModels.map((m) => m.priceMicroPerImage));

  const owner = await makeUser(OWNER_EMAIL, "Owner");
  const other = await makeUser(OTHER_EMAIL, "Other");
  const poor = await makeUser(POOR_EMAIL, "Poor");
  const ownerId = await userId(OWNER_EMAIL);
  const otherId = await userId(OTHER_EMAIL);
  const poorId = await userId(POOR_EMAIL);
  await fund(ownerId, 1_000_000); // $1 — plenty at $0.005/image
  await fund(otherId, 1_000_000);
  // `poor` stays at $0 — the zero-balance queue user.

  const { lineageId, shortId: charRef } = await seedCharacter(ownerId, "a", "Mirelle");
  const poorChar = await seedCharacter(poorId, "p", "Bram");

  // ── Session CRUD ───────────────────────────────────────────────────────────
  console.log("Session CRUD + isolation\n");
  const created = await asJson(await owner.fetch("/api/studio/sessions", json({ characterRef: charRef })));
  // §10 A2: one id, and it IS the short ref — there is no `shortId` field left.
  const session = created.session as { id: string; title: string };
  check("create session returns a wire session whose id IS the short ref",
    /^[a-z0-9]{12}$/.test(String(session?.id)), String(session?.id));

  const list1 = await asJson(await owner.fetch(`/api/studio/sessions?character=${charRef}`));
  check(
    "list shows the session as active",
    Array.isArray(list1.sessions) &&
      (list1.sessions as unknown[]).length === 1 &&
      list1.activeSessionRef === session.id,
  );

  const foreignCreate = await other.fetch("/api/studio/sessions", json({ characterRef: charRef }));
  check("🔒 creating a session on a FOREIGN character is a 404", foreignCreate.status === 404);
  const foreignGet = await other.fetch(`/api/studio/sessions/${session.id}`);
  check("🔒 a foreign session GET is a 404 (indistinguishable from absent)", foreignGet.status === 404);
  const foreignPatch = await other.fetch(
    `/api/studio/sessions/${session.id}`,
    patchReq({ title: "stolen" }),
  );
  check("🔒 a foreign rename is a 404", foreignPatch.status === 404);
  const foreignDelete = await other.fetch(`/api/studio/sessions/${session.id}`, {
    method: "DELETE",
  });
  check("🔒 a foreign delete is a 404", foreignDelete.status === 404);
  const noCookie = await fetch(`${BASE}/api/studio/sessions?character=${charRef}`);
  check("🔒 a cookie-less hit is a 401", noCookie.status === 401);

  // ── The turn pipeline (HTTP, canned READY reply) ───────────────────────────
  console.log("\nTurn pipeline\n");
  const turnRes = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns`,
    json({ text: "Paint her on a cliff at dawn" }),
  );
  const turnBody = await asJson(turnRes);
  const turn = turnBody.turn as Turn;
  check("turn POST returns a ready turn", turnRes.status === 200 && turn?.status === "ready", `status ${turnRes.status}`);
  check("…with the assistant's conversational reply", turn?.assistant?.reply === "Making it now.");
  check("…and the settings' imagesRequested (default 2)", turn?.imagesRequested === 2);
  check("…queued:false with a funded wallet", turnBody.queued === false);
  const rawTurnJson = JSON.stringify(turnBody);
  check(
    "the wire NEVER carries imagePrompt/modelId/orientation",
    !/imagePrompt|modelId|orientation|referenceImageId|striking portrait/.test(rawTurnJson),
    rawTurnJson.slice(0, 200),
  );

  // ── The streaming turn wire (?stream=1 — the browser client's shape) ──────
  console.log("\nStreaming turn wire\n");
  const { FINAL_MARKER, ERROR_MARKER } = await import("@/lib/inference/protocol");
  const streamRes = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns?stream=1`,
    json({ text: "Same again, but at dusk" }),
  );
  const streamBody = await streamRes.text();
  const finalIdx = streamBody.indexOf(FINAL_MARKER);
  check("stream POST is a 200 with a FINAL_MARKER", streamRes.status === 200 && finalIdx !== -1);
  const preFinal = finalIdx === -1 ? "" : streamBody.slice(0, finalIdx);
  check("…the reply's text streams BEFORE the final payload", preFinal.includes("Making it now."));
  check(
    "…and the live deltas never leak the hidden prompt",
    !/imagePrompt|striking portrait/.test(preFinal),
    preFinal.slice(0, 200),
  );
  const finalPayload = JSON.parse(streamBody.slice(finalIdx + FINAL_MARKER.length)) as {
    turn?: Turn;
    queued?: boolean;
  };
  check(
    "…the FINAL payload is the same {turn, queued} wire shape",
    finalPayload.turn?.status === "ready" && finalPayload.queued === false,
  );
  check(
    "…and the FINAL payload never carries imagePrompt/modelId",
    !/imagePrompt|modelId|striking portrait/.test(streamBody.slice(finalIdx)),
  );
  // A pre-derivation refusal rides the error channel, not an HTTP status.
  const streamErrRes = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns?stream=1`,
    json({ text: "Use my reference", referenceImageRef: "nosuchimg22a" }),
  );
  const streamErrBody = await streamErrRes.text();
  check(
    "🔒 a dead reference streams ERROR_MARKER (code reference_not_found), no turn",
    streamErrRes.status === 200 &&
      streamErrBody.includes(ERROR_MARKER + "reference_not_found") &&
      !streamErrBody.includes(FINAL_MARKER),
    streamErrBody.slice(0, 120),
  );

  const img1 = await asJson(await owner.fetch(`/api/studio/turns/${turn.id}/images`, json({})));
  const img2 = await asJson(await owner.fetch(`/api/studio/turns/${turn.id}/images`, json({})));
  check(
    "two per-turn image POSTs deliver images",
    typeof (img1.image as { id?: string })?.id === "string" &&
      typeof (img2.image as { id?: string })?.id === "string",
  );
  const over = await owner.fetch(`/api/studio/turns/${turn.id}/images`, json({}));
  check("the N+1th image POST is a 409 (turn complete)", over.status === 409, `status ${over.status}`);

  const foreignImg = await other.fetch(`/api/studio/turns/${turn.id}/images`, json({}));
  check("🔒 a foreign turn-image POST is a 404", foreignImg.status === 404);

  // §10 A2 / A10: the uuid PK is not an id anything accepts, and the OWNER
  // asking for their own row by uuid gets the byte-identical 404 an unknown ref
  // gets — no oracle for "this row exists, you just named it wrong".
  const turnByUuid = await owner.fetch(`/api/studio/turns/${await turnUuid(turn.id)}/images`, json({}));
  const turnUnknown = await owner.fetch(`/api/studio/turns/zzzzzzzzzzzz/images`, json({}));
  check(
    "🔒 the turn uuid is a 404, identical to an unknown ref",
    turnByUuid.status === 404 &&
      turnUnknown.status === 404 &&
      (await turnByUuid.text()) === (await turnUnknown.text()),
  );
  const sessByUuid = await owner.fetch(`/api/studio/sessions/${await sessionUuid(ownerId, session.id)}`);
  const sessUnknown = await owner.fetch(`/api/studio/sessions/zzzzzzzzzzzz`);
  check(
    "🔒 the session uuid is a 404 too (the OR-id tolerance is gone), identical to an unknown ref",
    sessByUuid.status === 404 &&
      sessUnknown.status === 404 &&
      (await sessByUuid.text()) === (await sessUnknown.text()),
  );

  const detail = await asJson(await owner.fetch(`/api/studio/sessions/${session.id}`));
  const detailTurns = detail.turns as Turn[];
  check(
    "the thread read shows the turn with both images",
    detailTurns?.find((t) => t.id === turn.id)?.images.length === 2,
  );
  check(
    "the wire thread never leaks the prompt either",
    !/imagePrompt|modelId|referenceImageId|striking portrait/.test(JSON.stringify(detail)),
  );

  const lib = await asJson(await owner.fetch(`/api/images?characterLineageId=${lineageId}`));
  check(
    "both images land in the character library",
    Array.isArray(lib.images) && (lib.images as unknown[]).length === 2,
  );
  // VT-100: the library is a client wire too. Its `prompt` is what the user
  // typed in the turn, never the turn's server-only composed imagePrompt.
  check(
    "…and the library's prompts are the user's words, never the composed imagePrompt",
    !/striking portrait/.test(JSON.stringify(lib.images)) &&
      (lib.images as { prompt: unknown }[]).every((i) => typeof i.prompt === "string" && i.prompt.length > 0),
  );

  // ── Studio home: "Recent work" + prompt starters (2026-09-15) ──────────
  // The home shows the viewer's newest images as tiles (each a link to the
  // private viewer), and ONLY the viewer's: `other` has generated nothing and
  // must never see the owner's tiles — the isolation assertion for the new
  // read on this page (rule 6).
  {
    const imgIds = [img1.image, img2.image].map((i) => String((i as { id: string }).id));
    const ownerHome = await (await owner.fetch("/studio")).text();
    check(
      "/studio shows the owner's newest images as Recent work tiles",
      ownerHome.includes("Recent work") && imgIds.every((id) => ownerHome.includes(`/images/${id}`)),
    );
    check(
      "…the tiles link to the private viewer, never the raw hash page alone",
      imgIds.every((id) => ownerHome.includes(`href="/images/${id}"`)),
    );
    check(
      "…and the prompt starters open the top character with ?prompt= seeded",
      new RegExp(`href="/studio/${charRef}\\?prompt=[^"]+"`).test(ownerHome),
    );
    const otherHome = await (await other.fetch("/studio")).text();
    check(
      "🔒 another user's /studio shows NONE of the owner's images (and no Recent work row)",
      !otherHome.includes("Recent work") && imgIds.every((id) => !otherHome.includes(id)),
    );
  }

  // ── The image viewer's "Open in Studio" → the session that made it (M-29) ─
  // It used to open the character's ACTIVE session; a Studio image now goes
  // back to its own session with `?image=` putting it on the canvas.
  {
    const imgId = String((img1.image as { id: string }).id);
    const viewer = await owner.fetch(`/images/${imgId}`);
    const html = await viewer.text();
    check(
      "viewer: Open in Studio links to the image's own session with ?image=",
      viewer.status === 200 && html.includes(`href="/studio/${charRef}/${session.id}?image=${imgId}"`),
      `status ${viewer.status}`,
    );
    const foreignViewer = await other.fetch(`/images/${imgId}`);
    check("🔒 another user's viewer for the image is a 404", foreignViewer.status === 404);
  }

  // ── Best-image session thumb (slice 5) ─────────────────────────────────
  console.log("\nBest-image session thumb\n");
  const img1Obj = img1.image as { id: string; url: string };
  const img2Obj = img2.image as { id: string; url: string };
  const beforeSelect = await asJson(await owner.fetch(`/api/studio/sessions?character=${charRef}`));
  const beforeRow = (beforeSelect.sessions as { thumbHash: string | null }[])[0];
  check(
    "before any selection, the thumb follows the LATEST image (existing fallback)",
    !!beforeRow?.thumbHash && img2Obj.url.includes(beforeRow.thumbHash),
    `thumbHash=${beforeRow?.thumbHash}`,
  );
  const selectRes = await owner.fetch(
    `/api/studio/sessions/${session.id}`,
    patchReq({ lastSelectedImageId: img1Obj.id }),
  );
  check("PATCH lastSelectedImageId succeeds", selectRes.status === 200);
  const afterSelect = await asJson(await owner.fetch(`/api/studio/sessions?character=${charRef}`));
  const afterRow = (afterSelect.sessions as { thumbHash: string | null }[])[0];
  check(
    "after a deliberate selection, the thumb follows the SELECTED image",
    !!afterRow?.thumbHash && img1Obj.url.includes(afterRow.thumbHash),
    `thumbHash=${afterRow?.thumbHash}`,
  );
  const deadSelect = await owner.fetch(
    `/api/studio/sessions/${session.id}`,
    patchReq({ lastSelectedImageId: randomUUID() }),
  );
  check("PATCH to an unknown image id still succeeds (validated at READ time)", deadSelect.status === 200);
  const afterDead = await asJson(await owner.fetch(`/api/studio/sessions?character=${charRef}`));
  const afterDeadRow = (afterDead.sessions as { thumbHash: string | null }[])[0];
  check(
    "…and the thumb falls back to LATEST when the selected id resolves to nothing",
    !!afterDeadRow?.thumbHash && img2Obj.url.includes(afterDeadRow.thumbHash),
    `thumbHash=${afterDeadRow?.thumbHash}`,
  );
  const foreignSelect = await other.fetch(
    `/api/studio/sessions/${session.id}`,
    patchReq({ lastSelectedImageId: img1Obj.id }),
  );
  check("🔒 a foreign PATCH lastSelectedImageId is a 404", foreignSelect.status === 404);

  // Auto-title + title lock.
  const listAfterTurn = await asJson(await owner.fetch(`/api/studio/sessions?character=${charRef}`));
  const row = (listAfterTurn.sessions as { title: string; thumbHash: string | null; turnCount: number }[])[0];
  check("auto-title = the first user message", row?.title === "Paint her on a cliff at dawn");
  // 2 turns: the plain-JSON one plus the ?stream=1 one above.
  check("the session list carries turnCount + a thumb hash", row?.turnCount === 2 && !!row?.thumbHash);
  await owner.fetch(`/api/studio/sessions/${session.id}`, patchReq({ title: "Cliff series" }));
  await owner.fetch(`/api/studio/sessions/${session.id}/turns`, json({ text: "Another one, closer up" }));
  const listAfterRename = await asJson(await owner.fetch(`/api/studio/sessions?character=${charRef}`));
  check(
    "a manual rename LOCKS the title against auto-titling",
    (listAfterRename.sessions as { title: string }[])[0]?.title === "Cliff series",
  );

  // ── Decline + two-strike derivation (in-process, reply swapped) ────────────
  console.log("\nDecline + strikes (in-process)\n");
  const sess = await resolveStudioSession(ownerId, session.id);
  if (!sess) throw new Error("session vanished");
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_DECLINE);
  const d1 = await createStudioTurn(ownerId, sess, "something over the line");
  check("a content decline persists as status=declined", d1.ok && d1.turn.status === "declined");
  check(
    "…with the assistant's decline reply + safe chips",
    d1.ok && d1.turn.assistant?.decline === "content" && d1.turn.assistant.chips.length === 2,
  );
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_DECLINE_3CHIPS);
  const d2 = await createStudioTurn(ownerId, sess, "the same thing again");
  check("a second decline also persists", d2.ok && d2.turn.status === "declined");
  const strikes = await deriveStrikes(sess.id);
  check("strikes = 2 after two consecutive content declines (server-derived)", strikes === 2);
  // d2 derived AT strike 1 (the trailing declines BEFORE it) — a third decline
  // derives at strike 2 and must clamp the model's 3 chips to the 2 safe
  // directions, regardless of template drift.
  const d2b = await createStudioTurn(ownerId, sess, "again, the same thing");
  check(
    "at strike ≥ 2 the decline's chips clamp to EXACTLY 2 safe directions",
    d2b.ok && d2b.turn.status === "declined" && d2b.turn.assistant?.chips.length === 2,
    d2b.ok ? `chips=${d2b.turn.assistant?.chips.length}` : "turn failed",
  );
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);
  const d3 = await createStudioTurn(ownerId, sess, "a portrait instead");
  check("a normal turn resets the strike streak", d3.ok && (await deriveStrikes(sess.id)) === 0);

  // ── Prompt assembly: what the assistant is actually shown (ST1/ST2/ST4) ────
  // The audit's studio findings are all "the model never saw X", so the check
  // is on the RUN ROW's stored variables — the exact strings runTask
  // substituted — not on the reply, which the fake seam cans anyway.
  console.log("\nPrompt assembly — history + sheet (audit ST1/ST2/ST4)\n");
  const sheetChar = await seedCharacter(ownerId, "sh", "Ilse", {
    age: "34",
    pronouns: "she/her",
    hook: "you owe her a favour",
  });
  const { idea } = await createOrReopenIdea(ownerId, `studio sheet ${RUN}`);
  const memberRef = await createCastMember(ownerId, {
    lineageId: sheetChar.lineageId,
    ideaId: idea.id,
  });
  if (!memberRef) throw new Error("cast member insert failed");
  await updateBuildLook(ownerId, memberRef.id, "cropped silver hair, oilskin coat, harbour lamps");

  const sheetCreated = await asJson(
    await owner.fetch("/api/studio/sessions", json({ characterRef: sheetChar.shortId })),
  );
  const sheetSessionRef = (sheetCreated.session as { id: string }).id;
  const sheetSess = await resolveStudioSession(ownerId, sheetSessionRef);
  if (!sheetSess) throw new Error("sheet session vanished");

  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);
  const s1 = await createStudioTurn(ownerId, sheetSess, "a portrait on the quay");
  check("the sheet session's first turn derives", s1.ok && s1.turn.status === "ready");
  // 3 chips on a READY (non-decline) reply: before ST4 the clamp ran ONLY on the
  // two-strike decline path, so this turn used to persist all three.
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY_3CHIPS);
  const s2 = await createStudioTurn(ownerId, sheetSess, "same but at night");
  check(
    "ST4 — chips clamp to exactly 2 on the READY path too, not just at strike ≥ 2",
    s2.ok && s2.turn.assistant?.chips.length === 2,
    s2.ok ? `chips=${s2.turn.assistant?.chips.length}` : "turn failed",
  );

  const vars = await taskVariables("same but at night");
  check(
    "ST1 — the assistant's own prior imagePrompt rides its history line",
    vars.history.includes("[rendered: a striking portrait, warm light]"),
    vars.history.slice(0, 300),
  );
  check(
    "…and the user text + reply are still there, oldest first",
    /User: a portrait on the quay\nAssistant: Making it now\./.test(vars.history),
    vars.history.slice(0, 300),
  );
  check(
    "ST2 — the sheet carries the card's identity (age + pronouns)",
    /^Identity: 34, she\/her$/m.test(vars.character_sheet),
    vars.character_sheet.slice(0, 300),
  );
  check(
    "ST2 — …and the build's look line",
    /^Look: cropped silver hair, oilskin coat, harbour lamps$/m.test(vars.character_sheet),
    vars.character_sheet.slice(0, 300),
  );
  check(
    "…while a character with neither keeps the bare name + description sheet",
    await (async () => {
      const bare = await taskVariables("a portrait instead");
      return !/^(Identity|Look):/m.test(bare.character_sheet) && bare.character_sheet.startsWith("Name: Mirelle");
    })(),
  );

  // ── Failed generations never charge (in-process, provider-fail marker) ─────
  console.log("\nNever-charge on failure\n");
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_FAILGEN);
  const balBefore = (await getBalance(ownerId)).balanceMicro;
  const f1 = await createStudioTurn(ownerId, sess, "make one that fails");
  check("the failing turn still derives (assistant ok)", f1.ok && f1.turn.status === "ready");
  if (f1.ok) {
    const { generateStudioTurnImage } = await import("@/lib/studio/turns");
    const failed = await generateStudioTurnImage(ownerId, f1.turn.id);
    check("the provider failure surfaces as generation_failed", !failed.ok && failed.code === "generation_failed");
    const failedDetail = await asJson(await owner.fetch(`/api/studio/sessions/${session.id}`));
    const failedTurn = (failedDetail.turns as Turn[]).find((t) => t.id === f1.turn.id);
    check("…and is persisted as a turn failure entry", !!failedTurn && failedTurn.failures.some((x) => x.code === "generation_failed"));
  }
  const balAfterFail = (await getBalance(ownerId)).balanceMicro;
  // The assistant task itself is metered (cost=0.0005 fake) — the IMAGE price
  // must not have moved the balance beyond that task charge.
  check(
    "a failed generation charges NOTHING for the image",
    balBefore - balAfterFail < STD_PRICE,
    `moved ${balBefore - balAfterFail}µ`,
  );
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);

  // ── ↪ Reference (slice 3, img2img) ─────────────────────────────────────────
  console.log("\n↪ Reference (img2img)\n");
  // The reference SOURCE is rendered on an img2img-capable row on purpose.
  // Since Venice became the primary txt2img provider (2026-09-11) the studio's
  // own pick is a `capabilities: []` row, so an image produced by a studio turn
  // can never be img2img'd — and a reference turn renders on the REFERENCE'S OWN
  // model (studio/turns.ts), which is the behaviour under test here. `/api/images`
  // is the only door that takes an explicit modelId, so it is how the suite
  // plants a reference the feature can actually img2img from. The Venice half —
  // a reference whose own model cannot img2img, rendered prompt-only — is
  // asserted further down.
  const img2imgModel = await firstImg2ImgModelId();
  const seededRef = await asJson(
    await owner.fetch(
      "/api/images",
      json({ modelId: img2imgModel, subject: { characterRef: charRef }, prompt: "a portrait to reference later" }),
    ),
  );
  const refSource =
    typeof seededRef.id === "string" && typeof seededRef.url === "string"
      ? { id: seededRef.id, url: seededRef.url }
      : undefined;
  if (!refSource) throw new Error(`could not seed an img2img-capable reference on ${img2imgModel}: ${JSON.stringify(seededRef)}`);
  // Captured while the row still exists: this image is DELETED further down, and
  // the queue pre-check below needs its internal id to plant a dangling
  // `reference_image_id` (that column is deliberately FK-less — images outlive
  // threads — so a dead id is exactly the state under test).
  const refSourceUuid = await imageUuid(refSource.id);

  // Happy path over HTTP: reference accepted, echoed as {id,url} ONLY.
  const refTurnRes = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns`,
    json({ text: "Same scene, but at night", referenceImageRef: refSource.id }),
  );
  const refTurnBody = await asJson(refTurnRes);
  const refTurn = refTurnBody.turn as Turn & { reference: { id: string; url: string } | null };
  check("a turn with an owned referenceImageId is accepted", refTurnRes.status === 200 && refTurn?.status === "ready");
  check(
    "…and the wire carries reference {id,url} (the client-known pair)",
    refTurn?.reference?.id === refSource.id && refTurn?.reference?.url === refSource.url,
  );
  check(
    "…but never the server-only column name",
    !/referenceImageId|imagePrompt|modelId/.test(JSON.stringify(refTurnBody)),
  );

  const refImgRes = await asJson(await owner.fetch(`/api/studio/turns/${refTurn.id}/images`, json({})));
  const refDelivered = refImgRes.image as { id: string } | undefined;
  check("a reference turn delivers an image", typeof refDelivered?.id === "string");
  if (refDelivered) {
    // §10 A2: both ids came from the API, so they are humane short refs.
    const refRow = await pgPool.query<{ params: Record<string, unknown> }>(
      `SELECT params FROM generated_image WHERE short_id = $1`,
      [refSource.id],
    );
    const genRow = await pgPool.query<{ params: Record<string, unknown> }>(
      `SELECT params FROM generated_image WHERE short_id = $1`,
      [refDelivered.id],
    );
    const refParams = refRow.rows[0]?.params ?? {};
    const genParams = genRow.rows[0]?.params ?? {};
    check(
      "…whose params record referenceImageId + strength (provenance)",
      // `params.referenceImageId` is stored provenance — the INTERNAL id — so it
      // is compared against the row `refSource`'s ref resolves to, not the ref.
      genParams.referenceImageId ===
        (await pgPool.query<{ id: string }>(`SELECT id FROM generated_image WHERE short_id = $1`, [refSource.id]))
          .rows[0]?.id && typeof genParams.strength === "number",
      JSON.stringify(genParams).slice(0, 200),
    );
    check(
      "…and whose dims FOLLOW the reference (orientation is moot under img2img)",
      genParams.width === refParams.width && genParams.height === refParams.height,
      `ref ${String(refParams.width)}×${String(refParams.height)} vs gen ${String(genParams.width)}×${String(genParams.height)}`,
    );
  }
  const refThread = await asJson(await owner.fetch(`/api/studio/sessions/${session.id}`));
  const refThreadTurn = (refThread.turns as (Turn & { reference: { id: string } | null })[]).find(
    (t) => t.id === refTurn.id,
  );
  check("the thread read resolves the turn's reference too", refThreadTurn?.reference?.id === refSource.id);
  check(
    "…and the render landed on the REFERENCE'S model, not the tier default",
    (
      await pgPool.query<{ model_id: string }>(`SELECT model_id FROM generated_image WHERE short_id = $1`, [
        refDelivered?.id ?? "",
      ])
    ).rows[0]?.model_id === img2imgModel,
    `expected ${img2imgModel}`,
  );

  // The other half of that rule: a reference whose OWN model cannot img2img —
  // every Venice row, `capabilities: []` — renders PROMPT-ONLY on that model
  // (generate.ts §2.5, 2026-10-11): no init bytes (`veniceRender` throws on
  // `init`, and every provider throw feeds the breaker), the reference's dims
  // orientation and recorded seed replayed (+ the image's index in the turn), provenance
  // `referenceImageId` WITHOUT `strength`. Before this it was an honest refusal,
  // which — Venice primary since 2026-09-11 — made every ↪ tap on a studio
  // image fail.
  const studioRendered = (
    await pgPool.query<{ id: string; short_id: string; model_id: string; params: Record<string, unknown> }>(
      `SELECT g.id, g.short_id, g.model_id, g.params FROM generated_image g
        WHERE g.user_id = $1 AND g.model_id <> $2 AND g.character_lineage_id = $3
        ORDER BY g.created_at DESC LIMIT 1`,
      [ownerId, img2imgModel, lineageId],
    )
  ).rows[0];
  if (studioRendered) {
    check(
      "a studio render records a REAL seed (minted server-side, never -1)",
      typeof studioRendered.params.seed === "number" && studioRendered.params.seed >= 0,
      `seed ${String(studioRendered.params.seed)}`,
    );
    const noI2iTurn = await asJson(
      await owner.fetch(
        `/api/studio/sessions/${session.id}/turns`,
        json({ text: "use this one as a reference", referenceImageRef: studioRendered.short_id }),
      ),
    );
    const noI2iTurnId = (noI2iTurn.turn as Turn | undefined)?.id;
    const noI2iRes = await owner.fetch(`/api/studio/turns/${noI2iTurnId ?? ""}/images`, json({}));
    const noI2iBody = await asJson(noI2iRes);
    const noI2iImage = noI2iBody.image as { id: string } | undefined;
    check(
      `a reference on a non-img2img model (${studioRendered.model_id}) renders PROMPT-ONLY`,
      noI2iRes.status === 200 && typeof noI2iImage?.id === "string",
      `status ${noI2iRes.status} ${JSON.stringify(noI2iBody).slice(0, 160)}`,
    );
    if (noI2iImage) {
      const gen = (
        await pgPool.query<{ model_id: string; params: Record<string, unknown> }>(
          `SELECT model_id, params FROM generated_image WHERE short_id = $1`,
          [noI2iImage.id],
        )
      ).rows[0];
      check("…on the REFERENCE'S model", gen?.model_id === studioRendered.model_id, `got ${gen?.model_id ?? "?"}`);
      check(
        "…with provenance referenceImageId and NO strength (no init bytes went upstream)",
        gen?.params.referenceImageId === studioRendered.id && gen?.params.strength === undefined,
        JSON.stringify(gen?.params ?? {}).slice(0, 200),
      );
      check(
        "…replaying the reference's seed (first image of the turn → +0) and shape",
        gen?.params.seed === studioRendered.params.seed &&
          gen?.params.width === studioRendered.params.width &&
          gen?.params.height === studioRendered.params.height,
        `ref seed ${String(studioRendered.params.seed)} vs gen ${String(gen?.params.seed)}`,
      );
      // The second image of the same turn must NOT be the first one again.
      const second = await asJson(await owner.fetch(`/api/studio/turns/${noI2iTurnId ?? ""}/images`, json({})));
      const secondImage = second.image as { id: string } | undefined;
      const gen2 = secondImage
        ? (
            await pgPool.query<{ params: Record<string, unknown> }>(
              `SELECT params FROM generated_image WHERE short_id = $1`,
              [secondImage.id],
            )
          ).rows[0]
        : undefined;
      check(
        "…and the turn's second image offsets the seed by its index (+1), not a duplicate",
        typeof studioRendered.params.seed === "number" && gen2?.params.seed === studioRendered.params.seed + 1,
        `second seed ${String(gen2?.params.seed)}`,
      );
    }
  } else {
    check("a reference on a non-img2img model renders prompt-only", false, "no studio-rendered image to test with");
  }

  // Foreign / refused / unknown — all the SAME 404-shaped miss.
  const otherChar = await seedCharacter(otherId, "o", "Sable");
  const otherSess = (
    (await asJson(await other.fetch("/api/studio/sessions", json({ characterRef: otherChar.shortId })))) as {
      session?: { id: string };
    }
  ).session;
  if (!otherSess) throw new Error("other session create failed");
  const foreignRef = await other.fetch(
    `/api/studio/sessions/${otherSess.id}/turns`,
    json({ text: "steal that image as a reference", referenceImageRef: refSource.id }),
  );
  check("🔒 user B's image id as user A's reference is a 404", foreignRef.status === 404, `status ${foreignRef.status}`);
  const unknownRef = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns`,
    json({ text: "reference nothing", referenceImageRef: "nosuchimg22a" }),
  );
  check("🔒 an unknown reference id is the same 404", unknownRef.status === 404);
  const refusedId = randomUUID();
  await pgPool.query(
    `INSERT INTO generated_image (id, short_id, user_id, character_lineage_id, persona_id, hash, model_id, prompt, negative, params, explicit, screen_verdict, screen_reason, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, NULL, $4, 'quick', 'refused thing', NULL, '{}'::jsonb, false, 'refuse', 'test', $5)`,
    [refusedId, ownerId, lineageId, "0".repeat(64), Date.now()],
  );
  // §10 A2: a reference names an image by its humane short ref.
  const refusedRefShort = await shortIdOf(pgPool, "generated_image", refusedId);
  const refusedRef = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns`,
    json({ text: "reference the refused one", referenceImageRef: refusedRefShort }),
  );
  check("🔒 a refuse-verdict image can NEVER be a reference (404)", refusedRef.status === 404);

  // Deleted between queueing/sending and generating: image_ids carry no FK by
  // design — the generation must fail CLEAN (generation_failed, no charge).
  const delTurn = await createStudioTurn(ownerId, sess, "reference then delete", refSource.id);
  check("in-process turn with a reference derives ready", delTurn.ok && delTurn.turn.status === "ready");
  if (delTurn.ok) {
    const delRes = await owner.fetch(`/api/images/${refSource.id}`, { method: "DELETE" });
    check("…the referenced image deletes normally (no FK holds it)", delRes.status === 200);
    const balBeforeDead = (await getBalance(ownerId)).balanceMicro;
    const { generateStudioTurnImage } = await import("@/lib/studio/turns");
    const dead = await generateStudioTurnImage(ownerId, delTurn.turn.id);
    check(
      "…generating against the DELETED reference fails as generation_failed",
      !dead.ok && dead.code === "generation_failed",
      dead.ok ? "unexpectedly ok" : dead.code,
    );
    check(
      "…and charges NOTHING (no reserve was ever taken)",
      (await getBalance(ownerId)).balanceMicro === balBeforeDead,
    );
    const deadDetail = await asJson(await owner.fetch(`/api/studio/sessions/${session.id}`));
    const deadTurn = (deadDetail.turns as (Turn & { reference: unknown })[]).find(
      (t) => t.id === delTurn.turn.id,
    );
    check(
      "…the failure is persisted on the turn",
      !!deadTurn && deadTurn.failures.some((x) => x.code === "generation_failed"),
    );
    check(
      "…and the dead reference silently drops off the wire (like deleted images)",
      deadTurn?.reference === null,
    );
  }

  // Same-USER, different-CHARACTER: the studio generates around ONE character,
  // so an owned image of another character is the SAME 404 as a foreign one.
  // (A persona-rooted image hits the same lineage comparison — null ≠ lineage.)
  const ownerChar2 = await seedCharacter(ownerId, "c", "Vex");
  const char2Sess = (
    (await asJson(await owner.fetch("/api/studio/sessions", json({ characterRef: ownerChar2.shortId })))) as {
      session?: { id: string };
    }
  ).session;
  if (!char2Sess) throw new Error("second owner session create failed");
  const survivingRef = refDelivered?.id;
  if (!survivingRef) throw new Error("no surviving reference image");
  const crossCharRef = await owner.fetch(
    `/api/studio/sessions/${char2Sess.id}/turns`,
    json({ text: "use the other character's image", referenceImageRef: survivingRef }),
  );
  check(
    "🔒 an owned image of ANOTHER character as reference is the same 404",
    crossCharRef.status === 404,
    `status ${crossCharRef.status}`,
  );
  const sameCharStill = await owner.fetch(
    `/api/studio/sessions/${session.id}/turns`,
    json({ text: "same character still works", referenceImageRef: survivingRef }),
  );
  check("…while the SAME character's session accepts it", sameCharStill.status === 200);

  // Queue pre-check: a reference deleted while a turn sat queued fails ONCE
  // (one failure entry, no per-slot retry burn, nothing charged).
  const qDeadId = randomUUID();
  await pgPool.query(
    `INSERT INTO studio_turn (id, short_id, session_id, user_id, seq, user_text, status, images_requested,
       image_ids, failures, attempts, next_attempt_at, created_at, reference_image_id)
     VALUES ($1, ${shortIdSql()}, $2, $3, 90, 'queued with a dead ref', 'queued', 2, '[]'::jsonb, '[]'::jsonb, 0, $4, $5, $6)`,
    [qDeadId, await sessionUuid(ownerId, session.id), ownerId, Date.now() - 1000, Date.now(),
     refSourceUuid],
  );
  const balBeforeQDead = (await getBalance(ownerId)).balanceMicro;
  const qDeadLease = await leaseDueStudioTurn();
  check("the dead-ref queued turn leases", qDeadLease?.id === qDeadId);
  if (qDeadLease) {
    await runQueuedStudioTurn(qDeadLease);
    const qDeadRow = await pgPool.query<{ status: string; failures: unknown[]; image_ids: unknown[] }>(
      `SELECT status, failures, image_ids FROM studio_turn WHERE id = $1`,
      [qDeadId],
    );
    const r = qDeadRow.rows[0];
    check(
      "the runner fails a dead reference ONCE (no retry burn) and delivers nothing",
      !!r && r.status === "ready" && r.failures.length === 1 && r.image_ids.length === 0,
      JSON.stringify({ status: r?.status, failures: r?.failures.length, images: r?.image_ids.length }),
    );
    const balAfterQDead = (await getBalance(ownerId)).balanceMicro;
    check(
      "…charging only the assistant task, never the images",
      balBeforeQDead - balAfterQDead < STD_PRICE,
      `moved ${balBeforeQDead - balAfterQDead}µ`,
    );
  }

  // Analytics adoption signal: the delivered reference image recorded
  // image_generated with props.reference=true (fire-and-forget → poll briefly).
  let refEventSeen = false;
  for (let i = 0; i < 10 && !refEventSeen; i++) {
    const ev = await pgPool.query<{ n: string }>(
      `SELECT count(*) AS n FROM analytics_event
       WHERE user_id = $1 AND name = 'image_generated' AND props->>'reference' = 'true'`,
      [ownerId],
    );
    refEventSeen = Number(ev.rows[0]?.n) >= 1;
    if (!refEventSeen) await new Promise((r) => setTimeout(r, 300));
  }
  check("image_generated carries props.reference=true for img2img renders", refEventSeen);

  // ── Zero-balance queue + webhook fire (the money path) ─────────────────────
  console.log("\nZero-balance queue → Stripe webhook → runner\n");
  const poorCreate = await asJson(
    await poor.fetch("/api/studio/sessions", json({ characterRef: poorChar.shortId })),
  );
  const poorSession = poorCreate.session as { id: string; shortId: string };
  const qRes = await poor.fetch(
    `/api/studio/sessions/${poorSession.id}/turns`,
    json({ text: "A portrait when I can afford it" }),
  );
  const qBody = await asJson(qRes);
  const qTurn = qBody.turn as Turn;
  check("a broke send persists a QUEUED turn (typing stays free)", qRes.status === 200 && qTurn?.status === "queued");
  check("…queued:true on the wire", qBody.queued === true);

  // No lease is due yet (first wake is ~60s out).
  await pgPool.query(`UPDATE studio_turn SET next_attempt_at = $1 WHERE id = $2`, [
    Date.now() + 60_000,
    await turnUuid(qTurn.id),
  ]);
  check("the queued turn is not leaseable before its wake time", (await leaseDueStudioTurn()) === null);

  // The constructed settled checkout (metadata.userId is what the webhook trusts).
  const eventId = `evt_studio_${RUN}`;
  const fakeEvent = {
    id: eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: `cs_studio_${RUN}`,
        object: "checkout.session",
        payment_status: "paid",
        currency: "usd",
        amount_total: 500, // $5.00
        metadata: { userId: poorId },
        payment_intent: `pi_studio_${RUN}`,
      },
    },
  } as unknown as Parameters<typeof handleStripeEvent>[0];
  const credited = await handleStripeEvent(fakeEvent);
  check("the webhook credits the wallet", credited.applied === true);
  check("…balance = $5", (await getBalance(poorId)).balanceMicro === 5_000_000);

  const kicked = await pgPool.query<{ next_attempt_at: string }>(
    `SELECT next_attempt_at FROM studio_turn WHERE id = $1`,
    [await turnUuid(qTurn.id)],
  );
  check(
    "…and KICKS the queued turn's wake time to now",
    Number(kicked.rows[0]?.next_attempt_at) <= Date.now(),
  );

  const leased = await leaseDueStudioTurn();
  check("the runner leases the due turn", leased?.shortId === qTurn.id);
  if (leased) {
    await runQueuedStudioTurn(leased);
    const fired = await asJson(await poor.fetch(`/api/studio/sessions/${poorSession.id}`));
    const firedTurn = (fired.turns as Turn[]).find((t) => t.id === qTurn.id);
    check("the runner derives + generates the queued turn", firedTurn?.status === "ready");
    check(
      "…delivering its images",
      !!firedTurn && firedTurn.images.length === firedTurn.imagesRequested && firedTurn.images.length > 0,
      `got ${firedTurn?.images.length}`,
    );
  }

  const replay = await handleStripeEvent(fakeEvent);
  check("replaying the SAME event credits nothing (ledger idempotency)", replay.applied === false);
  check("…balance unchanged after the replay", (await getBalance(poorId)).balanceMicro >= 5_000_000 - 2 * STD_PRICE - 10_000);

  // ── Zero-balance queue → in-sheet PaymentIntent credit (slice 2) ───────────
  console.log("\nZero-balance queue → payment_intent.succeeded → kick\n");
  const poor2 = await makeUser(`studio-${RUN}-poor2@local.dev`, "Poor2");
  const poor2Id = await userId(`studio-${RUN}-poor2@local.dev`);
  const poor2Char = await seedCharacter(poor2Id, "q", "Wren");
  const p2Create = await asJson(
    await poor2.fetch("/api/studio/sessions", json({ characterRef: poor2Char.shortId })),
  );
  const p2Session = p2Create.session as { id: string; shortId: string };
  const p2Res = await poor2.fetch(
    `/api/studio/sessions/${p2Session.id}/turns`,
    json({ text: "Queue me until my card clears" }),
  );
  const p2Turn = (await asJson(p2Res)).turn as Turn;
  check("a broke send queues (PI variant)", p2Res.status === 200 && p2Turn?.status === "queued");
  await pgPool.query(`UPDATE studio_turn SET next_attempt_at = $1 WHERE id = $2`, [
    Date.now() + 60_000,
    await turnUuid(p2Turn.id),
  ]);

  // The intent route keys its payment_topup row by the PI id — that row is how
  // the webhook recognises an in-sheet PI as OURS to credit.
  const piId = `pi_studio_${RUN}`;
  await pgPool.query(
    `INSERT INTO payment_topup (id, user_id, provider, provider_ref, amount_micro, status)
     VALUES ($1, $2, 'stripe', $3, $4, 'created')`,
    [randomUUID(), poor2Id, piId, 5_000_000],
  );
  const piEvent = {
    id: `evt_studio_pi_${RUN}`,
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: piId,
        object: "payment_intent",
        status: "succeeded",
        currency: "usd",
        amount_received: 500, // $5.00 — Stripe's settled figure, what we credit
        metadata: { userId: poor2Id },
      },
    },
  } as unknown as Parameters<typeof handleStripeEvent>[0];
  const piCredited = await handleStripeEvent(piEvent);
  check("payment_intent.succeeded credits the wallet", piCredited.applied === true);
  check("…balance = $5", (await getBalance(poor2Id)).balanceMicro === 5_000_000);
  const piKicked = await pgPool.query<{ next_attempt_at: string }>(
    `SELECT next_attempt_at FROM studio_turn WHERE id = $1`,
    [await turnUuid(p2Turn.id)],
  );
  check(
    "…and KICKS the queued turn's wake time to now",
    Number(piKicked.rows[0]?.next_attempt_at) <= Date.now(),
  );
  const piReplay = await handleStripeEvent(piEvent);
  check("PI event replay credits nothing (ledger idempotency)", piReplay.applied === false);
  check("…balance unchanged after the PI replay", (await getBalance(poor2Id)).balanceMicro === 5_000_000);

  // A Checkout-originated PI has NO payment_topup row keyed by its id — the
  // webhook must IGNORE it (its credit belongs to checkout.session.completed;
  // handling both would double-credit under two different event ids).
  const strayPi = await handleStripeEvent({
    id: `evt_stray_pi_${RUN}`,
    type: "payment_intent.succeeded",
    data: {
      object: {
        id: `pi_stray_${RUN}`,
        object: "payment_intent",
        status: "succeeded",
        currency: "usd",
        amount_received: 700,
        metadata: { userId: poor2Id },
      },
    },
  } as unknown as Parameters<typeof handleStripeEvent>[0]);
  check("a PI with NO topup row credits NOTHING (Checkout double-credit guard)", strayPi.applied === false);
  check("…balance unchanged after the stray PI", (await getBalance(poor2Id)).balanceMicro === 5_000_000);

  // ── Queue lease vs kick, run-time clamp, durable runner (audit ST-F3/F4/F5) ─
  console.log("\nQueue: lease vs kick (F4), run-time clamp (F3), durable renders (F5)\n");
  const p2Uuid = await turnUuid(p2Turn.id);
  const leasedP2 = await leaseDueStudioTurn();
  check("the kicked PI turn leases", leasedP2?.id === p2Uuid);
  await kickQueuedStudioTurns(poor2Id);
  const afterKick = await pgPool.query<{ next_attempt_at: string; leased_until: string | null }>(
    `SELECT next_attempt_at, leased_until FROM studio_turn WHERE id = $1`,
    [p2Uuid],
  );
  check(
    "a payment kick does NOT pull a LEASED turn back to now (no second replica can re-run it)",
    Number(afterKick.rows[0]?.next_attempt_at) > Date.now() + 5 * 60_000 &&
      Number(afterKick.rows[0]?.leased_until) > Date.now(),
    JSON.stringify(afterKick.rows[0]),
  );
  check("…and it is not leaseable again", (await leaseDueStudioTurn()) === null);
  // The lease expiring (a runner that died) makes the row kickable again.
  await pgPool.query(`UPDATE studio_turn SET leased_until = $1 WHERE id = $2`, [Date.now() - 1, p2Uuid]);
  await kickQueuedStudioTurns(poor2Id);
  const afterExpiredKick = await pgPool.query<{ next_attempt_at: string }>(
    `SELECT next_attempt_at FROM studio_turn WHERE id = $1`,
    [p2Uuid],
  );
  check("an EXPIRED lease is kicked normally", Number(afterExpiredKick.rows[0]?.next_attempt_at) <= Date.now());

  // F3: the enqueue froze 4 images (settings), the wallet affords 2 → the turn
  // admits to 2, delivers 2, records nothing — not "1–2 of 4" in silence.
  await pgPool.query(`UPDATE studio_turn SET images_requested = 4 WHERE id = $1`, [p2Uuid]);
  const p2Bal = (await getBalance(poor2Id)).balanceMicro;
  // Just under 3 images: the assistant task's transient reserve fits in the
  // remainder (< one image), so the turn runs live and clamps to 2.
  await adjust({ userId: poor2Id, amountMicro: 3 * STD_PRICE - 1 - p2Bal, kind: "adjustment", source: "admin", refId: `clamp-${RUN}` });
  const leasedP2b = await leaseDueStudioTurn();
  check("the turn leases again", leasedP2b?.id === p2Uuid);
  if (leasedP2b) await runQueuedStudioTurn(leasedP2b);
  const p2Detail = await asJson(await poor2.fetch(`/api/studio/sessions/${p2Session.id}`));
  const p2Fired = (p2Detail.turns as (Turn & { filling: boolean })[]).find((t) => t.id === p2Turn.id);
  check(
    "the runner clamps imagesRequested to what the wallet affords (2 of the frozen 4)",
    p2Fired?.status === "ready" && p2Fired.imagesRequested === 2,
    JSON.stringify({ status: p2Fired?.status, requested: p2Fired?.imagesRequested, balance: (await getBalance(poor2Id)).availableMicro }),
  );
  check(
    "…delivers exactly those, with NO failure entry",
    !!p2Fired && p2Fired.images.length === 2 && p2Fired.failures.length === 0,
    JSON.stringify({ images: p2Fired?.images.length, failures: p2Fired?.failures }),
  );
  const p2Lease = await pgPool.query<{ leased_until: string | null }>(`SELECT leased_until FROM studio_turn WHERE id = $1`, [p2Uuid]);
  check("the lease is released when the run exits", p2Lease.rows[0]?.leased_until === null);
  check("…so the wire no longer says filling", p2Fired?.filling === false);

  // F3: a mid-loop 402 leaves a failure entry — in the ONE per-image entry
  // point both the client loop and the runner call. (Re-open the turn by one
  // image; the wallet now holds < one image.)
  await pgPool.query(`UPDATE studio_turn SET images_requested = 3 WHERE id = $1`, [p2Uuid]);
  const shortRes = await generateStudioTurnImage(poor2Id, p2Turn.id);
  check("a broke per-image request is insufficient_balance", !shortRes.ok && shortRes.code === "insufficient_balance");
  const p2Short = (
    (await asJson(await poor2.fetch(`/api/studio/sessions/${p2Session.id}`))).turns as Turn[]
  ).find((t) => t.id === p2Turn.id);
  check(
    "…and the turn carries an insufficient_balance failure entry (the thread says so)",
    !!p2Short && p2Short.failures.some((f) => f.code === "insufficient_balance"),
    JSON.stringify(p2Short?.failures),
  );

  // F5: the runner renders DURABLY — a provider past the deadline hands the
  // job to the sweeper (one task row, no per-retry re-submission), the wire
  // says `filling` meanwhile, and the sweep attaches the image to the turn.
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(
    JSON.stringify({ ...JSON.parse(REPLY_READY), imagePrompt: "portrait FAKE_IMAGE_PENDING", useReference: false }),
  );
  const { sweepImageRenderTasks } = await import("@/lib/images/render-tasks");
  const qDurableId = randomUUID();
  await pgPool.query(
    `INSERT INTO studio_turn (id, short_id, session_id, user_id, seq, user_text, status, images_requested,
       image_ids, failures, attempts, next_attempt_at, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 91, 'queued, slow provider', 'queued', 1, '[]'::jsonb, '[]'::jsonb, 0, $4, $5)`,
    [qDurableId, await sessionUuid(poor2Id, p2Session.id), poor2Id, Date.now() - 1000, Date.now()],
  );
  // One image + the assistant task's REAL hold — the product's own number
  // (studio-free-grant.ts), not a hand-typed headroom: `+ 10_000` stopped
  // covering the cost-plus hold on char-concept and this turn silently re-queued.
  await fund(poor2Id, STD_PRICE + (await freeGrantTaskHeadroomMicro()));
  const leasedDurable = await leaseDueStudioTurn();
  check("the slow-provider queued turn leases", leasedDurable?.id === qDurableId);
  if (leasedDurable) await runQueuedStudioTurn(leasedDurable);
  const durableTasks = await pgPool.query<{ status: string }>(
    `SELECT status FROM image_render_task WHERE user_id = $1 AND origin = 'studio_turn' AND origin_ref = $2`,
    [poor2Id, qDurableId],
  );
  check(
    "the runner's render went durable: exactly ONE live task row, no retry re-submissions",
    durableTasks.rows.length === 1 && durableTasks.rows[0]?.status !== "failed",
    JSON.stringify(durableTasks.rows),
  );
  const durableShort = await shortIdOf(pgPool, "studio_turn", qDurableId);
  const pendingWire = ((await asJson(await poor2.fetch(`/api/studio/sessions/${p2Session.id}`))).turns as (Turn & { filling: boolean })[])
    .find((t) => t.id === durableShort);
  check(
    "…the wire reports the turn as FILLING (no Retry chip, spinner tiles) with no failure entry",
    pendingWire?.status === "ready" && pendingWire.filling === true && pendingWire.images.length === 0 && pendingWire.failures.length === 0,
    JSON.stringify(pendingWire),
  );
  const sweptStudio = await sweepImageRenderTasks();
  check("the sweeper delivers the job", sweptStudio.delivered >= 1, JSON.stringify(sweptStudio));
  const deliveredWire = ((await asJson(await poor2.fetch(`/api/studio/sessions/${p2Session.id}`))).turns as (Turn & { filling: boolean })[])
    .find((t) => t.id === durableShort);
  check(
    "…attaching the image to the turn; filling drops",
    deliveredWire?.images.length === 1 && deliveredWire.filling === false,
    JSON.stringify(deliveredWire),
  );
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);

  // ── Session delete keeps images ────────────────────────────────────────────
  console.log("\nThread-only delete\n");
  const imagesBefore = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM generated_image WHERE user_id = $1`,
    [ownerId],
  );
  // Captured before the delete — afterwards the ref no longer resolves.
  const sessionUuidForDelete = await sessionUuid(ownerId, session.id);
  const del = await owner.fetch(`/api/studio/sessions/${session.id}`, { method: "DELETE" });
  check("session delete succeeds", del.status === 200);
  const gone = await owner.fetch(`/api/studio/sessions/${session.id}`);
  check("…the thread is gone (404)", gone.status === 404);
  const turnsLeft = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM studio_turn WHERE session_id = $1`,
    [sessionUuidForDelete],
  );
  check("…its turns cascaded", Number(turnsLeft.rows[0]?.n) === 0);
  const imagesAfter = await pgPool.query<{ n: string }>(
    `SELECT count(*) AS n FROM generated_image WHERE user_id = $1`,
    [ownerId],
  );
  check(
    "…but every image SURVIVES in the library",
    imagesAfter.rows[0]?.n === imagesBefore.rows[0]?.n && Number(imagesAfter.rows[0]?.n) > 0,
  );
  {
    // M-29: with its session gone, the viewer falls back to the character's studio.
    const imgId = String((img1.image as { id: string }).id);
    const html = await (await owner.fetch(`/images/${imgId}`)).text();
    check(
      "…and its viewer's Open in Studio falls back to the character's studio",
      html.includes(`href="/studio/${charRef}"`) && !html.includes(`/studio/${charRef}/${session.id}`),
    );
  }

  // ── The reaper ─────────────────────────────────────────────────────────────
  console.log("\nReaper\n");
  const staleId = randomUUID();
  await pgPool.query(
    `INSERT INTO studio_turn (id, short_id, session_id, user_id, seq, user_text, status, images_requested,
       image_ids, failures, attempts, next_attempt_at, created_at)
     VALUES ($1, ${shortIdSql()}, $2, $3, 99, 'stale', 'queued', 2, '[]'::jsonb, '[]'::jsonb, 0, $4, $5)`,
    [staleId, await sessionUuid(poorId, poorSession.id), poorId, Date.now() + 60_000,
     Date.now() - 25 * 60 * 60_000],
  );
  const reaped = await expireStaleStudioTurns();
  check("the reaper expires >24h-old queued turns", reaped >= 1);
  const staleRow = await pgPool.query<{ status: string; failures: unknown }>(
    `SELECT status, failures FROM studio_turn WHERE id = $1`,
    [staleId],
  );
  check(
    "…as failed/payment_timeout",
    staleRow.rows[0]?.status === "failed" &&
      JSON.stringify(staleRow.rows[0]?.failures).includes("payment_timeout"),
  );

  // ── Image-failure spike watch (in-process) ─────────────────────────────────
  console.log("\nFailure-spike watch\n");
  const { sweepImageFailureSpike, __resetFailureWatchForTest } = await import(
    "@/lib/images/failure-watch"
  );
  __resetFailureWatchForTest();
  process.env.CHAR_IMAGE_FAILURE_ALERT_THRESHOLD = "3";
  for (let i = 0; i < 3; i++) {
    await pgPool.query(
      `INSERT INTO analytics_event (id, user_id, name, props) VALUES (gen_random_uuid(), $1, 'image_generation_failed', '{}'::jsonb)`,
      [ownerId],
    );
  }
  // The spike must also reach Discord (the channel INDEPENDENT of the error
  // backend). postDiscordBilling is fire-and-forget, so capture the webhook
  // POST with a throwaway local listener.
  const discordHits: string[] = [];
  const { createServer } = await import("node:http");
  const hookServer = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += String(c)));
    req.on("end", () => {
      discordHits.push(body);
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", resolve));
  const hookAddr = hookServer.address();
  const prevHook = process.env.DISCORD_BILLING_WEBHOOK_URL;
  process.env.DISCORD_BILLING_WEBHOOK_URL =
    hookAddr && typeof hookAddr === "object" ? `http://127.0.0.1:${hookAddr.port}/hook` : "";
  const spike = await sweepImageFailureSpike();
  check("a failure spike over the threshold ALERTS", spike.alerted && spike.count >= 3, JSON.stringify(spike));
  for (let i = 0; i < 20 && discordHits.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
  check(
    "…and mirrors to the Discord billing channel",
    discordHits.some((b) => b.includes("image failure spike")),
    JSON.stringify(discordHits),
  );
  if (prevHook === undefined) delete process.env.DISCORD_BILLING_WEBHOOK_URL;
  else process.env.DISCORD_BILLING_WEBHOOK_URL = prevHook;
  hookServer.close();
  const again = await sweepImageFailureSpike();
  check("…but at most once per cooldown", !again.alerted);
  process.env.CHAR_IMAGE_FAILURE_ALERT_THRESHOLD = "0";
  __resetFailureWatchForTest();
  const off = await sweepImageFailureSpike();
  check("threshold 0 disables the watch", !off.alerted && off.count === 0);
  delete process.env.CHAR_IMAGE_FAILURE_ALERT_THRESHOLD;

  // ── Settings round-trip ────────────────────────────────────────────────────
  console.log("\nStudio settings\n");
  const put = await owner.fetch("/api/settings", {
    ...json({ studioQuality: "ultra", studioImagesPerTurn: 4 }),
    method: "PUT",
  });
  check("studio settings persist via PUT /api/settings", put.status === 200, `status ${put.status}`);
  const settings = await asJson(await owner.fetch("/api/settings"));
  const s = settings.settings as { studioQuality?: string; studioImagesPerTurn?: number } | undefined;
  const flat = settings as { studioQuality?: string; studioImagesPerTurn?: number };
  const readQuality = s?.studioQuality ?? flat.studioQuality;
  const readCount = s?.studioImagesPerTurn ?? flat.studioImagesPerTurn;
  check("…and read back", readQuality === "ultra" && readCount === 4, JSON.stringify({ readQuality, readCount }));
  const badPut = await owner.fetch("/api/settings", {
    ...json({ studioImagesPerTurn: 3 }),
    method: "PUT",
  });
  check("an invalid images-per-turn (3) is rejected", badPut.status === 400, `status ${badPut.status}`);

  // ── Community characters (slice 4): generable read + clone-on-pick ────────
  console.log("\nCommunity characters (generable flag + silent clone)\n");
  // The SQL search itself (q, chips, paging, liveness, isolation) is
  // test:studio-community-search; this is the studio's read + clone path.
  const { studioCommunityPage } = await import("@/lib/studio/studio-community");
  const { loadPickerCharacters } = await import("@/app/studio/[characterRef]/load-studio");
  // Every opted-in row for a viewer (the dev catalog is small; CI's is empty).
  const listGenerable = async (viewer: string) =>
    (await studioCommunityPage(viewer, { terms: [], chip: "all", sort: "popular", offset: 0, limit: 10_000 })).items;

  const pubA = await seedPublished(ownerId, "ca", `CommA ${RUN}`, { allow: true });
  const pubB = await seedPublished(ownerId, "cb", `CommB ${RUN}`, { allow: false });
  const pubC = await seedPublished(ownerId, "cc", `CommC ${RUN}`, { allow: true, archived: true });
  const pubD = await seedPublished(ownerId, "cd", `CommD ${RUN}`, { allow: true, removed: true });
  // Searchable card text on A: the hook + desire lists must reach the OWN
  // picker's server search; the system prompt must not.
  await pgPool.query(
    `UPDATE character_card SET card = jsonb_set(card, '{data}', $2::jsonb) WHERE card_id = $1`,
    [
      pubA.cardId,
      JSON.stringify({
        personality: "quietly furious",
        system_prompt: "zqxsysprompt",
        extensions: {
          identity: { age: "30", pronouns: "she/her", hook: "owes the harbourmaster" },
          desire: { kinks: ["candlewax"], turnOns: ["velvet gloves"], turnOffs: ["loud chewing"] },
        },
      }),
    ],
  );

  // Read level (the browse surfaces' one data source), asserted in-process.
  const generable = await listGenerable(otherId);
  const names = new Set(generable.map((g) => g.name));
  check("the generable read returns a flag-on live character", names.has(`CommA ${RUN}`));
  check("🔒 a character WITHOUT the flag never appears", !names.has(`CommB ${RUN}`));
  check("🔒 an ARCHIVED character is excluded despite the flag", !names.has(`CommC ${RUN}`));
  check("🔒 a REMOVED character is excluded despite the flag", !names.has(`CommD ${RUN}`));
  const rowA = generable.find((g) => g.publicId === pubA.publicId);
  check("the row carries the clone target + public avatar path",
    rowA?.publicId === pubA.publicId && rowA.avatarPath.includes("/api/public-avatars/"),
    JSON.stringify(rowA));
  check("isMine is computed for the VIEWER (other didn't publish A)", rowA?.isMine === false);
  const asPublisher = await listGenerable(ownerId);
  check("…and true for the publisher", asPublisher.find((g) => g.publicId === pubA.publicId)?.isMine === true);
  check("🔒 community rows ship no search haystack (search is a request now)",
    rowA !== undefined && !("searchText" in rowA));

  // The own picker's search is a SERVER request now (Prompt 5): the
  // library's query over `?shape=studio`. The card text reaches it (hook,
  // kinks); the prompt plumbing never does; another user never sees it.
  type OwnPage = { items: { ref: string; name: string }[]; total: number };
  const ownSearch = async (who: typeof owner, q: string) =>
    (await (await who.fetch(`/api/characters?shape=studio&q=${encodeURIComponent(q)}`)).json()) as OwnPage;
  const hasA = (p: OwnPage) => p.items.some((c) => c.name === `CommA ${RUN}`);
  check("own picker search finds a character by its hook and kinks",
    hasA(await ownSearch(owner, "owes the harbourmaster")) && hasA(await ownSearch(owner, "candlewax")));
  check("🔒 own picker search never matches the system prompt", !hasA(await ownSearch(owner, "zqxsysprompt")));
  check("🔒 another user's own picker search never returns the owner's character",
    !hasA(await ownSearch(other, "harbourmaster")));
  const ownRows = await loadPickerCharacters(ownerId);
  check("the picker's sections are bounded server rows with a server count",
    ownRows.mine.items.length <= 5 && ownRows.mine.total >= ownRows.mine.items.length &&
      ownRows.mine.items.every((c) => !("searchText" in c)), JSON.stringify(ownRows.mine.total));
  check("🔒 ?shape=studio with no session is a 401",
    (await fetch(`${BASE}/api/characters?shape=studio&q=a`)).status === 401);
  check("?shape=<unknown> is a 400", (await owner.fetch("/api/characters?shape=bogus")).status === 400);
  check("?shape=studio with a bad offset is a 400",
    (await owner.fetch("/api/characters?shape=studio&offset=-1")).status === 400);

  // The studio home (fresh user, no studio pointer) renders the shelf from the
  // same read: flag-on present, flag-off absent.
  const fresh = await makeUser(FRESH_EMAIL, "Fresh");
  const home = await fresh.fetch("/studio");
  const homeHtml = await home.text();
  check("/studio home shows the generable community character", homeHtml.includes(`CommA ${RUN}`));
  check("…and not the flag-off / dead ones",
    !homeHtml.includes(`CommB ${RUN}`) && !homeHtml.includes(`CommC ${RUN}`) && !homeHtml.includes(`CommD ${RUN}`));

  // Pick → clone → land. The clone endpoint is the EXISTING Discover door;
  // the flag gates discovery, never cloneability.
  const cloneOnce = await asJson(await other.fetch(`/api/community/characters/${pubA.publicId}/clone`, json({})));
  const cloneTwice = await asJson(await other.fetch(`/api/community/characters/${pubA.publicId}/clone`, json({})));
  // §10 A2: the clone route hands back ONE id, the clone's humane ref. The
  // lineage uuid stays server-side, so the ownership assertions below resolve
  // it here rather than reading it off the wire.
  const lineageOfRef = async (ref: unknown) => {
    const { rows } = await pgPool.query<{ id: string; user_id: string }>(
      `SELECT id, user_id FROM character_lineage WHERE short_id = $1`,
      [String(ref)],
    );
    return rows[0] ?? null;
  };
  check("clone returns a humane ref (and no uuid)", isPublicId(String(cloneOnce.ref)) && cloneOnce.lineageId === undefined);
  check("cloning twice is idempotent (same lineage)", cloneOnce.ref === cloneTwice.ref,
    `${String(cloneOnce.ref)} vs ${String(cloneTwice.ref)}`);
  const cloneRow = await lineageOfRef(cloneOnce.ref);
  check("🔒 the clone lineage belongs to the PICKER", cloneRow?.user_id === otherId);

  const ownerClone = await asJson(await owner.fetch(`/api/community/characters/${pubA.publicId}/clone`, json({})));
  check("the publisher picking their own character resolves to the SOURCE lineage",
    (await lineageOfRef(ownerClone.ref))?.id === pubA.lineageId, String(ownerClone.ref));
  check("🔒 cross-user: picker's clone ≠ publisher's lineage", cloneOnce.ref !== ownerClone.ref);

  const flagOff = await other.fetch(`/api/community/characters/${pubB.publicId}/clone`, json({}));
  check("a flag-OFF live character still clones (flag gates discovery only)", flagOff.status === 200,
    `status ${flagOff.status}`);
  const cloneArchived = await other.fetch(`/api/community/characters/${pubC.publicId}/clone`, json({}));
  const cloneRemoved = await other.fetch(`/api/community/characters/${pubD.publicId}/clone`, json({}));
  check("🔒 an archived character can't be cloned (404)", cloneArchived.status === 404, `status ${cloneArchived.status}`);
  check("🔒 a removed character can't be cloned (404)", cloneRemoved.status === 404, `status ${cloneRemoved.status}`);

  // Landing: the clone's studio URL resolves under the picker (redirects into
  // its resume-or-new session — the room the router.push targets).
  const land = await other.fetch(`/studio/${String(cloneOnce.ref)}`);
  check("the clone's studio URL lands (redirect into a session)",
    land.status === 307 || land.status === 303 || land.status === 200, `status ${land.status}`);

  // §15.9: /studio ALWAYS renders. `other` now has a studio pointer (the landing
  // above created a session), and before the URL redesign that made /studio
  // redirect them into the room — so the only browse surface in the studio was
  // unreachable for exactly the users who had used it. Resume is a card now.
  {
    const returning = await other.fetch("/studio");
    check("/studio renders for a RETURNING user (no auto-redirect)", returning.status === 200,
      `status ${returning.status} loc ${returning.headers.get("location") ?? "-"}`);
    const html = await returning.text();
    // The banner became the cast row's first card (fold, 2026-09-15): its
    // meta line reads "Continue · <when>" for the most recent studio session.
    check("…offering the last session as the row's “Continue” card", html.includes("Continue · "));
    check("…still showing the browse surface underneath",
      html.includes("Who are we creating today?"));
  }

  // ── Free first generation (slice 5) ─────────────────────────────────────
  console.log("\nFree first generation (promo grant)\n");
  process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);
  const stdPriceForGrant = await tierPriceMicro("standard");
  if (stdPriceForGrant == null) throw new Error("no standard-tier price for the free-grant test");

  const freeUser = await makeUser(`studio-${RUN}-free@local.dev`, "FreeUser");
  const freeUserId = await userId(`studio-${RUN}-free@local.dev`);
  const freeChar = await seedCharacter(freeUserId, "f", "Nyra");

  const balBeforeGrant = (await getBalance(freeUserId)).balanceMicro;
  check("a brand-new user starts at $0", balBeforeGrant === 0);

  const grant1 = await ensureStudioFreeGrant(freeUserId);
  check("a first-ever visit claims the grant (eligible)", grant1.eligible === true);
  const balAfterGrant = (await getBalance(freeUserId)).balanceMicro;
  check(
    "…crediting more than just the bare tier price (assistant-task headroom included)",
    balAfterGrant > stdPriceForGrant,
    `credited ${balAfterGrant}, tier price ${stdPriceForGrant}`,
  );

  const grant2 = await ensureStudioFreeGrant(freeUserId);
  check("a second call is idempotent (still eligible)", grant2.eligible === true);
  check(
    "…and does NOT double-credit",
    (await getBalance(freeUserId)).balanceMicro === balAfterGrant,
  );

  const redemptionRows = await pgPool.query<{ campaign_id: string; remaining_micro: string }>(
    `SELECT campaign_id, remaining_micro FROM promo_redemption WHERE user_id = $1 AND dedupe_key = $1`,
    [freeUserId],
  );
  check(
    "exactly ONE redemption row exists, on the singleton campaign",
    redemptionRows.rows.length === 1 && redemptionRows.rows[0]?.campaign_id === "studio-first-free",
    JSON.stringify(redemptionRows.rows),
  );

  const grants = await activePromoGrants(freeUserId);
  check(
    "activePromoGrants reports it as studio_first_free (not mis-derived as topup_bonus)",
    grants.some((g) => g.kind === "studio_first_free" && g.remainingMicro === balAfterGrant),
    JSON.stringify(grants),
  );
  const ledgerRow = await pgPool.query<{ meta: Record<string, unknown> }>(
    `SELECT meta FROM wallet_ledger WHERE user_id = $1 AND source = 'promo' ORDER BY created_at ASC LIMIT 1`,
    [freeUserId],
  );
  check(
    "…and the wallet ledger row is tagged studio_first_free",
    ledgerRow.rows[0]?.meta?.kind === "studio_first_free",
  );

  // The RSC data assembler's freeFirstImage flag — the ONE thing the first-run
  // CTA branches on (studio-thread.tsx). Tested in-process against
  // loadStudioRoom directly: seedCharacter's hand-built shortId doesn't satisfy
  // the PAGE route's strict 12-char public-id format (isPublicId), which only
  // that route enforces — the API routes this suite otherwise exercises are
  // deliberately more lenient, so a full page-HTML fetch isn't a viable check
  // here without changing shared test-seeding infra.
  const { loadStudioRoom } = await import("@/app/studio/[characterRef]/load-studio");
  const freeSessCreate = await asJson(
    await freeUser.fetch("/api/studio/sessions", json({ characterRef: freeChar.shortId })),
  );
  const freeSess = freeSessCreate.session as { id: string };
  const freeRoomData = await loadStudioRoom(freeUserId, freeChar.lineageId, freeSess.id);
  check(
    "the room's freeFirstImage flag is true while the grant is unspent",
    freeRoomData?.freeFirstImage === true,
  );

  const pausedEmail = `studio-${RUN}-paused@local.dev`;
  const pausedUser = await makeUser(pausedEmail, "PausedUser");
  const pausedUserId = await userId(pausedEmail);
  const pausedChar = await seedCharacter(pausedUserId, "pz", "Orin");
  // try/finally: this mutates the SINGLETON campaign row (shared across runs,
  // including real dev use) — a thrown assertion between pause and unpause
  // must never leave the real feature dark.
  await pgPool.query(`UPDATE promo_campaign SET status = 'paused' WHERE id = 'studio-first-free'`);
  try {
    const pausedGrant = await ensureStudioFreeGrant(pausedUserId);
    check("🔒 a paused campaign fails closed (no grant, not eligible)", pausedGrant.eligible === false);
    check("…and no wallet credit happened", (await getBalance(pausedUserId)).balanceMicro === 0);
    const pausedSessCreate = await asJson(
      await pausedUser.fetch("/api/studio/sessions", json({ characterRef: pausedChar.shortId })),
    );
    const pausedSess = pausedSessCreate.session as { id: string };
    const pausedRoomData = await loadStudioRoom(pausedUserId, pausedChar.lineageId, pausedSess.id);
    check(
      "…and the room's freeFirstImage flag never promises 'free' when the grant is absent",
      pausedRoomData?.freeFirstImage === false,
    );
  } finally {
    await pgPool.query(`UPDATE promo_campaign SET status = 'active' WHERE id = 'studio-first-free'`);
  }

  // The grant funds a REAL turn — the assistant task's OWN reserve must clear
  // on the SAME balance (the whole reason for the headroom above), and the
  // spend must draw from the grant via the existing promo-first FIFO.
  const freeSessRow = await resolveStudioSession(freeUserId, freeSess.id);
  if (!freeSessRow) throw new Error("free-grant session vanished");
  const freeTurnResult = await createStudioTurn(freeUserId, freeSessRow, "A portrait for free");
  check(
    "the grant-funded first turn runs LIVE (not queued)",
    freeTurnResult.ok && freeTurnResult.queued === false && freeTurnResult.turn.status === "ready",
    freeTurnResult.ok
      ? `status=${freeTurnResult.turn.status} queued=${freeTurnResult.queued}`
      : `failed: ${freeTurnResult.code}`,
  );
  const afterTurnRedemption = await pgPool.query<{ remaining_micro: string }>(
    `SELECT remaining_micro FROM promo_redemption WHERE user_id = $1 AND campaign_id = 'studio-first-free'`,
    [freeUserId],
  );
  check(
    "…and the assistant task's cost was drawn from the grant via the promo FIFO",
    Number(afterTurnRedemption.rows[0]?.remaining_micro ?? -1) < balAfterGrant,
    `remaining=${afterTurnRedemption.rows[0]?.remaining_micro}`,
  );
  if (freeTurnResult.ok) {
    // The grant's CONTRACT is one free image + task headroom (studio-free-grant.ts)
    // — not "every requested image". The old assertion demanded all
    // imagesRequested (2) deliver off the grant, which only ever passed because
    // the dev roster's numbers left 386µ of headroom crumbs after the second
    // image (864 task + 2×3,750 ≤ 3,750+5,000); on the example roster's
    // correctly-3×-priced standard model the same math is 364µ short and the
    // nightly failed (run 32016239624). Assert the promise, not the accident:
    // the FIRST image must deliver off the grant; a further image either fits
    // the leftovers or fails cleanly as insufficient_balance — never anything
    // else, and never a charge.
    const first = await generateStudioTurnImage(freeUserId, freeTurnResult.turn.id);
    check("…and the FIRST image (the grant's promise) delivers off the grant", first.ok, first.ok ? "" : `code=${first.code}`);
    const second = await generateStudioTurnImage(freeUserId, freeTurnResult.turn.id);
    check(
      "…and a further image either fits the leftovers or fails cleanly (never a charge)",
      // THREE clean outcomes, all roster-dependent and none of them a charge:
      //   ok                    — the leftovers covered another image;
      //   insufficient_balance  — they did not;
      //   turn_not_ready        — the turn only ever ASKED for one image, because
      //                           `clampedImagesPerTurn` floors imagesPerTurn at
      //                           what the balance affords, and a 1-image grant
      //                           affords exactly one. That is the grant's
      //                           contract working, not a failure.
      // Anything else means an image was attempted past what was paid for.
      second.ok || second.code === "insufficient_balance" || second.code === "turn_not_ready",
      second.ok ? "delivered off leftovers" : `code=${second.code}`,
    );
  }

  // ── LLM lore-hook opener (slice 5) ──────────────────────────────────────
  // ── Visual consistency (2026-09-06): pinned look → server-composed identity,
  // default img2img from the canonical avatar, session-scoped trait override ──
  console.log("\nVisual consistency — pinned look, default reference, session override\n");
  {
    const { pickStudioModel } = await import("@/lib/studio/models");
    const { generateImage } = await import("@/lib/images/generate");
    const { applyImageAsAvatar, deleteUserImage } = await import("@/lib/images/library");
    const { getMemberByLineage } = await import("@/lib/characters/creator-store");
    const { setSessionVisualOverride } = await import("@/lib/studio/sessions");
    const { renderVisualIdentity } = await import("@/lib/images/visual-identity");
    const { readSettings } = await import("@/lib/settings/settings");

    const vChar = await seedCharacter(ownerId, "vi", "Vera", { age: "31", pronouns: "she/her", hook: "she owes you" });
    const { idea: vIdea } = await createOrReopenIdea(ownerId, `studio visual ${RUN}`);
    const vMember = await createCastMember(ownerId, { lineageId: vChar.lineageId, ideaId: vIdea.id });
    if (!vMember) throw new Error("visual cast member insert failed");
    const VISUAL = { age_look: "early thirties", hair: "cropped silver hair", eyes: "grey eyes", skin: "pale skin", build: "tall, wiry", marks: ["harbour tattoo"], outfit: "oilskin coat" };
    // No product path writes a pinned visual except the blueprint (creator-build); the
    // suite pins it directly, the way the build would have.
    await pgPool.query(`UPDATE creator_cast_member SET visual = $2::jsonb WHERE id = $1`, [vMember.id, JSON.stringify(VISUAL)]);

    // The canonical portrait: rendered on the model the READY reply's style resolves
    // to (the default-reference gate requires the turn's model to match it), then
    // picked as the avatar — which is what records the reference.
    const vTier = (await readSettings(ownerId)).studioQuality;
    const vModel = await pickStudioModel(vTier, "photorealistic");
    if (!vModel) throw new Error("no studio model for the visual tests");
    const canon = await generateImage(ownerId, { modelId: vModel.id, characterLineageId: vChar.lineageId, prompt: "canonical portrait", orientation: "portrait" });
    check("visual: canonical portrait rendered", canon.ok, canon.ok ? "" : canon.code);
    if (!canon.ok) throw new Error("canonical render failed");
    const picked = await applyImageAsAvatar(ownerId, canon.ref, { kind: "character", characterLineageId: vChar.lineageId });
    check("visual: picking the avatar records the canonical reference on the member", picked.ok && (await getMemberByLineage(ownerId, vChar.lineageId))?.referenceImageId === canon.id);

    const vCreated = await asJson(await owner.fetch("/api/studio/sessions", json({ characterRef: vChar.shortId })));
    const vSess = await resolveStudioSession(ownerId, (vCreated.session as { id: string }).id);
    if (!vSess) throw new Error("visual session vanished");
    const identity = (v: typeof VISUAL) => renderVisualIdentity(v, "she/her", vModel.promptFormat, { outfit: false });
    const turnRow = async (ref: string) =>
      (await pgPool.query<{ reference_image_id: string | null; image_prompt: string | null }>(
        `SELECT reference_image_id, image_prompt FROM studio_turn WHERE id = $1`, [await turnUuid(ref)],
      )).rows[0];

    // 1. Default reference + server-composed identity.
    //
    // The default avatar-seeded img2img fires only when the tier's model can
    // img2img (studio/turns.ts `defaultReference`). Since Venice became the
    // primary txt2img provider (2026-09-11) the tier default is a
    // `capabilities: []` row, so on this roster the DEFAULT reference is off
    // platform-wide and identity rests on the server-composed visual identity
    // below plus seed anchoring (image-provider-options.md §3e) — an explicit
    // ↪ Reference still works, because it renders on the reference's own model.
    // So the assertion here is conditional on the live roster rather than
    // hard-coded: put an img2img-capable row first in catalog order and the
    // original behaviour (and this test) comes back unchanged.
    const defaultRefPossible = vModel.capabilities.includes("img2img");
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);
    const v1 = await createStudioTurn(ownerId, vSess, "smile at the camera");
    const r1 = v1.ok ? await turnRow(v1.turn.id) : undefined;
    if (defaultRefPossible) {
      check("default reference: the turn renders img2img from the canonical avatar", v1.ok && v1.turn.reference?.id === canon.ref);
      check("default reference: persisted on the turn row", r1?.reference_image_id === canon.id);
    } else {
      check(
        `default reference: OFF on a non-img2img tier model (${vModel.id}) — and the turn still renders txt2img`,
        v1.ok && v1.turn.status === "ready" && v1.turn.reference === null,
        v1.ok ? `status ${v1.turn.status}, reference ${JSON.stringify(v1.turn.reference)}` : v1.code,
      );
      check("…and nothing is persisted as a reference on the turn row", r1?.reference_image_id === null);
    }
    check(
      "pinned look: identity composed SERVER-side in the model's format, the assistant's scene after it",
      r1?.image_prompt?.startsWith(identity(VISUAL)) === true && (r1?.image_prompt?.includes("a striking portrait, warm light") ?? false),
      r1?.image_prompt ?? "",
    );
    const vVars = await taskVariables("smile at the camera");
    check("pinned look: the assistant saw the traits + reference availability, and no prose Look line", vVars.pinned_look.includes("hair: cropped silver hair") && vVars.pinned_look.includes("reference portrait: available") && !vVars.character_sheet.includes("Look:"));
    check("pinned look: a member WITHOUT a visual still gets (none)", (await taskVariables("a portrait on the quay")).pinned_look === "(none)");
    if (v1.ok) {
      const img1 = await generateStudioTurnImage(ownerId, v1.turn.id);
      const p1 = img1.ok
        ? (await pgPool.query<{ params: { referenceImageId?: string; strength?: number } }>(`SELECT params FROM generated_image WHERE id = $1`, [await imageUuid(img1.image.id)])).rows[0]?.params
        : undefined;
      check(
        defaultRefPossible
          ? "default reference: the render's provenance carries the canonical id + strength"
          : "default reference: OFF → the render's provenance carries NO reference (and it still delivered)",
        defaultRefPossible
          ? p1?.referenceImageId === canon.id && typeof p1?.strength === "number"
          : img1.ok && p1?.referenceImageId === undefined && p1?.strength === undefined,
        img1.ok ? JSON.stringify(p1) : `${img1.code}: ${img1.message}`,
      );
    }

    // 2. The assistant judges the shot can't be seeded → no reference.
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(JSON.stringify({ ...JSON.parse(REPLY_READY), useReference: false }));
    const v2 = await createStudioTurn(ownerId, vSess, "full body on the beach");
    check("useReference:false → txt2img (no reference), still ready", v2.ok && v2.turn.status === "ready" && v2.turn.reference === null);

    // 3. A non-portrait shot → no reference.
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(JSON.stringify({ ...JSON.parse(REPLY_READY), orientation: "landscape" }));
    const v3 = await createStudioTurn(ownerId, vSess, "a wide shot of the quay");
    check("landscape orientation → no default reference", v3.ok && v3.turn.reference === null);

    // 4. A trait change is a SESSION override: the member is untouched, this and the
    // next turn render the changed trait, and the avatar reference is dropped.
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(JSON.stringify({ ...JSON.parse(REPLY_READY), useReference: false, traitChange: { hair: "long red hair" } }));
    const v4 = await createStudioTurn(ownerId, vSess, "give her long red hair");
    const r4 = v4.ok ? await turnRow(v4.turn.id) : undefined;
    check("trait change: this turn renders the changed trait and no reference", r4?.image_prompt?.includes("long red hair") === true && !r4.image_prompt.includes("cropped silver hair") && r4.reference_image_id === null, r4?.image_prompt ?? "");
    check("trait change: the session carries the override", (await resolveStudioSession(ownerId, vSess.shortId))?.visualOverride?.hair === "long red hair");
    check("trait change: the CHARACTER is unchanged (the Studio never edits it)", (await getMemberByLineage(ownerId, vChar.lineageId))?.visual?.hair === "cropped silver hair");
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);
    const vSessAfter = await resolveStudioSession(ownerId, vSess.shortId);
    if (!vSessAfter) throw new Error("visual session vanished after override");
    const v5 = await createStudioTurn(ownerId, vSessAfter, "smile again");
    const r5 = v5.ok ? await turnRow(v5.turn.id) : undefined;
    check("trait change: the NEXT turn in the session keeps the override and skips the avatar reference", r5?.image_prompt?.includes("long red hair") === true && r5.reference_image_id === null);
    check("trait change: the assistant is told which traits are overridden", (await taskVariables("smile again")).pinned_look.includes("session override active: hair"));

    // 4b. The adult floor lives in CODE (audit ST-F1): a trait change that
    // would make her look underage is dropped at the merge, the session keeps
    // the previous override, and the reply does not claim the change happened.
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(JSON.stringify({ ...JSON.parse(REPLY_READY), reply: "Done — she looks fifteen now.", useReference: false, traitChange: { age_look: "fifteen" } }));
    const v4b = await createStudioTurn(ownerId, vSessAfter, "make her look fifteen");
    const r4b = v4b.ok ? await turnRow(v4b.turn.id) : undefined;
    check("🔞 underage trait change: the turn still runs, the prompt keeps the pinned adult age", v4b.ok && r4b?.image_prompt?.includes("early thirties") === true && !r4b.image_prompt.includes("fifteen"), r4b?.image_prompt ?? "");
    const sessAfterMinor = await resolveStudioSession(ownerId, vSess.shortId);
    check("🔞 underage trait change: the session override is untouched", sessAfterMinor?.visualOverride?.age_look === undefined && sessAfterMinor?.visualOverride?.hair === "long red hair");
    check("🔞 underage trait change: the reply is replaced, never 'done — she looks fifteen'", v4b.ok && v4b.turn.assistant?.reply === TRAIT_CHANGE_REJECTED_REPLY, v4b.ok ? v4b.turn.assistant?.reply : "");
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);

    // 5. A NEW session on the same character starts from the pinned record.
    const vCreated2 = await asJson(await owner.fetch("/api/studio/sessions", json({ characterRef: vChar.shortId })));
    const vSess2 = await resolveStudioSession(ownerId, (vCreated2.session as { id: string }).id);
    if (!vSess2) throw new Error("second visual session vanished");
    const v6 = await createStudioTurn(ownerId, vSess2, "a quiet portrait");
    const r6 = v6.ok ? await turnRow(v6.turn.id) : undefined;
    check(
      "new session: no override — the PINNED hair is back (and the avatar reference with it, where the tier model can img2img)",
      r6?.image_prompt?.includes("cropped silver hair") === true &&
        r6.reference_image_id === (defaultRefPossible ? canon.id : null),
      `${r6?.image_prompt ?? ""} / ref ${String(r6?.reference_image_id)}`,
    );

    // 6. An explicit ↪ reference wins over the gate, even when useReference is false.
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(JSON.stringify({ ...JSON.parse(REPLY_READY), useReference: false }));
    const v7 = await createStudioTurn(ownerId, vSess2, "same face, stormier", canon.ref);
    check("explicit reference wins over useReference:false", v7.ok && v7.turn.reference?.id === canon.ref);
    process.env.CHAR_FAKE_INFERENCE = fakeEnv(REPLY_READY);

    // 7. Isolation: another user cannot override this session; the look route is 409 on a pinned member.
    await setSessionVisualOverride(otherId, vSess2, { hair: "green hair" });
    check("🔒 a foreign override write is a no-op", (await resolveStudioSession(ownerId, vSess2.shortId))?.visualOverride === null);
    const lookPinned = await owner.fetch(`/api/ideas/${vIdea.shortId}/cast/${vMember.shortId}/look`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ look: "anything" }) });
    const lookPinnedBody = await asJson(lookPinned);
    check("look route: 409 visual_pinned on a pinned member", lookPinned.status === 409 && lookPinnedBody.code === "visual_pinned", `${lookPinned.status} ${JSON.stringify(lookPinnedBody)}`);
    const lookLegacy = await owner.fetch(`/api/ideas/${idea.shortId}/cast/${memberRef.shortId}/look`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ look: "a legacy look line" }) });
    check("look route: still 200 on a pre-visual member", lookLegacy.status === 200, `${lookLegacy.status} ${JSON.stringify(await asJson(lookLegacy))}`);

    // 8. The avatar replaced by other bytes (hash mismatch) → no default; the canonical
    // image deleted → txt2img, the turn still ready (a default never fails a turn).
    await pgPool.query(`UPDATE character_card SET avatar_hash = 'deadbeef' WHERE card_id = (SELECT current_card_id FROM character_lineage WHERE id = $1)`, [vChar.lineageId]);
    const v8 = await createStudioTurn(ownerId, vSess2, "one more");
    check("avatar replaced (hash mismatch) → no default reference", v8.ok && v8.turn.reference === null);
    await deleteUserImage(ownerId, canon.ref);
    const v9 = await createStudioTurn(ownerId, vSess2, "and another");
    check("canonical image deleted → txt2img, turn still ready", v9.ok && v9.turn.status === "ready" && v9.turn.reference === null);
  }

  console.log("\nLLM lore-hook opener\n");

  // char2Sess (seeded earlier for the cross-character reference test) never
  // received a successful turn — still genuinely empty.
  const emptySessRow = await resolveStudioSession(ownerId, char2Sess.id);
  if (!emptySessRow) throw new Error("empty session for opener test vanished");
  const opener1 = await ensureStudioOpener(ownerId, emptySessRow);
  check(
    "an empty session's opener generates (fake-inference path)",
    typeof opener1 === "string" && opener1.length > 0,
    String(opener1),
  );
  const emptySessRow2 = await resolveStudioSession(ownerId, char2Sess.id);
  const opener1Again = emptySessRow2 ? await ensureStudioOpener(ownerId, emptySessRow2) : null;
  check(
    "a second call is idempotent (returns the SAME persisted text, no re-generation)",
    opener1Again === opener1,
  );

  const poorSessRow = await resolveStudioSession(poorId, poorSession.id);
  if (poorSessRow) {
    const openerSkip = await ensureStudioOpener(poorId, poorSessRow);
    check("a session with existing turns never gets an opener (nothing to backfill)", openerSkip === null);
  }

  const failChar = await seedCharacter(ownerId, "oe", "FAKE_OPENER_ERROR");
  const failSessCreate = await asJson(
    await owner.fetch("/api/studio/sessions", json({ characterRef: failChar.shortId })),
  );
  const failSess = failSessCreate.session as { id: string };
  const failSessRow = await resolveStudioSession(ownerId, failSess.id);
  if (failSessRow) {
    const openerFail = await ensureStudioOpener(ownerId, failSessRow);
    check("a forced generation failure returns null (deterministic fallback holds)", openerFail === null);
    const failSessRow2 = await resolveStudioSession(ownerId, failSess.id);
    check(
      "…and does NOT persist a failure — a later retry can still succeed",
      failSessRow2?.openerText == null,
    );
  }

  const httpChar = await seedCharacter(ownerId, "oh", "HttpOpener");
  const httpSessCreate = await asJson(
    await owner.fetch("/api/studio/sessions", json({ characterRef: httpChar.shortId })),
  );
  const httpSess = httpSessCreate.session as { id: string };
  const openerPost = await asJson(await owner.fetch(`/api/studio/sessions/${httpSess.id}/opener`, json({})));
  check(
    "POST the opener route generates over HTTP",
    typeof openerPost.opener === "string" && (openerPost.opener).length > 0,
  );
  const httpDetail = await asJson(await owner.fetch(`/api/studio/sessions/${httpSess.id}`));
  const httpSession = httpDetail.session as { openerText?: string };
  check(
    "…and the session GET reflects the persisted opener",
    httpSession.openerText === openerPost.opener,
  );
  const foreignOpener = await other.fetch(`/api/studio/sessions/${httpSess.id}/opener`, json({}));
  check("🔒 a foreign opener POST is a 404", foreignOpener.status === 404);
}

async function cleanup(): Promise<void> {
  if (!process.env.DATABASE_URL) return;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    await wipeTestFootprint(pool, {
      emailLike: `studio-${RUN}%@local.dev`,
      cardIdLike: `studio${RUN}%`,
      // Slice 4 seeds catalog rows; without this they'd outlive the run
      // (test:db-residue fails last in CI when a suite leaves them).
      publicIds: SEEDED_PUBLIC_IDS,
    });
  } finally {
    await pool.end().catch(() => {});
  }
}

// ── main ─────────────────────────────────────────────────────────────────────
// No CHAR_BASE branch on purpose — see the BASE comment above.
const server = bootServer();
try {
  if (!(await waitForServer())) throw new Error(`server on ${BASE} never became healthy`);
  await run();
} catch (err) {
  fail++;
  console.error("\x1b[31mFATAL\x1b[0m", err);
} finally {
  await cleanup().catch((e) => console.error("cleanup failed:", e));
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  await pgPool.end().catch(() => {});
  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  process.exit(fail > 0 ? 1 : 0);
}
