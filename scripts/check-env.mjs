// Validate a char env file against what the code actually requires.
// Usage: node scripts/check-env.mjs [path]   (default: .env.production)
//
// Checks presence of required vars, the cross-field rules the app enforces
// (e.g. Discord login needs all three vars; Stripe needs its webhook secret),
// build-time vs runtime mirrors that must match, and leftover CHANGE_ME / dead
// Discord invites. Read-only — never writes. Exit 1 if any ERROR is found.
import { readFileSync } from "node:fs";
import yaml from "js-yaml";

const path = process.argv[2] ?? ".env.production";

// Parse KEY=VALUE (ignore comments/blanks). Last write wins, like dotenv. Throws if the
// file can't be read — callers decide whether that's fatal (the app env) or fine (an
// optional sibling overlay that may live on another host).
function parseEnvFile(p) {
  const out = {};
  for (const line of readFileSync(p, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

let env;
try {
  env = parseEnvFile(path);
} catch {
  console.error(`✗ cannot read ${path}`);
  process.exit(1);
}
const set = (k) => env[k] != null && env[k] !== "";

const errors = [];
const warns = [];
const oks = [];
const E = (m) => errors.push(m);
const W = (m) => warns.push(m);
const OK = (m) => oks.push(m);

// ── Environment marker (CHAR_ENV) — the staging-vs-prod safety assertion ─────
// CHAR_ENV names which environment this file configures, so a paste mistake
// (live Stripe keys in staging) becomes a failed pre-flight, not an incident.
const charEnv = (env.CHAR_ENV ?? "").trim();
if (!charEnv) W(`CHAR_ENV not set — set "staging" or "production" so env-specific guards apply`);
else if (charEnv !== "staging" && charEnv !== "production")
  E(`CHAR_ENV=${charEnv} is invalid — expected "staging" or "production"`);
else OK(`CHAR_ENV=${charEnv}`);
if (charEnv === "staging") {
  if (/^sk_live_/.test(env.STRIPE_SECRET_KEY ?? ""))
    E(`CHAR_ENV=staging but STRIPE_SECRET_KEY is a LIVE key (sk_live_…) — staging must use sk_test_… (a paste mistake here moves real money)`);
  if (set("BETTER_AUTH_URL") && !/staging/i.test(env.BETTER_AUTH_URL))
    W(`CHAR_ENV=staging but BETTER_AUTH_URL (${env.BETTER_AUTH_URL}) doesn't look like a staging domain`);
}

// ── Host port: staging and prod share ONE machine ────────────────────────────
// The two stacks are isolated by compose project + container prefix, but the
// published port is a HOST-WIDE resource: two env files that both leave
// CHAR_HTTP_PORT unset both default to 3000 and the second stack dies on
// "address already in use" — at `up`, i.e. AFTER the pre-deploy backup and the
// image build. So the port is REQUIRED, not defaulted, once CHAR_ENV names a
// real environment. Convention: prod 3000, staging 3001 (both loopback-only;
// host nginx maps each domain to its port).
if (charEnv === "staging" || charEnv === "production") {
  const port = (env.CHAR_HTTP_PORT ?? "").trim();
  const expected = charEnv === "staging" ? "3001" : "3000";
  if (!port)
    E(`CHAR_HTTP_PORT not set — staging and production share the host, so both would default to 3000 and collide at bind time. Set it explicitly (${charEnv} → ${expected}).`);
  else if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    E(`CHAR_HTTP_PORT=${port} is not a valid port number`);
  else if (charEnv === "staging" && port === "3000")
    E(`CHAR_ENV=staging with CHAR_HTTP_PORT=3000 — that is production's port on this host; use 3001`);
  else OK(`CHAR_HTTP_PORT=${port} (${charEnv})`);
}

// ── Required for any working deploy ──────────────────────────────────────────
for (const k of [
  "POSTGRES_PASSWORD",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_TRUSTED_ORIGINS",
]) {
  if (!set(k)) E(`${k} is REQUIRED but blank/missing`);
  else if (/CHANGE_ME/i.test(env[k])) E(`${k} still has a CHANGE_ME placeholder`);
  else OK(`${k} set`);
}

// BETTER_AUTH_URL should be https in prod and have no trailing slash.
if (set("BETTER_AUTH_URL")) {
  if (!/^https:\/\//.test(env.BETTER_AUTH_URL)) W(`BETTER_AUTH_URL is not https:// — prod cookies are Secure and will break`);
  if (/\/$/.test(env.BETTER_AUTH_URL)) W(`BETTER_AUTH_URL has a trailing slash — drop it`);
}
// ── The PUBLIC ORIGIN every outbound absolute URL is built from ──────────────
// `resolveAppUrl()` = APP_URL, else BETTER_AUTH_URL. Since community slice 8 it
// stamps every OG link-preview card (og:image / twitter:image) and every
// /sitemap.xml entry as well as Stripe return URLs and mail links — and a wrong
// value is INVISIBLE from inside the app: the pages render fine, the previews
// and the whole sitemap just point at another host. APP_URL is the dangerous one
// because it silently overrides the BETTER_AUTH_URL everything else checks.
const publicOrigin = (env.APP_URL || env.BETTER_AUTH_URL || "").trim();
if (/localhost|127\.0\.0\.1|\[::1\]/.test(publicOrigin)) {
  // Hard error only once CHAR_ENV says this file configures a REAL environment
  // (same gating as the Stripe live-key check) — an unlabelled local scratch
  // file pointing at localhost is not an incident.
  const msg = `the public origin (${publicOrigin}) is localhost — every OG card and sitemap URL would point at the deploy host's own loopback`;
  if (charEnv === "staging" || charEnv === "production") E(msg);
  else W(msg);
}
if (set("APP_URL")) {
  if (!/^https:\/\//.test(env.APP_URL)) W(`APP_URL is not https:// — shared link previews and sitemap URLs will be http`);
  if (/\/$/.test(env.APP_URL)) W(`APP_URL has a trailing slash — drop it (it is concatenated with paths)`);
  if (set("BETTER_AUTH_URL") && env.APP_URL.replace(/\/$/, "") !== env.BETTER_AUTH_URL.replace(/\/$/, ""))
    W(`APP_URL (${env.APP_URL}) != BETTER_AUTH_URL (${env.BETTER_AUTH_URL}) — APP_URL WINS for OG cards, the sitemap and mail links, so this is only correct if you meant it`);
  else OK(`APP_URL matches BETTER_AUTH_URL`);
} else if (publicOrigin) {
  OK(`public origin = BETTER_AUTH_URL (APP_URL unset)`);
}

// Trusted origins must include the auth URL origin.
if (set("BETTER_AUTH_URL") && set("BETTER_AUTH_TRUSTED_ORIGINS")) {
  const origin = env.BETTER_AUTH_URL.replace(/\/$/, "");
  if (!env.BETTER_AUTH_TRUSTED_ORIGINS.split(",").map((s) => s.trim()).includes(origin))
    W(`BETTER_AUTH_TRUSTED_ORIGINS does not list ${origin} — auth calls from your own origin will be rejected`);
}
// POSTGRES_PASSWORD is spliced into a URL — must be URL-safe.
if (set("POSTGRES_PASSWORD") && /[/+=@:]/.test(env.POSTGRES_PASSWORD))
  E(`POSTGRES_PASSWORD contains URL-unsafe chars (/ + = @ :) — it's spliced into DATABASE_URL. Use: openssl rand -hex 24`);

// ── Email verification mirror (server + NEXT_PUBLIC must match) ──────────────
if ((env.REQUIRE_EMAIL_VERIFICATION ?? "") !== (env.NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION ?? ""))
  E(`REQUIRE_EMAIL_VERIFICATION (${env.REQUIRE_EMAIL_VERIFICATION || "blank"}) != NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION (${env.NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION || "blank"}) — they must match`);
else OK(`email-verification flags match`);
if (env.REQUIRE_EMAIL_VERIFICATION === "1" && !set("RESEND_API_KEY"))
  E(`REQUIRE_EMAIL_VERIFICATION=1 but RESEND_API_KEY is blank — users can never receive the verification mail`);

// ── Email ────────────────────────────────────────────────────────────────────
if (set("RESEND_API_KEY") && !set("EMAIL_FROM")) E(`RESEND_API_KEY set but EMAIL_FROM is blank`);
if (!set("RESEND_API_KEY")) W(`RESEND_API_KEY blank — email (password reset / verification) is disabled`);

// ── Turnstile (both or neither) ──────────────────────────────────────────────
if (set("NEXT_PUBLIC_TURNSTILE_SITE_KEY") !== set("TURNSTILE_SECRET_KEY"))
  E(`Turnstile keys must be set together — only one of NEXT_PUBLIC_TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY is set`);
else if (!set("TURNSTILE_SECRET_KEY")) W(`Turnstile disabled — recommended ON for a public instance`);
else OK(`Turnstile keys both set`);

// ── Discord LOGIN (needs all three) ──────────────────────────────────────────
const dLogin = ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET"].map(set);
const dFlag = env.NEXT_PUBLIC_DISCORD_AUTH_ENABLED === "1";
if (dLogin.some(Boolean) || dFlag) {
  if (!dLogin.every(Boolean)) E(`Discord login: DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET must BOTH be set`);
  if (!dFlag) E(`Discord login: NEXT_PUBLIC_DISCORD_AUTH_ENABLED must be "1" or the button won't render`);
  if (dLogin.every(Boolean) && dFlag) OK(`Discord login fully configured`);
} else W(`Discord login disabled (email/password only)`);

// ── Discord community funnel ─────────────────────────────────────────────────
if (set("NEXT_PUBLIC_DISCORD_INVITE_URL")) {
  if (!/^https:\/\/discord\.gg\/[^/\s]+$/.test(env.NEXT_PUBLIC_DISCORD_INVITE_URL))
    W(`NEXT_PUBLIC_DISCORD_INVITE_URL doesn't look like https://discord.gg/<code> — a channel link won't work for non-members`);
  else OK(`Discord invite URL present (run the live check below to confirm it resolves)`);
} else W(`NEXT_PUBLIC_DISCORD_INVITE_URL blank — all Discord community surfaces self-hide`);
if (set("DISCORD_GUILD_ID") && !/^\d{17,20}$/.test(env.DISCORD_GUILD_ID))
  W(`DISCORD_GUILD_ID doesn't look like a numeric snowflake id`);
// Bot token (membership detection — members are never asked to join). Optional;
// blank = off. FULL-string shape: three base64url segments joined by dots (the
// first is the bot's user id, base64-encoded). Anything else — whitespace, a
// quote, a "Bot " prefix pasted from a curl example, a truncated segment — is a
// paste artifact that would 401 on every read, and the live half
// (scripts/discord-bot-preflight.mjs) would then block the deploy anyway.
const BOT_TOKEN_RE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}$/;
if (set("DISCORD_BOT_TOKEN")) {
  if (!BOT_TOKEN_RE.test(env.DISCORD_BOT_TOKEN))
    E(`DISCORD_BOT_TOKEN is not a Discord bot token (three base64url segments joined by dots, no spaces/quotes, no "Bot " prefix) — every membership read would 401`);
  else if (!set("DISCORD_GUILD_ID"))
    E(`DISCORD_BOT_TOKEN set but DISCORD_GUILD_ID blank — the membership read has no guild to ask (set the guild id or clear the token)`);
  else OK(`Discord bot token set (membership detection on; run check:discord-bot for the live read)`);
} else W(`DISCORD_BOT_TOKEN blank — Discord membership detection OFF (members get the Join ask like everyone else)`);

// ── Payments / billing ───────────────────────────────────────────────────────
if (set("STRIPE_SECRET_KEY")) {
  if (!set("STRIPE_WEBHOOK_SECRET")) E(`STRIPE_SECRET_KEY set but STRIPE_WEBHOOK_SECRET blank — top-ups will never credit`);
  else OK(`Stripe keys set`);
  if (charEnv !== "staging" && /^sk_test_/.test(env.STRIPE_SECRET_KEY)) W(`STRIPE_SECRET_KEY is a TEST key (sk_test_…) — use sk_live_… in production`);
  // FULL-string match, not just the prefix: a paste artifact (trailing '=',
  // whitespace, a quote) passes a prefix check but breaks signature
  // verification on EVERY webhook delivery — that exact bug (one trailing '=')
  // 400'd all staging deliveries on 2026-08-11.
  if (set("STRIPE_WEBHOOK_SECRET") && !/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET))
    E(`STRIPE_WEBHOOK_SECRET is malformed (expected whsec_<alphanumeric>, got a stray character — paste artifact?) — every webhook delivery would fail signature verification`);
  // The publishable key is optional (blank = hosted-Checkout fallback), but a
  // mode mismatch with the secret key breaks every in-sheet payment: the
  // client tokenizes against one account/mode, the server confirms in another.
  if (set("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY")) {
    const pk = env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    if (!/^pk_(live|test)_/.test(pk)) W(`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY doesn't look like a publishable key (pk_live_…/pk_test_…)`);
    const pkLive = /^pk_live_/.test(pk);
    const skLive = /^sk_live_/.test(env.STRIPE_SECRET_KEY);
    if (pkLive !== skLive)
      E(`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY (${pkLive ? "live" : "test"}) and STRIPE_SECRET_KEY (${skLive ? "live" : "test"}) are different modes — in-sheet payments will fail`);
    // Both key kinds embed the same account fingerprint right after the mode
    // prefix — a pk from a DIFFERENT Stripe account passes every format check
    // but tokenizes against an account the server can't confirm against.
    const acct = (k) => (k.match(/^[ps]k_(?:live|test)_(.{16})/) ?? [])[1];
    if (acct(pk) && acct(env.STRIPE_SECRET_KEY) && acct(pk) !== acct(env.STRIPE_SECRET_KEY))
      E(`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY and STRIPE_SECRET_KEY belong to DIFFERENT Stripe accounts — in-sheet payments will fail at confirm`);
  } else {
    W(`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY blank — the studio top-up sheet falls back to hosted Checkout redirects`);
  }
}
// ── Payment rails switch (CHAR_PAYMENT_RAILS) — which rails may START a top-up ─
// Mirrors parsePaymentRails (src/lib/billing/payment-providers.ts); the rail ids
// here are pinned to PAYMENT_PROVIDER_IDS by payment-rails-env.test.ts. Keys are
// necessary but no longer sufficient: a rail takes NEW top-ups only when listed.
// Mandatory in every env file — "whichever rails happen to have keys" is a
// payments posture nobody typed. Unlisted-but-keyed rails still settle
// in-flight payments (webhooks, reconcile), so leaving keys in place is safe.
const RAIL_KEYS = {
  stripe: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
  nowpayments: ["NOWPAYMENTS_API_KEY", "NOWPAYMENTS_IPN_SECRET"],
};
const activeRails = [];
const railsRaw = (env.CHAR_PAYMENT_RAILS ?? "").trim().toLowerCase();
const railTokens = railsRaw.split(",").map((t) => t.trim()).filter(Boolean);
if (railTokens.length === 0) {
  E(`CHAR_PAYMENT_RAILS is REQUIRED but blank/missing — list the rails that may take top-ups (e.g. "stripe,nowpayments"), or "none"`);
} else if (railsRaw === "none") {
  W(`CHAR_PAYMENT_RAILS=none — no top-up can start on this instance (in-flight payments still settle)`);
} else {
  for (const rail of railTokens) {
    const keys = RAIL_KEYS[rail];
    if (!keys) {
      E(`CHAR_PAYMENT_RAILS has an unknown rail "${rail}" — expected a comma list of ${Object.keys(RAIL_KEYS).join(", ")}, or "none" on its own`);
      continue;
    }
    const blank = keys.filter((k) => !set(k));
    if (blank.length) E(`CHAR_PAYMENT_RAILS lists ${rail} but ${blank.join(" + ")} blank — the rail would be silently off`);
    else activeRails.push(rail);
  }
  if (activeRails.length) OK(`payment rails active: ${activeRails.join(", ")}`);
}
for (const [rail, keys] of Object.entries(RAIL_KEYS)) {
  if (keys.every(set) && !activeRails.includes(rail) && railTokens.length)
    W(`${rail} keys set but ${rail} is not in CHAR_PAYMENT_RAILS — switched off for new top-ups (in-flight payments still settle)`);
}
if (set("OPENROUTER_MANAGED_KEY") && activeRails.length === 0)
  W(`OPENROUTER_MANAGED_KEY set with no active payment rail — metered turns debit wallets that can't be topped up`);
// NOWPayments (crypto rail): BOTH halves are needed before any credit can land —
// without the IPN secret no event verifies; without the API key no credit passes
// the mandatory GET /v1/payment cross-check. One without the other = a rail that
// takes invoices it can never settle (or verifies events it can never prove).
if (set("NOWPAYMENTS_API_KEY") !== set("NOWPAYMENTS_IPN_SECRET"))
  E(`NOWPAYMENTS_API_KEY and NOWPAYMENTS_IPN_SECRET must be set together — with only one, crypto top-ups can never credit`);
else if (set("NOWPAYMENTS_API_KEY")) OK(`NOWPayments keys set`);
// The billing Discord channel is the only PUSH path a money alert takes to a
// human — the container log and GlitchTip are both pull. Absent used to be
// silent while a typo only warned, which is the inversion: the dangerous state
// passed quietly. In production BOTH are errors. Staging/dev stay optional
// (staging is deliberately unset or pointed at a muted channel).
// Full-string shape, not a prefix: a truncated paste or a trailing comment is
// exactly the kind of "configured but dead" this is here to catch.
const BILLING_HOOK_RE = /^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{50,}$/;
const hookFatal = charEnv === "production" ? E : W;
if (!set("DISCORD_BILLING_WEBHOOK_URL")) {
  hookFatal(
    `DISCORD_BILLING_WEBHOOK_URL blank — every payment anomaly (margin risk, clawback, wallet drift) would reach NOBODY: log + GlitchTip are pull-only. Create a channel webhook and set it (npm run env:edit).`
  );
} else if (!BILLING_HOOK_RE.test(env.DISCORD_BILLING_WEBHOOK_URL)) {
  hookFatal(
    `DISCORD_BILLING_WEBHOOK_URL is not a full Discord webhook URL (https://discord.com/api/webhooks/<id>/<token>) — payment-anomaly alerts would silently no-op`
  );
} else OK(`Discord billing-alerts channel set`);

// ── Per-user inference rate limit (optional; defaults 30/min, 2000/day) ───────
// The creator's dealing bucket rides along: a non-integer there falls back to the
// default (numEnv), so a typo would silently keep the shipped budget rather than
// the one the operator meant to set.
for (const k of [
  "CHAT_RATE_PER_MIN",
  "CHAT_RATE_PER_DAY",
  "CHAR_CREATOR_DEAL_RATE_PER_MIN",
  "CHAR_CREATOR_DEAL_RATE_PER_DAY",
  "CHAR_CREATOR_BUILD_RATE_PER_MIN",
  "CHAR_CREATOR_BUILD_RATE_PER_DAY",
  "CHAR_IMAGE_UPLOAD_RATE_PER_MIN",
  "CHAR_IMAGE_UPLOAD_RATE_PER_DAY",
]) {
  if (set(k) && !/^-?\d+$/.test(env[k]))
    E(`${k}=${env[k]} is not an integer (turns per window; <= 0 disables that window)`);
}
// The build-concurrency cap is NOT a rate window: 0 (or a negative) means NO
// build can ever lease — every paid build queues forever, silently. A typo'd
// non-integer falls back to the default 8 via numEnv, but an explicit 0 is
// obeyed, so it must be caught before boot.
if (set("CHAR_CREATOR_BUILD_MAX_CONCURRENT")) {
  const v = env.CHAR_CREATOR_BUILD_MAX_CONCURRENT;
  if (!/^\d+$/.test(v) || Number(v) < 1)
    E(`CHAR_CREATOR_BUILD_MAX_CONCURRENT=${v} must be an integer >= 1 — 0 would stall EVERY creator build (nothing can lease)`);
}
// The portrait burst brake: 0 disables (legitimate), a non-integer is a paste
// artifact numEnv would silently turn into the default.
if (set("CHAR_CREATOR_PORTRAIT_MAX_CONCURRENT")) {
  const v = env.CHAR_CREATOR_PORTRAIT_MAX_CONCURRENT;
  if (!/^\d+$/.test(v))
    E(`CHAR_CREATOR_PORTRAIT_MAX_CONCURRENT=${v} must be an integer >= 0 (0 = uncapped)`);
}

// ── Inference seed defaults (optional; blank = code default) ─────────────────
// CHAR_DEFAULT_MAX_TOKENS seeds NEW users' reply length in VISIBLE tokens. 0 is a
// real value ("model max", bounded by the platform ceiling); anything above the
// ceiling would be clamped silently per user, so refuse it here instead. The
// ceiling literal MUST equal REPLY_TOKENS_CEILING (src/lib/prompts/context-budget.ts)
// — test:context-budget pins the two together.
const REPLY_TOKENS_CEILING = 16384;
if (set("CHAR_DEFAULT_MAX_TOKENS")) {
  const v = env.CHAR_DEFAULT_MAX_TOKENS;
  if (!/^\d+$/.test(v) || Number(v) > REPLY_TOKENS_CEILING)
    E(`CHAR_DEFAULT_MAX_TOKENS=${v} must be an integer 0..${REPLY_TOKENS_CEILING} (0 = model max; blank = code default)`);
}
if (set("CHAR_MAX_CONTEXT_TOKENS")) {
  const v = env.CHAR_MAX_CONTEXT_TOKENS;
  if (!/^\d+$/.test(v) || Number(v) < 1024)
    E(`CHAR_MAX_CONTEXT_TOKENS=${v} must be an integer >= 1024 (the settings clamp floors it there anyway)`);
}

// ── PostHog analytics (optional) ─────────────────────────────────────────────
// A project key is `phc_` + base64ish chars — full-string check so a paste
// artifact (trailing space, wrapped quote, doubled prefix) fails the deploy
// instead of shipping an analytics-blind build. The same key drives the server
// side (posthog-node reads it at runtime), so one bad value kills both halves.
if (set("NEXT_PUBLIC_POSTHOG_KEY") && !/^phc_[A-Za-z0-9]+$/.test(env.NEXT_PUBLIC_POSTHOG_KEY))
  E(`NEXT_PUBLIC_POSTHOG_KEY doesn't look like a PostHog project key (phc_<alphanumeric>) — paste artifact?`);
if (set("NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE")) {
  const sample = Number(env.NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE);
  if (!Number.isFinite(sample) || sample < 0 || sample > 1)
    E(`NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE (${env.NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE}) must be a number in 0..1 (fraction of sessions recorded; 0 = replay off)`);
}
if (
  !set("NEXT_PUBLIC_POSTHOG_KEY") &&
  (set("NEXT_PUBLIC_POSTHOG_AUTOCAPTURE") || set("NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE"))
)
  W(`PostHog tuning vars are set but NEXT_PUBLIC_POSTHOG_KEY is blank — analytics is off entirely`);

// ── Error monitoring (GlitchTip / Sentry; REQUIRED) ──────────────────────────
// SENTRY_DSN is boot-REQUIRED in every environment (owner call 2026-08-22 —
// src/lib/observability-gate.ts refuses to start without a live, valid DSN), so
// a blank or malformed value here is a deploy that cannot boot: fail the
// preflight, not the container. Keep these rules in agreement with the gate and
// scripts/glitchtip-preflight.mjs.
// A Sentry DSN looks like  <scheme>://<key>@<host>/<project-id>.
const DSN_RE = /^https?:\/\/[^@/\s]+@[^/\s]+\/\d+$/;
if (!set("SENTRY_DSN"))
  E(`SENTRY_DSN is REQUIRED but blank/missing — the app refuses to boot without a live error backend (observability-gate)`);
else if (!DSN_RE.test(env.SENTRY_DSN))
  E(`SENTRY_DSN doesn't look like a DSN (<scheme>://<key>@<host>/<id>) — the boot gate will refuse to start`);
if (set("NEXT_PUBLIC_SENTRY_DSN") && !DSN_RE.test(env.NEXT_PUBLIC_SENTRY_DSN))
  E(`NEXT_PUBLIC_SENTRY_DSN doesn't look like a DSN (<scheme>://<key>@<host>/<id>) — a malformed value never works`);
// The Sentry SDK's DSN parser only accepts a \w+ public key (alphanumeric/_). A
// GlitchTip project key is a UUID; if you leave the DASHES in the DSN the SDK
// throws "Invalid Sentry Dsn" at init and reporting SILENTLY no-ops (flush() still
// returns true). This is a hard ERROR — a dashed key NEVER works, so fail the
// deploy now rather than ship blind. Fix: strip the dashes (keep the 32 hex chars).
const dsnKey = (dsn) => dsn.match(/^https?:\/\/([^@/\s]+)@/)?.[1] ?? "";
for (const k of ["SENTRY_DSN", "NEXT_PUBLIC_SENTRY_DSN"]) {
  if (set(k) && DSN_RE.test(env[k]) && !/^\w+$/.test(dsnKey(env[k])))
    E(`${k} key contains non-alphanumeric chars (e.g. dashes) — the Sentry SDK rejects it ("Invalid Sentry Dsn") and reporting SILENTLY no-ops. GlitchTip keys are UUIDs: strip the dashes (4116db96-2386-…-607c → 4116db96238…607c).`);
}
if (set("SENTRY_DSN")) OK(`server error reporting on (SENTRY_DSN set)`);

// GLITCHTIP_API_TOKEN powers the deploy preflight's DEEP verification (canary
// event actually STORED — ingestion is async — and ≥1 alert rule exists, so
// notifications really fire). REQUIRED for a deploy target: an unverifiable
// error backend is the blind spot this whole block exists to close.
if (charEnv === "staging" || charEnv === "production") {
  if (!set("GLITCHTIP_API_TOKEN"))
    E(`GLITCHTIP_API_TOKEN is REQUIRED (CHAR_ENV=${charEnv}) — the GlitchTip preflight cannot deep-verify ingestion/alert rules without it (mint: GlitchTip → Profile → Auth Tokens)`);
  else if (/CHANGE_ME/i.test(env.GLITCHTIP_API_TOKEN))
    E(`GLITCHTIP_API_TOKEN still has a CHANGE_ME placeholder`);
  else if (env.GLITCHTIP_API_TOKEN.length < 20)
    W(`GLITCHTIP_API_TOKEN looks too short (${env.GLITCHTIP_API_TOKEN.length} chars) — GlitchTip tokens are long hex strings; a truncated paste fails the preflight`);
  else OK(`GLITCHTIP_API_TOKEN set (deep verification enabled)`);
}

// GlitchTip overlay vars (only used when running docker-compose.glitchtip.yml).
// Trigger on the SECRETS only — GLITCHTIP_DOMAIN ships with a harmless default.
const gtVars = ["GLITCHTIP_POSTGRES_PASSWORD", "GLITCHTIP_SECRET_KEY"].map(set);
if (gtVars.some(Boolean)) {
  for (const k of ["GLITCHTIP_POSTGRES_PASSWORD", "GLITCHTIP_SECRET_KEY"])
    if (!set(k)) E(`${k} is REQUIRED to run the GlitchTip overlay but is blank`);
  // Spliced into DATABASE_URL like POSTGRES_PASSWORD — must be URL-safe.
  if (set("GLITCHTIP_POSTGRES_PASSWORD") && /[/+=@:]/.test(env.GLITCHTIP_POSTGRES_PASSWORD))
    E(`GLITCHTIP_POSTGRES_PASSWORD contains URL-unsafe chars (/ + = @ :) — it's spliced into a URL. Use: openssl rand -hex 24`);
  if ((env.GLITCHTIP_OPEN_REGISTRATION ?? "").toLowerCase() === "true")
    W(`GLITCHTIP_OPEN_REGISTRATION=true — open signup to your error dashboard. Set "false" once the admin account exists`);
  if (set("GLITCHTIP_POSTGRES_PASSWORD") && set("GLITCHTIP_SECRET_KEY")) OK(`GlitchTip overlay configured`);
}

// ── Derived trace platform (Langfuse, self-hosted; optional) ─────────────────
// CHAR_PROMPT_PLATFORM selects the prompt-management trace sink: blank/'fake' = OFF
// (the app makes ZERO Langfuse calls), 'langfuse' = mirror traces to a SELF-HOSTED
// Langfuse. This is an 18+ platform and trace bodies are intimate user content, so the
// one gate that matters most: the host must be OUR instance, NEVER Langfuse cloud.
{
  const platform = (env.CHAR_PROMPT_PLATFORM ?? "").trim().toLowerCase();
  if (platform && platform !== "fake" && platform !== "langfuse")
    E(`CHAR_PROMPT_PLATFORM=${env.CHAR_PROMPT_PLATFORM} is invalid — expected blank, 'fake', or 'langfuse' (the app throws on boot otherwise)`);
  const langfuseOn = platform === "langfuse";

  // Is this host a Langfuse CLOUD host (*.langfuse.com)? Parse the hostname so a
  // path/port/scheme can't sneak one past a substring check; tolerate a scheme-less host.
  const isCloudLangfuse = (host) => {
    if (!host) return false;
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`;
    let h;
    try {
      h = new URL(withScheme).hostname.toLowerCase();
    } catch {
      return false;
    }
    return h === "langfuse.com" || h.endsWith(".langfuse.com");
  };

  // THE NO-EGRESS HARD GUARD — the single most important line in the iteration. A
  // *.langfuse.com host would exfiltrate intimate content to a third party. Fire
  // whenever the host is cloud Langfuse, REGARDLESS of the flag, so a later
  // fake→langfuse flip can never be the moment this first bites.
  if (isCloudLangfuse(env.LANGFUSE_HOST))
    E(`LANGFUSE_HOST=${env.LANGFUSE_HOST} points at Langfuse CLOUD (*.langfuse.com) — this is an 18+ platform; trace bodies are intimate content and must NEVER egress. Point it at your OWN self-hosted instance.`);

  // Server-only keys — a NEXT_PUBLIC_ mirror would bake a write-scoped secret into the
  // client bundle. There is no legitimate NEXT_PUBLIC_LANGFUSE_* var.
  for (const k of Object.keys(env))
    if (/^NEXT_PUBLIC_LANGFUSE/i.test(k))
      E(`${k} is set — LANGFUSE_* keys are SERVER-ONLY; a NEXT_PUBLIC_ prefix bakes the secret into the browser bundle. Remove the prefix.`);

  if (langfuseOn) {
    for (const k of ["LANGFUSE_HOST", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"])
      if (!set(k))
        E(`CHAR_PROMPT_PLATFORM=langfuse but ${k} is blank — the adapter silently no-ops, so traces are never written AND per-user erasure of the derived copy can't run`);
    if (set("LANGFUSE_HOST") && !isCloudLangfuse(env.LANGFUSE_HOST) && !/^https?:\/\//i.test(env.LANGFUSE_HOST))
      W(`LANGFUSE_HOST=${env.LANGFUSE_HOST} has no http(s):// scheme — the adapter calls it verbatim, so a relative host will fail`);
    if (set("LANGFUSE_HOST") && set("LANGFUSE_PUBLIC_KEY") && set("LANGFUSE_SECRET_KEY") && !isCloudLangfuse(env.LANGFUSE_HOST))
      OK(`Langfuse trace platform configured (self-hosted)`);

    // Overlay-secret guard: the self-hosted stack is a SEPARATE compose project whose
    // secrets come from `.env.langfuse.production` (sibling of this file). Every
    // `${VAR:-default}` in docker-compose.langfuse.yml is a DEV default — shipping the
    // stack with any of them means a public, known secret (e.g. an all-zeros
    // ENCRYPTION_KEY encrypting Langfuse's own API keys at rest). If the overlay file is
    // here, hard-fail on a dev default; if it's absent, this host can't validate it
    // (the stack may run elsewhere) → warn.
    const overlayPath = `${path.includes("/") ? path.replace(/\/[^/]*$/, "/") : ""}.env.langfuse.production`;
    let overlay = null;
    try {
      overlay = parseEnvFile(overlayPath);
    } catch {
      /* absent — handled below */
    }
    if (!overlay) {
      W(`CHAR_PROMPT_PLATFORM=langfuse but ${overlayPath} is not here — the Langfuse stack's overlay secrets can't be validated on this host; ensure they're real wherever the stack runs (deployment.md §8)`);
    } else {
      // The exact dev fallbacks baked into docker-compose.langfuse.yml / its example.
      const DEV_DEFAULTS = {
        NEXTAUTH_SECRET: "mysecret",
        SALT: "mysalt",
        ENCRYPTION_KEY: "0000000000000000000000000000000000000000000000000000000000000000",
        POSTGRES_PASSWORD: "postgres",
        CLICKHOUSE_PASSWORD: "clickhouse",
        REDIS_AUTH: "myredissecret",
        MINIO_ROOT_PASSWORD: "miniosecret",
        LANGFUSE_INIT_USER_PASSWORD: "change-me-locally",
      };
      let overlayBad = false;
      for (const [k, dev] of Object.entries(DEV_DEFAULTS)) {
        const v = (overlay[k] ?? "").trim();
        if (!v) W(`${overlayPath}: ${k} unset — the compose falls back to its DEV default; set a real value for prod`);
        else if (v === dev) {
          E(`${overlayPath}: ${k} is still the DEV default ("${dev}") — a public, known secret; regenerate it for prod`);
          overlayBad = true;
        }
      }
      // ENCRYPTION_KEY must be 64 hex regardless of whether it equals the zeros default.
      if (overlay.ENCRYPTION_KEY && !/^[0-9a-fA-F]{64}$/.test(overlay.ENCRYPTION_KEY.trim())) {
        E(`${overlayPath}: ENCRYPTION_KEY must be 64 hex chars (openssl rand -hex 32)`);
        overlayBad = true;
      }
      // The DATABASE_URL footgun: the compose default hardcodes postgres:postgres, so a
      // changed POSTGRES_PASSWORD without a matching DATABASE_URL leaves langfuse-web
      // unable to connect (silent boot failure).
      const pgpw = (overlay.POSTGRES_PASSWORD ?? "").trim();
      const dbUrl = (overlay.DATABASE_URL ?? "").trim();
      if (!dbUrl)
        W(`${overlayPath}: DATABASE_URL unset — the compose default connects as postgres:postgres, which WON'T match a changed POSTGRES_PASSWORD; set it explicitly`);
      else if (pgpw && pgpw !== "postgres" && /:postgres@/.test(dbUrl)) {
        E(`${overlayPath}: DATABASE_URL still uses the default ":postgres@" password but POSTGRES_PASSWORD was changed — langfuse-web can't connect. Splice the real password into DATABASE_URL.`);
        overlayBad = true;
      }
      if (!overlayBad) OK(`Langfuse overlay secrets look real (${overlayPath})`);
    }
  } else OK(`CHAR_PROMPT_PLATFORM off (blank/fake) — no external trace calls`);
}

// ── Generated-image storage (Cloudflare R2) ──────────────────────────────────
// The four vars are all-or-nothing: the app only talks to R2 when the SET is
// complete, and the on-disk fallback it would otherwise use throws under
// NODE_ENV=production. So a partial set is the dangerous state — it looks
// configured and stores nothing.
{
  const R2 = ["CHAR_R2_ENDPOINT", "CHAR_R2_BUCKET", "CHAR_R2_ACCESS_KEY_ID", "CHAR_R2_SECRET_ACCESS_KEY"];
  const present = R2.filter(set);
  if (present.length === 0) {
    // Fatal in a prod env file (audit S6): with no store, every render burns
    // provider COGS and then fails at `store` — the screen flag has the same split.
    (charEnv === "production" ? E : W)(
      `R2 image storage not configured (CHAR_R2_* blank) — image generation has NO usable store in production (every read/write throws); required before the image generator ships`,
    );
  } else if (present.length < R2.length) {
    E(`R2 image storage is PARTIALLY configured — set ALL of ${R2.join(", ")} (missing: ${R2.filter((k) => !set(k)).join(", ")}); a partial set stores nothing`);
  } else {
    if (!/^https:\/\//.test(env.CHAR_R2_ENDPOINT))
      W(`CHAR_R2_ENDPOINT is not https:// — expected https://<accountid>.r2.cloudflarestorage.com`);
    // The bucket must be PRIVATE: /img/[hash] is the authorization choke point,
    // and a public r2.dev/custom-domain endpoint would serve bytes around it.
    if (/\br2\.dev\b/.test(env.CHAR_R2_ENDPOINT))
      E(`CHAR_R2_ENDPOINT points at a PUBLIC r2.dev URL — the bucket must be private and reached over the S3 API endpoint; a public bucket bypasses /img/[hash] authorization entirely`);
    else OK(`R2 image storage configured`);
  }
  // Server-only credentials — a NEXT_PUBLIC_ mirror would bake bucket write
  // access into the client bundle. There is no legitimate one.
  for (const k of Object.keys(env))
    if (/^NEXT_PUBLIC_(CHAR_R2|CLOUDFLARE)/i.test(k))
      E(`${k} is set — R2/Cloudflare credentials are SERVER-ONLY; a NEXT_PUBLIC_ prefix bakes them into the browser bundle. Remove the prefix.`);
  // Edge cache purge (optional, but both halves or neither).
  const cf = ["CLOUDFLARE_ZONE_ID", "CLOUDFLARE_PURGE_TOKEN"].map(set);
  if (cf.some(Boolean) && !cf.every(Boolean))
    E(`Cloudflare cache purge needs BOTH CLOUDFLARE_ZONE_ID and CLOUDFLARE_PURGE_TOKEN — with one blank no purge is ever sent`);
  else if (!cf.some(Boolean))
    W(`Cloudflare cache purge not configured — a removed/moderated image can stay served from the edge until the route's 24h TTL expires`);
  else OK(`Cloudflare cache purge configured`);
}

// ── Ops: off-host backups + failure notifications (host-side cron vars) ──────
// Neither is read by the app; they feed scripts/offsite-backup.sh,
// scripts/disk-alarm.sh, and scripts/notify-discord.sh via `sops exec-env`.
if (!set("RESTIC_REPOSITORY")) {
  W(`RESTIC_REPOSITORY blank — OFF-HOST backups are disabled: backups die with the host disk (deployment.md §0b)`);
} else {
  if (!set("RESTIC_PASSWORD"))
    E(`RESTIC_REPOSITORY set but RESTIC_PASSWORD blank — restic cannot open the repo (and put the passphrase in the password manager: losing it loses every offsite snapshot)`);
  if (/^b2:/.test(env.RESTIC_REPOSITORY) && (!set("B2_ACCOUNT_ID") || !set("B2_ACCOUNT_KEY")))
    E(`RESTIC_REPOSITORY targets Backblaze (b2:…) but B2_ACCOUNT_ID/B2_ACCOUNT_KEY are not both set`);
  if (set("RESTIC_PASSWORD")) OK(`off-host backups configured (${env.RESTIC_REPOSITORY.split(":")[0]} target)`);
}
if (!set("DISCORD_OPS_WEBHOOK_URL"))
  W(`DISCORD_OPS_WEBHOOK_URL blank — ops failure notifications (deploy/nightly/offsite-backup/disk-alarm) are OFF`);
else if (!/^https:\/\/discord\.com\/api\/webhooks\//.test(env.DISCORD_OPS_WEBHOOK_URL))
  W(`DISCORD_OPS_WEBHOOK_URL doesn't look like https://discord.com/api/webhooks/… — notifies will silently fail`);
else OK(`ops failure notifications on (Discord webhook set)`);

// ── Dev/test-only flags that must NEVER ship to production ────────────────────
// Each weakens a safety property in prod, so fail the deploy outright (the
// runtime also self-disables CHAR_FAKE_INFERENCE under NODE_ENV=production).
//   CHAR_FAKE_INFERENCE      — fakes the provider response, debits the wallet from
//                              synthetic usage (test seam).
//   CHAR_PROMPT_INSPECTOR    — lets a caller dump the fully-composed prompt
//                              (system/jailbreak/persona/memories) via dryRun.
//   CHAR_CARD_SCREEN         — disables the imported-card content-safety classifier
//                              when set to any off-token (off/0/false/no).
if (set("CHAR_FAKE_INFERENCE"))
  E(`CHAR_FAKE_INFERENCE is set — dev/test-only billing seam, must NEVER be set in production`);
else OK(`CHAR_FAKE_INFERENCE not set (correct for prod)`);
// Same seam, image provider (community slice 2b): fakes only the Novita HTTP
// calls; metering/screen/storage still run real. Self-disabled under
// NODE_ENV=production, denied here so it can never ship through the pipeline.
if (set("CHAR_FAKE_IMAGE"))
  E(`CHAR_FAKE_IMAGE is set — dev/test-only image-provider seam, must NEVER be set in production`);
else OK(`CHAR_FAKE_IMAGE not set (correct for prod)`);
// Same seam, crypto rail (billing/nowpayments.ts): fakes only the NOWPayments
// invoice/payment HTTP; IPN verification, crediting, idempotency and the ledger
// still run real. Self-disabled under NODE_ENV=production, denied here too.
if (set("CHAR_FAKE_NOWPAYMENTS"))
  E(`CHAR_FAKE_NOWPAYMENTS is set — dev/test-only payment-provider seam, must NEVER be set in production`);
else OK(`CHAR_FAKE_NOWPAYMENTS not set (correct for prod)`);
// Diverts ALL outbound mail to a local JSON-lines file (recipient + subject
// only). In prod that would silently swallow password resets, 2FA codes and the
// §10.4 priority-report alert — deny it here as well as at runtime.
if (set("CHAR_FAKE_EMAIL_LOG"))
  E(`CHAR_FAKE_EMAIL_LOG is set — dev/test-only email sink, must NEVER be set in production (it would swallow every outbound email)`);
else OK(`CHAR_FAKE_EMAIL_LOG not set (correct for prod)`);
// Visual-regression test seams (scripts/lib/visual-server.ts): the dev-indicator
// gate and the re-rooted local blob dir. Neither belongs anywhere near prod.
if (set("CHAR_VISUAL_SERVER"))
  E(`CHAR_VISUAL_SERVER is set — dev/test-only visual-regression seam, must NEVER be set in production`);
else OK(`CHAR_VISUAL_SERVER not set (correct for prod)`);
if (set("CHAR_FAKE_NOW"))
  E(`CHAR_FAKE_NOW is set — dev/test-only display-clock seam, must NEVER be set in production (it would pin every "3d ago", window and chart to a fixed instant)`);
else OK(`CHAR_FAKE_NOW not set (correct for prod)`);
if (set("CHAR_BLOB_DIR"))
  E(`CHAR_BLOB_DIR is set — dev/test-only local image-store seam, must NEVER be set in production (prod stores images in R2)`);
else OK(`CHAR_BLOB_DIR not set (correct for prod)`);
if (set("CHAR_FAKE_EXTRACTION"))
  E(`CHAR_FAKE_EXTRACTION is set — dev/test-only memory-extraction seam, must NEVER be set in production`);
else OK(`CHAR_FAKE_EXTRACTION not set (correct for prod)`);
// Companion to CHAR_FAKE_EXTRACTION (fakes the provider stop reason so a test can
// drive each Concern-1b failure mode); inert without it, but denied for consistency.
if (set("CHAR_FAKE_EXTRACTION_FINISH"))
  E(`CHAR_FAKE_EXTRACTION_FINISH is set — dev/test-only memory-extraction seam, must NEVER be set in production`);
else OK(`CHAR_FAKE_EXTRACTION_FINISH not set (correct for prod)`);
// Companion to CHAR_FAKE_EXTRACTION (throws a fake hard error so a test can drive
// the consecutive-hard-error circuit-breaker); inert without it, but denied for
// consistency — self-disabled under NODE_ENV=production regardless.
if (set("CHAR_FAKE_EXTRACTION_THROW"))
  E(`CHAR_FAKE_EXTRACTION_THROW is set — dev/test-only memory-extraction seam, must NEVER be set in production`);
else OK(`CHAR_FAKE_EXTRACTION_THROW not set (correct for prod)`);
// Newer siblings of CHAR_FAKE_EXTRACTION (escalation + structured-throw seams).
// All are read ONLY inside its NODE_ENV!=production guard (entity-extraction/
// index.ts isFakeExtractionEnabled), so they're inert without it — denied here
// for the same consistency as _FINISH/_THROW above.
for (const k of [
  "CHAR_FAKE_EXTRACTION_ESCALATED",
  "CHAR_FAKE_EXTRACTION_ESCALATED_FINISH",
  "CHAR_FAKE_STRUCTURED_THROW",
]) {
  if (set(k)) E(`${k} is set — dev/test-only memory-extraction seam, must NEVER be set in production`);
}
// Emergency-only escape hatches — each disarms a safety gate, so a prod env file
// must never carry one (a live incident sets it by hand, consciously, and removes it).
if (set("AUTH_DISABLE_RATELIMIT"))
  E(`AUTH_DISABLE_RATELIMIT is set — turns OFF auth rate limiting (the password-guessing/signup brake); local stress-testing only, must NEVER be set in production`);
if (set("CHAR_MIGRATE_NONFATAL"))
  E(`CHAR_MIGRATE_NONFATAL is set — makes boot MIGRATION FAILURES non-fatal (the app would serve traffic on a half-migrated schema); emergency-only, must not persist in production config`);
if (set("CHAR_ALLOW_UNRESERVED_REASONING"))
  E(`CHAR_ALLOW_UNRESERVED_REASONING is set — boots past the reasoning-cost billing-safety gate; emergency-only, must not persist in production config`);
if (set("CHAR_ALLOW_PRIVATE_BYOK") && !/^(0|false|off|no)$/i.test(env.CHAR_ALLOW_PRIVATE_BYOK))
  E(`CHAR_ALLOW_PRIVATE_BYOK is on — lets ANY user point a BYOK base URL at localhost/private ranges (SSRF into Postgres, GlitchTip, cloud metadata); dev-laptop only, never in staging/production`);
if (set("CHAR_PROMPT_INSPECTOR"))
  E(`CHAR_PROMPT_INSPECTOR is set — exposes composed prompts; dev-only, remove for production`);
// Mirror disabledEnv()'s off-token set in src/lib/env-flags.ts — any of these
// disables the safety classifier, so all must be flagged for production.
const OFF_TOKENS = new Set(["off", "0", "false", "no"]);
const ON_TOKENS = new Set(["on", "1", "true", "yes"]);
// ── Moderation config: MANDATORY everywhere (src/lib/moderation-config.ts) ───
// The app's boot gate refuses to start on any of these being unset, blank or
// unrecognised, and compose's `:?` aborts before that. Catching it HERE is the
// earliest of the three — deploy.sh runs check:env at step 2/8, before the
// backup and the build — so the failure costs seconds, not a rollback.
// Keep the token sets and the var list in agreement with moderation-config.ts.
{
  const bools = ["CHAR_PUBLISH_SCREEN", "CHAR_IMAGE_SCREEN", "CHAR_CARD_SCREEN", "CHAR_CSAM_SCREEN"];
  for (const k of bools) {
    const v = (env[k] ?? "").trim().toLowerCase();
    if (v === "") E(`${k} is REQUIRED but blank/missing — moderation config has no defaults (the app refuses to boot)`);
    else if (!ON_TOKENS.has(v) && !OFF_TOKENS.has(v))
      E(`${k}="${v}" is not a recognised value — expected on/1/true/yes or off/0/false/no`);
  }
  // Renamed 2026-09-19. A stale key would look like a setting while being read
  // by nothing, which is exactly the implied-posture failure this rule exists
  // to kill — the app's boot gate refuses it too.
  if ((env.CHAR_IMPORT_MODERATION ?? "").trim() !== "")
    E(`CHAR_IMPORT_MODERATION was renamed to CHAR_CARD_SCREEN — remove the old key (the app refuses to boot while it is present)`);
  const policy = (env.CHAR_MODERATION_POLICY ?? "").trim();
  if (policy === "")
    E(`CHAR_MODERATION_POLICY is REQUIRED but blank/missing — set it to config/moderation-policy.yaml (the image-bundled list) or a path on the data volume`);
  else OK(`CHAR_MODERATION_POLICY set (${policy})`);
  const chunks = (env.CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS ?? "").trim();
  if (chunks === "")
    E(`CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS is REQUIRED but blank/missing — moderation config has no defaults`);
  else if (!/^\d+$/.test(chunks) || Number(chunks) < 1)
    E(`CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS="${chunks}" is invalid — expected a whole number >= 1`);
}
// A screen that is explicitly OFF is a legitimate value everywhere except
// production, where it means shipping unmoderated.
if (OFF_TOKENS.has((env.CHAR_CARD_SCREEN ?? "").trim().toLowerCase()))
  E(`CHAR_CARD_SCREEN is disabled (off/0/false/no) — import content moderation must not be off in production`);
// The publish screen (community §10.1) — the gate on everything logged-out-
// reachable, so the same posture as the import screen: legitimate switch, fatal
// in a prod env file. Off means personas/characters/chats go public unscreened
// AND nothing reaches the moderation queue.
if (OFF_TOKENS.has((env.CHAR_PUBLISH_SCREEN ?? "").trim().toLowerCase()))
  E(`CHAR_PUBLISH_SCREEN is disabled (off/0/false/no) — the publish screen must not be off in production: every persona/character/chat would go public unscreened and unflagged`);
else if (ON_TOKENS.has((env.CHAR_PUBLISH_SCREEN ?? "").trim().toLowerCase()))
  OK(`CHAR_PUBLISH_SCREEN is on — public text is screened before it goes live`);
// Legitimate prod kill switch (unlike the flags above) — but flag it so a
// forgotten "off" doesn't silently keep the wand features dark forever.
if (OFF_TOKENS.has((env.CHAR_LLM_TASKS ?? "").trim().toLowerCase()))
  W(`CHAR_LLM_TASKS is disabled (off/0/false/no) — the whole LLM-tasks feature family (magic wands) is OFF`);
// Same posture for the image-generation kill switch (community slice 2b).
if (OFF_TOKENS.has((env.CHAR_IMAGE_GENERATION ?? "").trim().toLowerCase()))
  W(`CHAR_IMAGE_GENERATION is disabled (off/0/false/no) — image generation is OFF`);
// The generation-time screen. Unset is no longer a state at all (the mandatory
// block above already errored on it) — what remains is an explicit OFF, which
// disarms the apparent-minor block, the one verdict that blocks anything and
// the single category with personal criminal exposure
// (legal-risk-and-content-compliance.md §0.3). Advisory outside production,
// FATAL in a production env file.
{
  const screen = (env.CHAR_IMAGE_SCREEN ?? "").trim().toLowerCase();
  const screenSeverity = charEnv === "production" ? E : W;
  if (OFF_TOKENS.has(screen))
    screenSeverity(
      `CHAR_IMAGE_SCREEN is off — the generation-time screen is NOT running: the apparent-minor block is disarmed, and every generated image is delivered stamped explicit=true (so public gallery/OG art blurs by default). Set "on" to arm it.`,
    );
  else if (ON_TOKENS.has(screen))
    OK(`CHAR_IMAGE_SCREEN is on — apparent-minor block armed on every generation`);
}
// The upload-time CSAM hash screen (L19, src/lib/images/csam-screen.ts). Off is
// a legitimate dev value and FATAL in a production env file: an unchecked
// upload is the one exposure every legal doc calls the launch blocker. On
// requires a provider, and the provider's credential ships WITH its format
// check (CLAUDE.md DoD §6) — the live half is scripts/photodna-preflight.mjs.
{
  const screen = (env.CHAR_CSAM_SCREEN ?? "").trim().toLowerCase();
  const provider = (env.CHAR_CSAM_PROVIDER ?? "").trim().toLowerCase();
  const prodLike = charEnv === "production" || charEnv === "staging";
  if (OFF_TOKENS.has(screen)) {
    (charEnv === "production" ? E : W)(
      `CHAR_CSAM_SCREEN is off — uploaded images are NOT checked against the CSAM hash database (18 U.S.C. § 2258A exposure begins at upload). Set "on" to arm it.`,
    );
  } else if (ON_TOKENS.has(screen)) {
    if (provider === "")
      E(`CHAR_CSAM_SCREEN=on but CHAR_CSAM_PROVIDER is blank — set photodna (the app refuses to boot without a provider)`);
    else if (provider === "fake") {
      if (prodLike)
        E(`CHAR_CSAM_PROVIDER=fake under CHAR_ENV=${charEnv} — the magic-marker fake matches nothing real; dev-laptop only (the app also refuses it under NODE_ENV=production)`);
      else W(`CHAR_CSAM_PROVIDER=fake — the upload screen matches only the test fixture, never real material`);
    } else if (provider === "photodna") {
      const key = env.PHOTODNA_SUBSCRIPTION_KEY ?? "";
      if (!set("PHOTODNA_SUBSCRIPTION_KEY"))
        E(`CHAR_CSAM_PROVIDER=photodna but PHOTODNA_SUBSCRIPTION_KEY is blank — every upload would be refused (fail-closed); apply at https://www.microsoft.com/en-us/photodna/cloudservice`);
      // FULL-string match: an APIM subscription key is one run of
      // alphanumerics. A quote, a space, a trailing '=' passes a prefix check
      // and 401s on EVERY upload — the paste-artifact class stripe caught.
      else if (!/^[A-Za-z0-9]+$/.test(key))
        E(`PHOTODNA_SUBSCRIPTION_KEY is malformed (expected one run of letters/digits, got a stray character — paste artifact?) — PhotoDNA would reject every call and every upload would be refused`);
      else if (key.length !== 32)
        W(`PHOTODNA_SUBSCRIPTION_KEY is ${key.length} chars — APIM subscription keys are 32; verify against the portal`);
      else OK(`PHOTODNA_SUBSCRIPTION_KEY set`);
      const url = (env.PHOTODNA_MATCH_URL ?? "").trim();
      if (url === "") OK(`PHOTODNA_MATCH_URL blank — the documented default Match endpoint is used`);
      else if (!/^https:\/\/[A-Za-z0-9.-]+\/\S*$/.test(url))
        E(`PHOTODNA_MATCH_URL="${url}" is not an https URL — the adapter refuses it at boot`);
      else if (!/\.microsoftmoderator\.com\//.test(url))
        W(`PHOTODNA_MATCH_URL (${url}) is not on microsoftmoderator.com — PhotoDNA's documented host; double-check`);
      else OK(`PHOTODNA_MATCH_URL set (${url})`);
    } else E(`CHAR_CSAM_PROVIDER="${provider}" is not a provider — expected photodna (or fake on a dev laptop)`);
    // The evidence key that seals a match (lib/crypto/evidence-box.ts). Same
    // full-string rule as the app: exactly 32 bytes of canonical base64 — a
    // quote, space or truncated paste would make every match unsealable, which
    // the screen turns into a refused upload AND lost evidence.
    const qk = (env.CHAR_QUARANTINE_KEY ?? "").trim();
    const qkBytes = Buffer.from(qk, "base64");
    if (qk === "")
      E(`CHAR_CSAM_SCREEN=on but CHAR_QUARANTINE_KEY is blank — a match could not be sealed (the app refuses to boot); generate with: openssl rand -base64 32`);
    else if (qkBytes.length !== 32 || qkBytes.toString("base64") !== qk)
      E(`CHAR_QUARANTINE_KEY is malformed (expected exactly 32 bytes of base64 — paste artifact?); generate with: openssl rand -base64 32`);
    else if (qk === "Y2hhci1jaS1xdWFyYW50aW5lLWtleS1ub3QtcmVhbCE=" && prodLike)
      E(`CHAR_QUARANTINE_KEY is the PUBLIC CI test key under CHAR_ENV=${charEnv} — anyone with the repo could decrypt quarantined evidence; generate a real one`);
    else OK(`CHAR_QUARANTINE_KEY set (evidence sealing armed)`);
  }
  if (!ON_TOKENS.has(screen) && set("PHOTODNA_SUBSCRIPTION_KEY"))
    W(`PHOTODNA_SUBSCRIPTION_KEY is set but CHAR_CSAM_SCREEN is not on — the key is unused`);
}
// The admin prompt playground's DEDICATED test credential. Playground runs
// refuse to touch the catalog production key by design — unset means admins
// cannot test prompt edits, and activating a NEW prompt version requires a
// passing playground test, so an unset key effectively freezes prompt edits.
// Advisory (the app runs fine without it); a placeholder is fatal like any key.
{
  const testKey = (env.CHAR_PROMPT_TEST_API_KEY ?? "").trim();
  if (!testKey)
    W(
      `CHAR_PROMPT_TEST_API_KEY is unset — the /admin/prompts playground is disabled, and NEW prompt versions cannot pass the activation gate (rollbacks and already-live versions still work)`,
    );
  else if (/CHANGE_ME|REPLACE/i.test(testKey) || /\s/.test(testKey))
    E(`CHAR_PROMPT_TEST_API_KEY looks like a placeholder or contains whitespace — paste the real test credential`);
  else if (testKey === (env.OPENROUTER_MANAGED_KEY ?? "").trim())
    E(`CHAR_PROMPT_TEST_API_KEY is the SAME key as OPENROUTER_MANAGED_KEY — test spend must be isolated on the provider side; create a dedicated key`);
  else OK(`CHAR_PROMPT_TEST_API_KEY set — prompt playground armed on a dedicated test credential`);
}
// The slice-6c LAUNCH gate, and the mirror image of the two above: `/i`
// ships OFF, so its notable state is being ON. Informational either way — it is
// a product decision, not a safety one — but a deploy log that never mentions
// it is how a surface stays dark for a month after launch day.
{
  const gallery = (env.CHAR_GALLERY ?? "").trim().toLowerCase();
  if (gallery === "" || OFF_TOKENS.has(gallery))
    W(`CHAR_GALLERY is off/unset — the /i browse surface is OFF (its launch default; set "on" to open it)`);
}
// Private (zero-access) chats ship OFF like the gallery: informational, so a
// deploy log always says which state the launch gate is in.
{
  const priv = (env.CHAR_PRIVATE_CHATS ?? "").trim().toLowerCase();
  if (priv === "" || OFF_TOKENS.has(priv))
    W(`CHAR_PRIVATE_CHATS is off/unset — private chats and the Privacy pass are OFF (the launch default; set "on" to open them)`);
  else {
    OK(`CHAR_PRIVATE_CHATS on — private chats can be created`);
    // Blank/unset = compose default (1h). An explicit 0 stops every renewal and
    // reminder — but pass state is derived from the clock, so passes still
    // enter grace and then lapse, silently and without a renewal attempt.
    const raw = (env.CHAR_PRIVACY_PASS_INTERVAL_MS ?? "").trim();
    if (raw !== "" && Number(raw) === 0)
      W(`CHAR_PRIVACY_PASS_INTERVAL_MS=0 while CHAR_PRIVATE_CHATS is on — the Privacy pass sweep is OFF: no pass renews and no reminder is sent, yet passes still go to grace and lapse on the clock`);
    else OK(`CHAR_PRIVACY_PASS_INTERVAL_MS ${raw === "" ? "unset (1h default)" : raw} — pass renewal sweep on`);
  }
}
// `file` skips the Postgres catalog, so admin "Char models" edits go invisible —
// and so do the host-health sweep's quarantines (they are merged at load from
// the DB), i.e. the routing automation is silently OFF.
if ((env.CHAR_CATALOG_SOURCE ?? "").trim() === "file")
  W(`CHAR_CATALOG_SOURCE=file forces the YAML-only catalog (skips Postgres) — admin catalog edits and host quarantines won't apply; leave unset in prod`);
// The card-import safety policy is file-backed config that FAILS CLOSED (blocks
// imports) on a missing/malformed/empty file (src/lib/prompts/moderation-policy.ts).
// Fail-fast at deploy time: verify the resolved policy loads with ≥1 category. An
// explicit override path may live on the runtime data volume (absent on the build
// host) → warn, not error; the bundled default MUST be present → error if broken.
{
  const overridden = set("CHAR_MODERATION_POLICY");
  const polPath = overridden ? env.CHAR_MODERATION_POLICY : "config/moderation-policy.yaml";
  let text = null;
  try {
    text = readFileSync(polPath, "utf8");
  } catch {
    if (overridden)
      W(`CHAR_MODERATION_POLICY=${polPath} not readable here — expected on the runtime data volume; verify it exists in prod`);
    else
      E(`bundled moderation policy ${polPath} is missing — card-import moderation will FAIL CLOSED (block all imports)`);
  }
  if (text != null) {
    try {
      const doc = yaml.load(text);
      const cats = doc && typeof doc === "object" && !Array.isArray(doc) ? doc.categories : undefined;
      if (!Array.isArray(cats) || cats.length === 0 || !cats.every((c) => typeof c === "string" && c.trim()))
        E(`moderation policy ${polPath} is malformed/empty — must be a non-empty \`categories\` list of strings (fails closed otherwise)`);
      else OK(`moderation policy ${polPath} loads (${cats.length} categories)`);
    } catch {
      E(`moderation policy ${polPath} is not valid YAML`);
    }
  }
}

// ── Report ───────────────────────────────────────────────────────────────────
console.log(`\nChecked ${path}\n`);
for (const m of oks) console.log(`  ✓ ${m}`);
for (const m of warns) console.log(`  ⚠ ${m}`);
for (const m of errors) console.log(`  ✗ ${m}`);
console.log(`\n${oks.length} ok · ${warns.length} warnings · ${errors.length} errors`);
if (set("NEXT_PUBLIC_DISCORD_INVITE_URL")) {
  const code = env.NEXT_PUBLIC_DISCORD_INVITE_URL.split("/").pop();
  console.log(`\nLive-check the invite:  curl -s https://discord.com/api/v10/invites/${code}  (should NOT say "Unknown Invite")`);
}
process.exit(errors.length ? 1 : 0);
