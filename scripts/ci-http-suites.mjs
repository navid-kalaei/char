// The single-source list of HTTP SECURITY-GATE suites — the ones that run
// against a live server (CHAR_BASE) rather than the DB directly (fragility
// rule 3: nightly.yml must not hand-maintain a second copy of this list).
//
//   CHAR_BASE=http://localhost:3199 npm run test:ci:http
//
// This file exists because the YAML copy had ALREADY drifted: `test:profile`,
// `test:2fa`, `test:onboarding` and `test:images` were listed, but
// `test:persona-publish` and `test:community-social` — the suites covering the
// newest public surfaces and every community auth gate — were never added, so
// they ran only when a human remembered to run them locally. A list nobody owns
// silently stops covering the thing it was written for.
//
// These suites all accept CHAR_BASE and skip their own server boot; the CALLER
// is responsible for the server having the right env (see the required-env
// column below, mirrored in nightly.yml's "Start server" step).
//
// EVERY server also needs the mandatory moderation config (CHAR_PUBLISH_SCREEN,
// CHAR_IMAGE_SCREEN, CHAR_CARD_SCREEN, CHAR_CSAM_SCREEN + CHAR_CSAM_PROVIDER=fake + CHAR_QUARANTINE_KEY,
// CHAR_MODERATION_POLICY, CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS — src/lib/moderation-config.ts): without
// them it refuses to boot, so `waitForServer` times out and EVERY suite here
// fails at once. It is not in the per-suite column because it is not per-suite;
// it lives in nightly.yml's job-level env.
import { spawnSync } from "node:child_process";

