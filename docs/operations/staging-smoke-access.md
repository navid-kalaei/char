# Staging smoke access — agents/scripts driving staging E2E

How automated tooling (Claude agents, smoke scripts, browse passes) gets
through the TWO walls in front of `staging.char.chat` — Cloudflare Zero Trust,
then the app's own signup gates (Turnstile captcha + required email
verification) — without weakening either for humans.

## Wall 1: Cloudflare Access → service token

A Zero Trust **service token** (`agent-staging`, authorized by the
`agent-service-auth` policy — action **Service Auth** — on the STAGING
application only, never prod) passes Access via two request headers:

```
CF-Access-Client-Id: <id>.access
CF-Access-Client-Secret: <secret>
```

The values live in the gitignored `.env.local` as `CF_ACCESS_CLIENT_ID` /
`CF_ACCESS_CLIENT_SECRET` (documented in `.env.local.example`). Rotate/revoke:
Zero Trust → Access → Service Auth → Service Tokens. The token only opens the
door — the app's own session auth still applies behind it.

Quick check: `curl -H "CF-Access-Client-Id: …" -H "CF-Access-Client-Secret: …"
https://staging.char.chat/api/health` → 200 JSON (302 without headers).

## Wall 2: app auth → the seeded smoke user

Staging requires email verification (Resend only delivers to the owner) and
real Turnstile, so fresh signups are impossible for headless tooling. Instead
a well-known smoke user is SEEDED in the staging DB and sessions are minted
directly:

```
npm run staging:smoke-user     # scripts/staging-smoke-user.mjs
```

- **User**: `smoke-agent@char.local` (id `smoke-agent-usr-000000000001`,
  handle `smokeagent`) — verified, onboarded, **never** admin. Wallet is left
  alone; usually ~$0 so the zero-balance studio queue is testable.
- **Character**: `Smoke Subject`, short id `smkagentchar` → the studio works
  at `https://staging.char.chat/studio/smkagentchar`.
- **Session**: the script inserts a fresh 12h `session` row over SSH
  (`$CHAR_STAGING_SSH`, e.g. `root@<prod-host>`, → `char-staging-postgres`;
  the host is not committed, so set the var first) and prints the signed
  cookie. Cookie mechanics (all verified against better-auth source): name
  `__Secure-char.session_token` (the app sets `advanced.cookiePrefix: "char"`),
  value `encodeURIComponent(token + "." + base64(HMAC-SHA256(BETTER_AUTH_SECRET,
  token)))` — the secret comes from `.env.staging.enc` via sops.
- Requires: sops age key, host SSH (`ssh-add --apple-load-keychain` after a
  reboot), `CF_ACCESS_*` in `.env.local`. Expired smoke sessions are pruned on
  each run.

Browse recipe (headers must be set BEFORE the first goto; the `__Secure-`
cookie is set via JS on a served page because the cookie helper can't set
prefixed cookies):

```
$B header "CF-Access-Client-Id:<id>"
$B header "CF-Access-Client-Secret:<secret>"
$B goto https://staging.char.chat/login
$B js 'document.cookie = "__Secure-char.session_token=<value>; path=/; secure; samesite=lax"; "set"'
$B goto https://staging.char.chat/studio/smkagentchar
```

(The per-visit 18+ consent modal appears first — click "I'm 18+ — Enter".)

## Safety posture

- The service token and the smoke user are STAGING-only by construction: the
  Access policy is scoped to the staging application, and the seed script
  targets `char-staging-postgres`. Never point either at prod.
- The smoke user has no admin role and starts broke; payments made as it use
  the staging **test-mode** Stripe key.
- The DB rows are permanent on purpose (`test:db-residue` sees a live user);
  the Stripe side accumulates test-mode PIs/cards under its own customer.

First proven use (2026-08-11): the slice-2 staging smoke — in-sheet Payment
Element payment `4242…` → real webhook credit → queued studio turn fired.