// [npm script, why it is a security gate, server env it needs]
const SUITES = [
  [
    "test:onboarding",
    "the 18+/onboarding gate across routes × user states (the route-group trap)",
    [],
  ],
  [
    "test:2fa",
    "the whole 2FA surface incl. admin-elevation-requires-2FA",
    [],
  ],
  [
    "test:profile",
    "/u/[handle]: zero private data, the 404 family, the 7-state gate matrix",
    [],
  ],
  [
    "test:images",
    "/img/[hash] owner-only + the cookie-less request REACHING the route (proves PUBLIC_PATHS)",
    ["CHAR_FAKE_IMAGE"],
  ],
  [
    // EXCEPTION to the shared-server pattern: this suite IGNORES CHAR_BASE and
    // always boots its own server (see the BASE comment in studio-tests.ts) —
    // its turns need a studio-shaped canned CHAR_FAKE_INFERENCE reply, its
    // per-phase reply swaps are in-process, and it hand-drives the queue
    // runner, none of which a shared server can provide. It needs NOTHING
    // from the caller's server env; it only needs DATABASE_URL. The
    // "self-boot" marker keeps it OUT of the numeric chunks: two concurrent
    // next-dev processes starve the hosted runner (run 32009906068 killed the
    // runner agent at 59m53), so nightly runs it in its own step BEFORE the
    // shared server boots (SUITE_CHUNK=self-boot).
    "test:studio",
    "studio session/turn isolation, the prompt-never-serialized seam, and the zero-balance queue → webhook-credit → runner money path",
    [],
    "self-boot",
  ],
  [
    // Self-boot, same reason as test:studio: it needs CHAR_PROMPT_INSPECTOR=1 for
    // the dry-run door (a prod-forbidden flag the shared server must not carry).
    // FREE by default — dry-run only, no model is called; `--real` is the paid
    // calibration benchmark and is never what CI runs.
    "test:reply-length",
    "the reply-length setting reaching the PROMPT: each step's ceiling clause in the composed system message, and Default following the account setting (the knob was inert for months — only max_tokens moved)",
    [],
    "self-boot",
  ],
  [
    // Self-boot (:3186): Make private / Copy to normal / Publish a copy (slice 4);
    // no sinks (CHAR_ALLOW_NO_OBSERVABILITY=1); needs only DATABASE_URL.
    "test:make-private",
    "Make private copies, verifies, then hard-deletes the readable original (zero rows in every chat table, dump free of its canaries), keeps it on every failure incl. a legal hold, tombstones a publication, handles images, and Copy / Publish-a-copy / lapsed-pass / isolation rules",
    [],
    "self-boot",
  ],
  [
    // Self-boot like test:studio: it spawns its own server (:3187) because it
    // must point SENTRY_DSN and LANGFUSE_HOST at in-process sinks it captures,
    // and capture the server's stdout/stderr. Needs only DATABASE_URL.
    "test:private-chat-leak",
    "a private chat's text is absent from every derived sink (DB sweep of every text column, traces, Sentry, logs incl. an injected failing write, admin viewer/export, search, export, publish, memory, Discover) and routes through ZDR — with a normal-chat control that proves each check could have seen it",
    [],
    "self-boot",
  ],
  [
    // Self-boot (:3188): CHAR_PRIVACY_PASS_INTERVAL_MS=0 so no background sweep
    // races the in-process clock; needs only DATABASE_URL.
    "test:privacy-pass",
    "the Privacy Pass: 2FA/consent/paid-only purchase, renewal + grace + lapse (incl. a two-process race), clawback, and the lapse gate over HTTP (private turn/edit/append/new chat refused with private_pass_lapsed, reading/delete still allowed), out-of-credit != expired, 2FA durability, isolation, emails",
    [],
    "self-boot",
  ],
  [
    // Self-boot (:3187); needs only DATABASE_URL.
    "test:character-unlock",
    "paid characters: who may price, the ladder, a born price + audit, free→paid refused once held, the 30-day sale rule; a non-buyer/guest gets the preview with no definition in the HTML (free-character control), /start redirects to the unlock dialog, clone/remix 402; purchase is paid-money-only, consent-gated, price-checked and idempotent (one debit, one unlock, receipt); copies are stamped and unpublishable; isolation; admin refund & revoke; overdraft reversal",
    [],
    "self-boot",
  ],
  [
    "test:route-contract",
    "the ideas tree + admin catalog/prompt doors over HTTP: the admin gate matrix on all five doors, §10 A10 no-oracle on ideaRef, and the route-file/method/param probes a store test cannot make",
    [],
  ],
  [
    "test:canonical-parent",
    "the wrong-parent 308 on /chats + /studio, §10 A10 no-oracle on both leaves, and the loading.tsx Suspense trap that turns a 404 into a 200 (auth.md §13)",
    [],
  ],
  [
    "test:persona-publish",
    "the publish gates, the §10.2 avatar gate, tombstones, and /p/[id]'s 7-state matrix",
    ["CHAR_PERSONA_PUBLISH_RATE_PER_MIN", "CHAR_PERSONA_PUBLISH_RATE_PER_DAY"],
  ],
  [
    "test:community-social",
    "react/report/copy auth gates, the priority-report email, isolation on the social tables",
    ["CHAR_FAKE_EMAIL_LOG", "CHAR_REPORT_RATE_PER_MIN", "CHAR_REACT_RATE_PER_MIN"],
  ],
  [
    "test:chat-publish",
    "the B1 publish gates, transcript freeze/no-leak, anonymity, and /s/[id]'s 7-state matrix",
    ["CHAR_CHAT_PUBLISH_RATE_PER_MIN", "CHAR_CHAT_PUBLISH_RATE_PER_DAY"],
  ],
  [
    "test:chat-fork",
    "fork version pinning + branch points, Continuations, and the comment one-level rule",
    ["CHAR_FORK_RATE_PER_MIN", "CHAR_COMMENT_RATE_PER_MIN", "CHAR_CHAT_PUBLISH_RATE_PER_MIN"],
  ],
  [
    "test:character-publish",
    "the §10.2 avatar-provenance gate, version chattability, the widened B1 gate, and /c/[id]'s 7-state matrix",
    [
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_DAY",
      "CHAR_CHAT_PUBLISH_RATE_PER_MIN",
      "CHAR_PERSONA_PUBLISH_RATE_PER_MIN",
    ],
  ],
  [
    "test:character-remix",
    "the remix auth gates, the H2 distinctness gate, §10.2 avatar inheritance, and provenance isolation",
    ["CHAR_REMIX_RATE_PER_MIN", "CHAR_REMIX_RATE_PER_DAY", "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN"],
  ],
  [
    "test:community-images",
    "the image-publish gates, /img's published branch, creator hide, tombstone + byte purge, and the §10.4 offer-never-push invariant",
    [
      "CHAR_IMAGE_PUBLISH_RATE_PER_MIN",
      "CHAR_IMAGE_PUBLISH_RATE_PER_DAY",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_REACT_RATE_PER_MIN",
      "CHAR_COMMENT_RATE_PER_MIN",
    ],
  ],
  [
    "test:community-favorites",
    "favorite privacy (no count on any surface or API shape), the §9 emailVerified EXEMPTION, isolation, /favorites' session gate, and the §4 view definition (24 h dedupe, self-views excluded, salted-IP logged-out path)",
    [
      "CHAR_FAVORITE_RATE_PER_MIN",
      "CHAR_FAVORITE_RATE_PER_DAY",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_IMAGE_PUBLISH_RATE_PER_MIN",
      "CHAR_TRUST_PROXY_HOPS",
    ],
  ],
  [
    "test:community-browse",
    "the /i + /t/[tag] gate matrices (the first public routes since 5c), the CHAR_GALLERY launch flag's OFF side, and that a creator HIDE does not leak into a removal",
    [
      "CHAR_GALLERY",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_IMAGE_PUBLISH_RATE_PER_MIN",
      "CHAR_REACT_RATE_PER_MIN",
    ],
  ],
  [
    "test:community-notifications",
    "the inbox: cross-user isolation on `notification`, /inbox's session gate, the anonymity rule on `fork_published`, and that favorites/self-actions notify nobody",
    [
      "CHAR_REACT_RATE_PER_MIN",
      "CHAR_COMMENT_RATE_PER_MIN",
      "CHAR_FORK_RATE_PER_MIN",
      "CHAR_CHAT_PUBLISH_RATE_PER_MIN",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_CHARACTER_REMIX_RATE_PER_MIN",
      "CHAR_IMAGE_PUBLISH_RATE_PER_MIN",
    ],
  ],
  [
    "test:moderation-queue",
    "/admin/moderation's admin-only + 2FA gates (page AND API) and that the queue only RENDERS resolution state the 7a engine writes",
    ["CHAR_PERSONA_PUBLISH_RATE_PER_MIN", "CHAR_REPORT_RATE_PER_MIN", "CHAR_FAKE_EMAIL_LOG"],
  ],
  [
    "test:community-share",
    "the OG card route's PUBLIC reachability (a cookie-less scraper) and its decision-16 blur, plus that removed subjects have NO card and the sitemap lists only live public pages",
    [
      "CHAR_GALLERY",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_CHAT_PUBLISH_RATE_PER_MIN",
      "CHAR_PERSONA_PUBLISH_RATE_PER_MIN",
      "CHAR_IMAGE_PUBLISH_RATE_PER_MIN",
    ],
  ],
  [
    "test:community-removal",
    "the §5 cascade matrix (one test per row), tombstones unreachable-not-deleted, the ban lock, audit completeness, and that account deletion sweeps transitively",
    [
      "CHAR_GALLERY",
      "CHAR_CHARACTER_PUBLISH_RATE_PER_MIN",
      "CHAR_CHAT_PUBLISH_RATE_PER_MIN",
      "CHAR_PERSONA_PUBLISH_RATE_PER_MIN",
      "CHAR_IMAGE_PUBLISH_RATE_PER_MIN",
      "CHAR_FORK_RATE_PER_MIN",
      "CHAR_REMIX_RATE_PER_MIN",
      "CHAR_REACT_RATE_PER_MIN",
      "CHAR_COMMENT_RATE_PER_MIN",
    ],
  ],
];

// The self-boot chunk needs NO caller server — those suites spawn their own
// (that's the whole point of the chunk); everything else runs against CHAR_BASE.
if (!process.env.CHAR_BASE && process.env.SUITE_CHUNK !== "self-boot") {
  console.error("CHAR_BASE is required — these suites run against a live server.");
  process.exit(2);
}

// Optional SUITE_CHUNK="k/n": run only the k-th of n equal slices of the
// SHARED-server suites. nightly.yml reboots the server between chunks
// (scripts/ci-boot-server.sh) because one next-dev process's compile cache
// outgrows the hosted runner's RAM when it serves the whole list — the ONE
// list still lives here, chunking is display math over it, so adding a suite
// never touches the YAML.
//
// SUITE_CHUNK="self-boot": run only the suites MARKED "self-boot" (they spawn
// their own next dev and must never overlap the shared server — two dev
// processes starve the runner). Numeric chunks EXCLUDE them for the same
// reason. Unchunked (local `npm run test:ci:http`) still runs everything, in
// list order.
const SELF_BOOT = SUITES.filter((s) => s[3] === "self-boot");
const SHARED = SUITES.filter((s) => s[3] !== "self-boot");
let suites = SUITES;
const chunk = process.env.SUITE_CHUNK;
if (chunk === "self-boot") {
  suites = SELF_BOOT;
  console.log(`SUITE_CHUNK self-boot: ${suites.length} self-booting suite(s) of ${SUITES.length}`);
} else if (chunk) {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(chunk);
  const k = m ? Number(m[1]) : 0;
  const n = m ? Number(m[2]) : 0;
  if (!m || k > n) {
    console.error(`bad SUITE_CHUNK "${chunk}" — want "k/n" with k <= n (e.g. "1/2"), or "self-boot"`);
    process.exit(2);
  }
  const per = Math.ceil(SHARED.length / n);
  suites = SHARED.slice((k - 1) * per, k * per);
  console.log(`SUITE_CHUNK ${k}/${n}: shared suites ${(k - 1) * per + 1}–${(k - 1) * per + suites.length} of ${SHARED.length} (self-boot suites run in their own step)`);
}

for (const [name, why, needs] of suites) {
  const t0 = Date.now();
  console.log(`\n══ ${name} — ${why} ══`);
  if (needs.length) console.log(`   (server must set: ${needs.join(", ")})`);
  const r = spawnSync("npm", ["run", name], { stdio: "inherit", env: process.env });
  if (r.status !== 0) {
    console.error(`✗ ${name} failed`);
    process.exit(r.status ?? 1);
  }
  console.log(`✓ ${name} (${Math.round((Date.now() - t0) / 1000)}s)`);
}
// Residue guard, after every suite in this chunk has cleaned up: no rows may
// reference a user that is neither alive nor product-tombstoned. Skips itself
// when DATABASE_URL is unset (docs/operations/test-db-hygiene.md).
{
  console.log(`\n══ test:db-residue — no suite above left rows behind ══`);
  const r = spawnSync("npm", ["run", "test:db-residue"], { stdio: "inherit", env: process.env });
  if (r.status !== 0) {
    console.error("✗ test:db-residue failed — a suite's cleanup missed a table");
    process.exit(r.status ?? 1);
  }
}

console.log(`\n✓ all ${suites.length}${chunk ? ` (chunk ${chunk})` : ""} HTTP security suites passed`);
