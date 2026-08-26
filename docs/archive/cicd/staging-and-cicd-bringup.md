# Staging + CI/CD bring-up — the complete runbook

**Status:** nothing on the server is set up yet. Production is running but far
behind `main`. This document takes you from that state to: a working
`staging.char.chat`, an automatic deploy pipeline, monitoring that actually
pages you, and a safe path to finally catching production up.

**This document is self-contained.** Every command you need is here. Where a
sibling doc owns deeper detail it is linked, but you should not need to open one
to finish a step.

**How to use it:** work top to bottom. The phases are ordered by dependency, not
by importance — Cloudflare before the env file because the env file needs keys
Cloudflare hands you; the env file before the first build because a dozen
`NEXT_PUBLIC_*` values are **baked into the image at build time** and getting one
wrong costs a full rebuild. Tick the boxes as you go.

**Time:** roughly a full day, most of it waiting on DNS and dashboards.

---

## Table of contents

| Phase | What | Blocking? |
|-------|------|-----------|
| [§0](#0-decisions-already-settled) | Decisions already settled | — |
| [§1](#1-clear-the-blockers-first) | Clear the blockers | **yes — nothing builds until done** |
| [§2](#2-phase-1--secrets--key-custody) | Secrets & key custody | yes |
| [§3](#3-phase-2--cloudflare) | Cloudflare | yes |
| [§4](#4-phase-3--github) | GitHub | yes |
| [§5](#5-phase-4--the-server) | The server | yes |
| [§6](#6-phase-5--nginx--tls) | nginx + TLS | yes |
| [§7](#7-phase-6--the-staging-env-file) | The staging env file | yes |
| [§8](#8-phase-7--first-deploy) | First deploy | yes |
| [§9](#9-phase-8--verification--smoke-tests) | Verification & smoke tests | yes |
| [§10](#10-phase-9--monitoring-cron-and-alerting) | Monitoring, cron, alerting | no, but do it |
| [§11](#11-phase-10--catching-production-up) | Catching production up | — |
| [§12](#12-ongoing-operations) | Ongoing operations | — |
| [§13](#13-rollback) | Rollback | — |
| [§14](#14-the-trap-index) | The trap index | — |
| [§15](#15-appendix) | Appendix: commands, ports, env vars | — |

---

## 0. Decisions already settled

Recorded here so no step re-litigates them.

| Decision | Value | Why |
|---|---|---|
| Staging domain | `staging.char.chat` | subdomain of the existing zone |
| Host | `5.78.204.241` — **same box as production** | one host, two isolated compose projects |
| Staging access | **Cloudflare Access** (zero-trust) | a public staging serving adult content is real exposure, not untidiness |
| Service coverage | **full parity with prod** | staging exists so a prod deploy is boring; one that stubs half the integrations cannot tell you that |
| TLS on staging | **Cloudflare Origin CA**, not certbot | Access breaks the ACME HTTP-01 challenge — see [§6](#6-phase-5--nginx--tls) |
| Prod deploys | manual only (`workflow_dispatch`) | a commit landing on `main` must never auto-ship |

**Isolation between the two stacks on one host** is entirely three variables in
`.env.staging.enc`, and nothing else:

```
COMPOSE_PROJECT_NAME=char-staging     # separate volume + network namespace
CHAR_CONTAINER_PREFIX=char-staging    # container names are host-wide unique
CHAR_HTTP_PORT=3001                   # separate published loopback port
```

Image tags are additionally scoped by environment (`char-app:<env>-<sha>`)
because both stacks share one docker daemon — see [§14](#14-the-trap-index).

---

## 0.1 Progress log — where to pick up

Updated as steps complete and verified. **If you are resuming cold, start at the
first ⬜ row.**

> ### 🔄 Cold resume, 2026-08-07 (evening) — read this first
>
> **Steps 1–7 and 9–13 are DONE and verified: STAGING IS LIVE** (origin
> `/api/health` 200 at `695d727a3b98`, edge closed by Access, runner
> auto-deploy proven green on the `staging` branch). Step 8 (geo-block/CSAM/
> categorization) is parked — it gates the first public **prod** deploy. **You
> are at [§9 verification](#9-phase-8--verification--smoke-tests): first
> user/admin (§9.5), then the §9.6 functional parity pass, then §10
> monitoring.** Things a cold reader would otherwise get wrong:
>
> 1. **`staging.char.chat` no longer serves production.** The scary warning below
>    is now historical. Staging returns **502** until step 13 — that is correct.
> 2. **The §1 blockers LANDED and CI on `main` is green** (run 31130213429: all
>    four jobs ✅ — which also settled §1.4, the only unproven fix, and proved
>    `docker-build`). The old "uncommitted, main is red" notes below are history.
> 3. **The nightly workflow is GREEN** (run 31151965051, 2026-08-07) — for the
>    first time in its history, after an eight-layer repair. It had been red
>    every night since ≥2026-07-29 (silent until `DISCORD_OPS_WEBHOOK_URL`
>    existed), and each fix exposed the next suite that had NEVER executed in
>    CI. The layers, each reproduced locally before fixing (details in the
>    commits): ① profile suite's SQL-seeded catalog row vs the shared server's
>    warm Discover cache (admin no-op un-feature PATCH as the sanctioned
>    tag-bust + poll); ② `CHAR_FAKE_IMAGE` seam + image-rate env missing from
>    the workflow; ③ empty managed catalog on the fresh CI DB → all users BYOK
>    → 403s (`CHAR_MODELS_CONFIG: data/char-models.example.yaml`); ④ the
>    example catalog lacked `char-prime`, which every registry prompt pins —
>    a REAL config bug: any instance seeded from the example had a broken
>    prompt spine (⚠ the staging catalog at `~/char-ops/staging/` must carry
>    `char-prime` too); ⑤ hosted-runner OOM from one `next dev` serving all 17
>    suites (heap cap + suites now run in TWO chunks with a server reboot —
>    `scripts/ci-boot-server.sh`, `SUITE_CHUNK` in `ci-http-suites.mjs`);
>    ⑥ `metadataBase` and `resolveAppUrl()` had drifted fallbacks (canonical
>    said char.chat, og:image said localhost — single-sourced now); ⑦ the boot
>    health gate accepted a mid-compile 404 as "up" (now demands the genuine
>    200); ⑧ the seeded CI admin wasn't 2FA-enrolled, so withAdmin correctly
>    stripped its admin powers and the billing audit's credits 403ed silently
>    (seed now enrolls TOTP — `scripts/totp.mjs` — and the audit/billing
>    suites satisfy the challenge). **The Stripe test secrets are now
>    CI-proven end to end**: billing HTTP suite 60/0/0 including webhook
>    credit/idempotency/refund against the real test-mode API.
>
> **All §7.3 parity services are DONE (2026-08-07), inputs in the password
> manager:**
>
> - **Resend** ✅ — `mail-staging.char.chat` verified, SPF/DKIM `dig`-confirmed
>   on two public resolvers, staging-scoped API key stored. DMARC deliberately
>   skipped for staging — required for prod's mail domain later.
> - **B2** ✅ — bucket `char-backups`, ONE bucket for BOTH envs (isolation is
>   the restic repo PATH, `b2:char-backups:staging` vs `:prod`), bucket-scoped
>   Read+Write key, no list-buckets, no expiry; keyID+applicationKey stored;
>   restic-init verification deferred to §10 wiring.
> - **GlitchTip** ✅ — `char-staging` project created, DSN stored. ⚠ The env
>   file's `SENTRY_DSN` must rewrite the DSN's scheme+host to
>   `http://…@glitchtip-web:8080/<project-id>` — see the worksheet. The
>   `glitchtip-ingest` docker network that makes this resolvable from
>   STAGING's containers was created + alias-connected on the host and
>   HTTP-200-verified 2026-08-07, and is declarative in both compose files
>   (commit `17364fac8`). Staging must NEVER join `char_internal` instead —
>   there the DNS name `postgres` is PROD's database.
> - **Discord** ✅ — separate OAuth app "Char Staging" (redirect
>   `https://staging.char.chat/api/auth/callback/discord`), client id+secret
>   stored; invite `https://discord.gg/Gc5jHp9hgA` validated non-expiring via
>   `npm run discord:activate` (resolves to the char.chat server); Server
>   Widget enabled, guild id stored. One shared server/invite for both envs is
>   deliberate; prod can mint its own invite LINK later for join attribution.
> - **Stripe test keys** ✅ — repo-secret halves CI-proven (green nightly);
>   env-file halves stored: sandbox `sk_test_…`, plus the TEST-MODE webhook
>   endpoint at `https://staging.char.chat/api/billing/webhook/stripe`
>   subscribed to exactly six events (`checkout.session.completed`,
>   `…async_payment_succeeded`, `…async_payment_failed`,
>   `checkout.session.expired`, `charge.refunded`,
>   `radar.early_fraud_warning.created`) — its `whsec_…` signing secret is the
>   env `STRIPE_WEBHOOK_SECRET`. Verify the whsec entry exists in the password
>   manager before filling; re-copyable from the endpoint page anytime.
> - **PostHog: deliberately NOT configured** — prod's live container has no
>   key either; the integration is opt-in and no-ops blank. Decide before the
>   prod cutover build (build-time var; two projects like GlitchTip if used).
>
> Trust the machine over this table — it can go stale:
> ```bash
> git status --short && gh run list -R demsters/loob --limit 3   # code state
> ssh root@5.78.204.241 'node --version; sops --version | head -1; ls /etc/ssl/char.chat/'
> curl -s -o /dev/null -w "staging origin: %{http_code}\n" \
>   --resolve staging.char.chat:443:5.78.204.241 -k https://staging.char.chat/api/health
> ```

| # | Step | Status | Verified how |
|---|------|--------|--------------|
| 1 | DNS `staging` → `5.78.204.241`, proxied | ✅ **done** 2026-08-06 | `dig` on 3 public resolvers returns Cloudflare edge IPs (`104.21.88.219`, `172.67.153.193`) — proxied, same edge as prod |
| 2 | Cloudflare Access application | ✅ **done** | `curl` → 302 to `charchat.cloudflareaccess.com`, JWT claim `auth_status: NONE` |
| 3 | Stripe webhook Bypass (separate app) | ✅ **done** | 8 paths protected, only `/api/billing/webhook/stripe` open; near-miss + `..` traversal paths all still protected; `POST` reaches origin → 400 (unsigned payload rejected by the app) |
| 4 | Origin CA certificate + SSL mode | ✅ **done** 2026-08-06 | cert at `/etc/ssl/char.chat/origin.{pem,key}` (key `600`), SAN `*.char.chat, char.chat`, valid to **2041**; cert↔key moduli match (`openssl rsa -modulus`) and a throwaway `nginx -t` loaded the pair. Zone set to **Full (strict)** AFTER the block existed — `char.chat` 200, `www` 200, staging 302→Access, webhook path reaches origin (no 526) |
| 5 | Turnstile widget | ✅ **done** | hostnames verified manually by the owner. ⚠ site-key↔hostname binding is **only** provable in a browser — deferred to the [§9.6](#96-functional-parity-pass) pass (console error `110200` = domain not allowed) |
| 6 | R2 bucket (staging, private) | ✅ **done** | `char-images-staging`, private, Account-scoped token (Object Read & Write, that bucket only). **Round-trip verified** with `/root/char-ops/r2check.mjs` (mirrors `images/blobs.ts` client): HeadBucket → Put → Get byte-compare → Delete, all ✅ |
| 7 | Cache purge token | ✅ **done** | `/user/tokens/verify` → `success: true, status: active`; a scoped `purge_cache` POST on the real zone id → `success: true` (proves the token can purge **this** zone, not merely that it exists) |
| 8 | Geo-block + CSAM + categorization | ⬜ | prod-gating, can trail staging |
| 9 | GitHub environments / secrets / runner | ✅ **done** 2026-08-07 | Runner `so-dev-hil-deploy` **online**, labels `[self-hosted, Linux, X64, deploy-host]`, repo-scoped, systemd service (`actions.runner.demsters-loob.so-dev-hil-deploy`), dedicated `runner` user in the `docker` group, age key at its `~/.config/sops/age/keys.txt` (600) — **decrypt verified as that user** against `.env.staging.enc`. `staging` + `production` environments created (`gh api`) — ⚠ required-reviewer rule NOT set: the repo's GitHub plan doesn't support it on private repos (422); prod deploys stay deliberate via `workflow_dispatch` only. All 3 repo secrets set + live-verified: `DISCORD_OPS_WEBHOOK_URL` (curl test message seen in channel, and the nightly's failure alert fired for real), Stripe test key + self-signed webhook secret (**CI-proven**: nightly run 31151965051 fully green, billing suite 60/0/0 incl. real webhook signature/credit/refund tests) |
| 10 | Server: packages, age key, clone, ops dirs | ✅ **done** 2026-08-06 | node/npm symlinked from nvm → resolve in non-interactive **and** `env -i` cron-like shells; `sops 3.13.3` (upstream .deb — **not in Ubuntu 26.04 repos**), `age 1.2.1`, `restic 0.18.1`; `/opt/char` cloned + `npm ci`; `~/char-ops/{staging,production}/backups`. Age key at `~/.config/sops/age/keys.txt` (`600`, pubkey `age173j0wm…`) **decrypts both env files**, and a simulated `deploy.sh` 1/6→2/6 on the host printed the same `14 ok · 10 warnings · 2 errors` as the laptop |
| 11 | nginx staging block | ✅ **done** 2026-08-06 | `/etc/nginx/conf.d/staging.char.chat.conf` → `127.0.0.1:3001`; `nginx -t` passed before reload; backup at `/root/char-ops/nginx-conf.d.bak-20260806-202931`. **staging now 502s** (nothing on 3001 yet) instead of serving prod, and each hostname selects its own cert by SNI |
| 12 | Env file | ✅ **done** 2026-08-07 | `check:env` **25 ok · 0 errors** (laptop AND host); email-verification flags `1` per §7.4; SENTRY_DSN host-surgeried to `glitchtip-web:8080`; name-parity closed (only `GLITCHTIP_HOST_PORT` stays prod-only, correct); committed `758dcf264`. Catalogs went sops-encrypted **in-repo** the same day (`ab4b7c5f0`): `data/{char,image}-models.staging.enc.yaml`, staging-scoped OpenRouter + Novita keys |
| 13 | First deploy | ✅ **done** 2026-08-07 | **Staging is LIVE.** By-hand deploy per §8.1: 43 migrations 0 pending, both encrypted catalogs decrypt-and-synced into `char-staging_char-data`, app healthy, origin `/api/health` **200** `{db:true}` at sha `695d727a3b98`; edge 302→Access (closed). Then `staging` branch pushed → runner auto-deploy run 31218137307 **green** (ci-lite + deploy), which also proved the pre-migration backup (postgres running this time). ⚠ Quirk: `BACKUP_DIR`/`deploys.log` live under the DEPLOYING user's `$HOME` — by-hand=`/root/char-ops/…`, runner=`/home/runner/char-ops/…` — check both when auditing deploy history |

### 0.1.2 Step-12 worksheet — fill `.env.staging.enc`

*Written 2026-08-07 with the file's ACTUAL state (skeleton exists; core identity
vars set; the rest blank or missing). Every value below is in the password
manager. §7's subsections own the deeper rationale.*

```bash
EDITOR="code --wait" npm run env:edit -- .env.staging.enc
```

`--wait` is load-bearing: sops re-encrypts when the editor **exits** — without
it, `code` returns instantly and sops saves the file unchanged. The buffer that
opens is a temp file with a random name (correct); edit → save → **close the
tab** to trigger re-encryption.

**Fix the two `CHANGE_ME` placeholders** (check:env errors):
`BETTER_AUTH_URL=https://staging.char.chat` ·
`BETTER_AUTH_TRUSTED_ORIGINS=https://staging.char.chat`

**Fill the blanks** (var → password-manager entry):

| Var | Value/source |
|---|---|
| `RESEND_API_KEY` | staging `re_…` key |
| `EMAIL_FROM` | `Char Staging <noreply@mail-staging.char.chat>` |
| `REQUIRE_EMAIL_VERIFICATION` + `NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION` | **both `1`** (must match; the `NEXT_PUBLIC_` one is build-time). ⚠ The skeleton ships them `0` under an "off by default on staging" comment — that comment is STALE and contradicts [§7.4](#74-email-resend--verification-on), which is the decision of record: verification ON so the real signup flow is exercised. Fix the comment while you're in the buffer |
| `TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | step-5 widget |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | "Char Staging" OAuth app |
| `NEXT_PUBLIC_DISCORD_AUTH_ENABLED` | `1` |
| `STRIPE_SECRET_KEY` | sandbox `sk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | the staging TEST-endpoint `whsec_…` |
| `OPENROUTER_MANAGED_KEY` | OpenRouter API key (a second key named `char-staging` keeps it separable) |

**Add these lines** (not in the skeleton at all):

```
SENTRY_DSN=http://<key>@glitchtip-web:8080/<project-id>   # ⚠ SURGERY: keep the
        # <key> and trailing project number from the DSN GlitchTip shows, but
        # replace scheme+host with exactly http://glitchtip-web:8080 — that is
        # the glitchtip-ingest docker-network path (verified reachable). The
        # dashboard-shown host only works in a browser through the SSH tunnel.
DISCORD_GUILD_ID=…                                        # from the Widget page
NEXT_PUBLIC_DISCORD_INVITE_URL=https://discord.gg/Gc5jHp9hgA
NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS=3
DISCORD_OPS_WEBHOOK_URL=…                                 # same URL as the repo secret
CHAR_R2_ENDPOINT=… CHAR_R2_BUCKET=char-images-staging
CHAR_R2_ACCESS_KEY_ID=… CHAR_R2_SECRET_ACCESS_KEY=…       # step-6 token
CLOUDFLARE_ZONE_ID=… CLOUDFLARE_PURGE_TOKEN=…             # step-7 token
RESTIC_REPOSITORY=b2:char-backups:staging
RESTIC_PASSWORD=…   # ⚠ GENERATE fresh (openssl rand -base64 24) and store in
                    # the password manager BEFORE pasting — unrecoverable (§2.1)
B2_ACCOUNT_ID=…     # the B2 key's keyID
B2_ACCOUNT_KEY=…    # the B2 key's applicationKey
CHAR_TRUST_PROXY_HOPS=2   # staging is Cloudflare→nginx→app = 2 proxy hops
                          # (prod's own file says 1 — do NOT copy prod here)
```

Then close the name-parity gaps against prod (§16 names `CHAR_RECONCILE_*` and
`DISCORD_GUILD_ID` as known ones): `npm run config:diff` compares the two
encrypted files by NAME — mirror any var prod has that staging lacks (value may
legitimately differ or stay blank; blank `CHAR_RECONCILE_INTERVAL_MS` = ON with
defaults, which is correct).

**Deliberately left blank:** `NEXT_PUBLIC_SENTRY_DSN` (parity with prod — the
browser ingest path would need a public route through Access anyway),
`NEXT_PUBLIC_POSTHOG_KEY`/`_HOST` (see the parity list above), `CHAR_GALLERY`
(launch flag stays off = parity with prod today — set `on` instead if you want
`/gallery` exercised on staging, §7.3), and the remaining
`NEXT_PUBLIC_*` of §7's twelve: `NEXT_PUBLIC_SOCIAL_X_URL` / `_REDDIT_URL` /
`_GITHUB_URL` (social links self-hide) and `NEXT_PUBLIC_FORCE_CAPTCHA` (off).

**Verify without leaking values** (names/status only):

```bash
umask 077; sops -d --input-type dotenv --output-type dotenv .env.staging.enc > /tmp/envcheck \
  && node scripts/check-env.mjs /tmp/envcheck; rm -f /tmp/envcheck
```

Target: **0 errors**; the remaining warnings should only be ones this worksheet
names as deliberate. Then commit the re-encrypted file (values are encrypted;
names diff in plaintext — that is by design) and go to step 13 ([§8](#8-phase-7--first-deploy)).

⚠ Step-13 pre-flight from the nightly repair — **mechanism changed 2026-08-07**:
the catalog now lives **sops-encrypted in the repo** as
`data/char-models.staging.enc.yaml` (seeded from the example, so it already
carries the **`char-prime`** entry every registry prompt pins — the task
executor 503s without it). `.sops.yaml` ciphers the whole `credentials` block
(fail-closed — the two catalogs name their key fields differently), so the
model/price roster still diffs in git. `deploy.sh` decrypts it
transiently, validates it, and syncs it into the `char-data` volume after `up`
— the old host-side `~/char-ops/<env>/char-models.yaml` copy is retired (an
explicit `CATALOG_FILE` still overrides). Before step 13, fill the real keys:

Both files were populated 2026-08-07 from the laptop's tested dev catalogs
(deliberate: same keys as dev, owner's call) and verified — decrypt
round-trips identical to the source YAMLs, `check:catalog` 13 checks /
0 warnings, no plaintext secrets in the committed files. The image catalog
matters because nothing in `check:env` gates it: without its Novita key every
staging image generation fails cleanly with a refund — a quiet parity hole.
For future catalog changes:

```bash
npm run catalog:edit -- data/char-models.staging.enc.yaml
npm run catalog:edit -- data/image-models.staging.enc.yaml   # Novita key — image gen
``` ⚠ Don't delete placeholder credentials outright — backends
reference credentials by name and `check:catalog` fails on a dangling
reference; either leave unused ones as placeholders (runtime failover skips
them) or remove the credential AND every backend that names it. On the very
first boot the file may land seconds after the app starts: reads fall back to
the YAML (5 s reload TTL) so managed inference works immediately, and the next
restart seeds Postgres.

**Settled during bring-up:**

- Zero Trust team domain: **`charchat.cloudflareaccess.com`** (account-level —
  covers every future Access app, prod included)
- Identity provider: **One-time PIN** (email code). Google was deliberately
  deferred — it needs a Google Cloud OAuth client and is addable later without
  touching the application.
- "Apply instant authentication" left **off** (one extra click at login; nothing
  structural).

### ✅ RESOLVED — `staging.char.chat` no longer serves production

*Historical, kept because it is the most surprising failure in this document and
[trap #27](#14-the-trap-index) exists because of it.* Creating the DNS record in
step 1 was enough to expose the hostname: nginx had no server block for it, so
requests fell through to the **default server**, which is prod. For a while
`staging.char.chat/api/health` answered `{"status":"ok","db":true}` — from
**prod's app**.

Step 11's server block (2026-08-06) fixed it. The hostname now resolves to
`127.0.0.1:3001` and returns **502** until the staging stack is deployed. A 502
here is the CORRECT answer; if you ever see a real Char page on
`staging.char.chat` before step 13, the block is gone and you are looking at prod
again.

**Now unblocked:** registering the Stripe **test-mode** webhook is safe — events
land on the staging app, not prod.

Verify at any time:

```bash
curl -s -o /dev/null -w "%{http_code}\n" --resolve staging.char.chat:443:5.78.204.241 \
  -k https://staging.char.chat/api/health          # 502 before deploy, 200 after
```

### ⚠ Server audit 2026-08-06 — read this before Phase 4

[`prod-server-audit-2026-08-06.md`](../audits/prod-server-audit-2026-08-06.md) is the first
direct inspection of the host. Three things it changes:

- **The plan is now swap, not upgrade.** Prod keeps running untouched; the new
  instance is built via staging and swapped in when ready. GlitchTip, SillyTavern
  and `loob-st` need no backup or migration. This **replaces [§11](#11-phase-10--catching-production-up)** —
  there is no 871-commit in-place catch-up to rehearse.
- **[§5](#5-phase-4--the-server) understated the work** (now **done** — kept for
  the reasoning). The host had docker + git, a node that **no shell could see**
  (nvm installed, sourced by nothing — so `deploy.sh` could not run at all), no
  sops/age/restic, no age key, no `/opt/char`, no `~/char-ops`, no runner, an
  empty crontab, and no backups.
- **A verified backup now exists**, off-host in `~/char-prod-recovery/`, along
  with the live env file. ⚠ `CHAR_SECRETS_KEY` is unset in prod, so
  `BETTER_AUTH_SECRET` alone decrypts both 2FA enrolments and both BYOK keys —
  **it must be carried verbatim into the new instance** or the restore is
  worthless. See the audit's §3.

### Open code items (not manual — these are mine, tracked separately)

- ~~The §1 blockers~~ — **LANDED 2026-08-06, CI green** (run 31130213429 proved
  all four incl. the previously-unproven 1.4, plus `docker-build`). Historical
  detail stays in §1.
- ~~The chronic-red nightly~~ — **GREEN 2026-08-07** after the eight-layer
  repair (cold-resume note 3).
- ⚠ **STILL OPEN: `check:env` misses restricted Stripe keys.**
  `check-env.mjs:50` tests `/^sk_live_/` only, so a **`rk_live_…`** restricted
  key passes the staging guard silently — and Stripe's own best practice
  recommends `rk_` over `sk_`, so following it defeats the guard. Line 168's
  prod-side `sk_test_` warning has the mirror-image hole. Harmless for step 12
  (the staging file gets `sk_test_…`), but fix before the PROD env file gets a
  live key — the operator backlog's "swap sk_ for rk_" item is exactly when the
  hole would bite.

---

## 1. Clear the blockers first

> ### ✅ Status 2026-08-07: RESOLVED — all four LANDED, CI on `main` green
> Run 31130213429 passed all four jobs, which settled §1.4 (the only fix real
> CI alone could prove) and exercised `docker-build`. This whole section is now
> historical — kept because the per-blocker "what proves it" notes are the
> useful part. (There were **four** failures, not three; §1.4 was never in the
> original list.)
>
> Cold-resuming? Check reality first, don't trust this box:
> ```bash
> git status --short                      # are the fixes still uncommitted?
> gh run list -R demsters/loob --limit 3  # is main still red?
> ```

**Do not start Phase 1 until this section is green.** CI on `main` was red for
three reasons (a fourth surfaced during the fix), and one of them stops the
staging deploy dead.

Check the current state:

```bash
gh auth switch -u navid-kalaei          # navidkalaei 404s on this repo
gh run list -R demsters/loob --limit 3
```

### 1.1 `docker-build` — the sitemap prerender ⚠ **hard blocker**

`src/app/sitemap.ts` sets `export const revalidate = 3600`, which makes Next
prerender it at build time. It queries `published_character`, and there is no
Postgres inside `docker build`:

```
Error: connect ECONNREFUSED 127.0.0.1:5432
Export encountered an error on /sitemap.xml/route: /sitemap.xml, exiting the build.
```

`scripts/deploy.sh` runs `docker compose up -d --build` — **the same Dockerfile**.
So the staging deploy fails at step 5/6 before the app ever boots.

Production built fine historically because prod predates this route. This is a
new blocker that appears the first time you deploy current `main` anywhere.

- [x] **FIXED (landed).** `revalidate = 3600` replaced with
      `export const dynamic = "force-dynamic"`, and the hourly cache moved to the
      EDGE (`Cache-Control: s-maxage=3600` for `/sitemap.xml` in `next.config.mjs`)
      so the "four table scans, no crawler needs fresher" intent survives.
      **Proven:** `NEXT_DIST_DIR=.next-buildtest DATABASE_URL=<unreachable> npx next build`
      now succeeds and reports `/sitemap.xml` as `ƒ (Dynamic)`; the identical build
      previously died at `Export encountered an error on /sitemap.xml/route`.

### 1.2 `unit-tests` — an env var documented but never forwarded

```
AssertionError: documented runtime vars the app reads but docker-compose.prod.yml
never forwards: CHAR_MARGIN_WATCH_INTERVAL_MS
```

`src/lib/env-contract.test.ts` asserts every documented runtime var is actually
passed to the char service. Fix by adding it to the `environment:` block in
`docker-compose.prod.yml`, or to that test's `NOT_FORWARDED` list with a reason.

- [x] **FIXED (landed).** Forwarded in `docker-compose.prod.yml` — with an
      EXPLICIT default (`${CHAR_MARGIN_WATCH_INTERVAL_MS:-86400000}`), not `:-}`.
      **Proven:** test 4/4, and `docker compose --env-file <staging> config` on the
      host renders `"86400000"`.
      ⚠ **Same edit fixed a live production bug:** `CHAR_INTEGRITY_INTERVAL_MS` was
      `${…:-}`, which passes an EMPTY STRING, and `numEnv("")` is `0` (deliberate +
      tested — `env-flags.test.ts:112`), so `intervalMs <= 0` returned early and the
      daily **wallet ledger-integrity scan never ran in prod**, contradicting both
      its code comment and `.env.production.example`. See
      [`verification-pitfalls.md`](../../operations/verification-pitfalls.md) §4.

### 1.3 `database` — two `clone-to-edit` cases

`test:character-edit` fails on `clone-to-edit: publish returns a catalog public
id` and `clone-to-edit: a new lineage owned by the user`, both with
`Error: Character not found`.

- [x] **FIXED (landed).** Not a code bug — **database state**. Slice 5a routes
      publishing through the §10.1 screen, whose first act is
      `getActivePrompt("publish_screen")`, which fails closed with no active row.
      Prompts are seeded at **boot** (`instrumentation.ts` → `seedPromptsIfAbsent`),
      and a test script never boots the app: a dev DB that has run `next dev` already
      has the row, CI's fresh DB does not. Publish returned 503 and the next line
      threw the misleading `Error: Character not found`. Added
      `seedPromptsIfAbsent()` to the suite's setup, as `task-exec` / `task-outcome` /
      `prompt-admin` already do.
      **Proven:** reproduced the exact CI failure on a freshly `db:setup` database,
      then 36/36 after the fix.

### 1.4 `unit-tests` — a fourth failure, never in the original list

`src/components/generate-wand.test.tsx > stays generating straight through probe →
derive` fails in CI with `expected last "vi.fn()" call to have been called with
[ true ]`. A race: reporting `generating` is a **separate effect keyed on `phase`**,
so `apiSend` having been called does NOT mean the re-render that flips
phase→`"loading"` (and emits `true`) has flushed. In between, one transient `false`
can be the last recorded call — React re-renders past it before paint, so users
never see it, but a synchronous assertion does.

- [x] Fix applied: the assertion is wrapped in `waitFor`.
- [ ] ⚠ **NOT PROVEN.** It has never failed on this machine (6/6 runs green), and
      the attempt to reproduce it under `act` failed for an unrelated reason — an
      emulated-Linux vitest `Worker exited unexpectedly` crash that was briefly
      mistaken for a reproduction. **Only real CI can settle this one**; if it still
      fails there, the log names the assertion and it gets fixed properly rather
      than by inference.

### 1.5 Gate

```bash
npm run ci:local          # predicts CI locally; --no-db to skip the database phase
```

- [ ] `ci:local` green, and `gh run list` shows a green run on `main`.

> ⚠ **`ci:local` is a predictor, not CI.** It re-implements the steps in
> `scripts/ci-local.mjs`, runs on your macOS, and **skips `docker-build`
> entirely** — the job that the sitemap blocker above actually broke. For a
> workflow change, or a test that passes locally and fails in CI, run the real
> YAML on Linux:
>
> ```bash
> export DOCKER_HOST="unix://$HOME/.colima/default/docker.sock"
> act -j unit-tests -W .github/workflows/ci.yml --container-daemon-socket -
> ```
>
> Both flags are mandatory on this machine (Colima isn't at the default socket
> path, and act tries to *mount* the socket, which its VM rejects). Full list of
> the traps that have produced confident wrong answers here — including why
> `| tail` makes a failed build report success —
> **[`verification-pitfalls.md`](../../operations/verification-pitfalls.md)**.

> **Why this matters more than it looks:** staging is where you rehearse the prod
> migration backlog. If staging cannot build, you have no rehearsal, and the prod
> catch-up in [§11](#11-phase-10--catching-production-up) becomes the unrehearsed
> big-bang deploy this whole exercise exists to avoid.

---

## 2. Phase 1 — Secrets & key custody

Everything downstream needs the age key, so this is first.

### 2.1 The three unrecoverable secrets

| Secret | Must live in | If all copies are lost |
|---|---|---|
| **age private key** | laptop `keys.txt` + host `keys.txt` + **password manager** | every `.env.*.enc` is unreadable forever |
| **`RESTIC_PASSWORD`** | encrypted env + **password manager** | every offsite snapshot is unreadable |
| **`CHAR_SECRETS_KEY`** | encrypted env + **password manager** | all BYOK + catalog provider credentials undecryptable |

**`CHAR_SECRETS_KEY` deserves special fear.** Per `src/lib/crypto/secret-box.ts`
it encrypts, at rest in Postgres, both every user's BYOK provider key *and* the
managed catalog's own provider credentials. Change it or lose it and all of that
becomes garbage — **and a database backup does not save you, because the backup
contains the ciphertext, not the plaintext.** It falls back to
`BETTER_AUTH_SECRET` when unset, which means changing *that* has the same effect.

- [ ] age key is in the password manager as its own entry ("age key — char")
- [ ] `CHAR_SECRETS_KEY` for **production** is in the password manager
- [ ] Laptop key present: `ls -l ~/.config/sops/age/keys.txt` (mode `600`)
- [ ] macOS symlink exists — sops also reads
      `~/Library/Application Support/sops/age/keys.txt`

### 2.2 How the encrypted env files work

Real env files are committed **encrypted**: `.env.production.enc`,
`.env.staging.enc`. Variable *names* stay plaintext so `git diff` shows which var
changed; values are AES-256-GCM. Access = possession of the age key.

```bash
npm run env:edit -- .env.staging.enc     # decrypt → $EDITOR → re-encrypt on save
npm run config:diff                      # compare the two files by NAME only
```

Always go through `env:edit` or `deploy.sh` rather than bare `sops` — the
`--input-type dotenv --output-type dotenv` flags matter and bare `sops` omits them.

`deploy.sh` decrypts to a `chmod 600` tempfile and removes it on exit. Plaintext
never persists.

### 2.3 Rotation reality

Git history keeps old ciphertext decryptable by any key-holder **forever**. So:

- **Rotating a leaked secret means rotating it at the provider.** Re-encrypting
  the file accomplishes nothing.
- **Revoking a person** = remove their public key from `.sops.yaml` +
  `sops updatekeys .env.*.enc` + **rotate the underlying secrets**. Removal stops
  future reads, not past knowledge.

### 2.4 What must never go in GitHub

- [ ] Confirm the age key is **not** in any GitHub secret. GitHub holds only
      `DISCORD_OPS_WEBHOOK_URL` and Stripe **test** keys.
- [ ] Confirm the repo is **private**. The self-hosted runner holds prod secrets
      and the age key on disk; a public repo means a PR could run code on that box.

---

## 3. Phase 2 — Cloudflare

Do this before the env file: several steps hand you values the env file needs.

### 3.1 DNS

`char.chat` is already a Cloudflare zone — do **not** use "Add a site" /
"Connect your domain". A subdomain needs no onboarding; it is just a record
inside the existing zone. (Cloudflare's subdomain-setup / partial-zone feature is
Enterprise and irrelevant here.)

Websites → **char.chat** → DNS → Records → Add record.

- [ ] `A` record: `staging` → `5.78.204.241`, **orange-clouded** (proxied).

The orange cloud decides three later things: whether Access can protect the host
at all (it cannot, grey-clouded), whether `CHAR_TRUST_PROXY_HOPS` is 2 or 1, and
whether the Origin CA cert works. Verify with `dig +short staging.char.chat A` —
**Cloudflare IPs = proxied**; the raw `5.78.204.241` = grey-clouded, fix it.

> ⚠ **Creating this record immediately exposes the hostname**, because nginx has
> no server block for it yet and falls through to the default server (prod). See
> [§0.1](#01-progress-log--where-to-pick-up). Get Access ([§3.2](#32-cloudflare-access--this-is-what-closes-staging))
> on within the same sitting, and treat the nginx block ([§6](#6-phase-5--nginx--tls))
> as due earlier than its number implies.

### 3.2 Cloudflare Access — this is what closes staging

Zero Trust → Access → Applications → **Add an application** → **Self-hosted**.

On the destination-type tabs, choose **Public DNS** — the hostname is publicly
resolvable and proxied. (*Private destinations* needs WARP or a tunnel;
*Workers* is for a Worker; *Service auth* is machine-to-machine only, and is
**not** how the webhook bypass is built.)

- [ ] Destination: `staging.char.chat`, **no path**
- [ ] Policy: **Allow** → Include → **Emails** → your address
- [ ] Session duration: whatever you like (24h is comfortable)
- [ ] Authentication → leave **Accept all available identity providers** ON

A fresh Zero Trust team has exactly one identity provider: **One-time PIN**
(email code), which needs no setup and delivers to the same address the policy
allows. Google requires a Google Cloud OAuth client whose redirect URI is
`https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`, added at
**Settings → Authentication → Login methods**; it is addable later without
touching this application, so it is not worth blocking on.

**Verify before adding any bypass:** `curl -sI https://staging.char.chat` must
302 to `<team>.cloudflareaccess.com`. Establish this baseline first — a bypass
added before it hides whether the Allow policy works at all.

### 3.3 Access bypass for the Stripe webhook ⚠ needs a SECOND application

**Access intercepts every request to the hostname, including machine callers.**
Stripe's webhook POST would be 302'd to a login page, and Stripe records only a
delivery failure with no hint why.

> ### ⚠ A policy CANNOT be scoped to one destination
> Policies bind to the **application**, not to individual destinations — an app's
> path is part of the *application's* definition. And **Bypass policies are
> evaluated first**, ahead of Allow/Block. So adding a Bypass policy plus a
> path-destination to the main app **opens every destination on it**, including
> the bare hostname. This was measured, not theorised: `/`, `/login`,
> `/api/health` all went from 302-to-Access to 200-open the moment the bypass
> was attached.
>
> Multi-destination exists to group destinations that share the *same* policy
> set, not to vary policy between them. A second application is **compulsory**;
> the more specific path wins, with no rule inherited in either direction.
>
> Related: **Bypass policies cannot use identity selectors at all** — "Everyone"
> is the only option — which is a second reason it must be path-isolated.

App 1 (from §3.2) keeps exactly one destination and one Allow policy. Then:

- [ ] **Add an application** → Self-hosted → name `Char Staging — Stripe webhook`
- [ ] Destination: subdomain `staging` · domain `char.chat` · **path**
      `api/billing/webhook/stripe`
- [ ] Policy: action **Bypass**, Include **Everyone**

⚠ **Check the action.** The creation wizard defaults to **Allow**, and an Allow
policy here looks correct in the list while still enforcing Access. The symptom
is subtle: the path still 302s, but the redirect carries the *new* app's ID — so
routing works and only the action is wrong.

⚠ Never scope the path to `/api/*` or `/api/billing/*` — that exposes every API
route on staging.

**If a policy refuses to delete** with `policy is being used by at least one app`,
it is a *reusable* policy object. Detach it from the application (Policies tab →
Remove); the object survives and can be attached to the new app.

**Verify both halves**, since one silently breaks the other:

```bash
curl -sI https://staging.char.chat/api/billing/webhook/stripe   # must NOT redirect to Access
curl -sI https://staging.char.chat/                             # must STILL redirect to Access
curl -sI https://staging.char.chat/api/billing/webhook          # must STILL redirect (no prefix leak)
```

A `POST` to the bypassed path should reach the origin and return **400** — Access
let it through, the app rejected the unsigned payload. That two-layer result is
the pass condition, not the 400 alone.

#### Nothing else needs a bypass

> **The rule: bypass only what an external machine calls directly. Browser-driven
> flows never need one** — the browser already carries the Access cookie.

| Flow | Bypass? |
|---|---|
| Stripe webhook | ✅ the only one |
| Discord OAuth callback | ✗ browser redirect — Discord never contacts your server |
| Resend verification / reset links | ✗ browser |
| Discord guild-widget fetch, Cloudflare purge | ✗ outbound from your server |
| `verify:edge` | ✗ use the service token below |
| External uptime pinger | ✗ [§10.5](#105-external-uptime-monitoring--the-biggest-gap) points it at **prod** |

Bypassing `/api/auth/*` for Discord would expose every Better Auth endpoint —
signup, login, password reset — with no Access in front, destroying the reason
Access was chosen. Don't.

- [ ] Create an Access **service token** for `npm run verify:edge`, which probes
      through the edge. (`deploy.sh`'s health gate polls the container on the
      origin and is unaffected.)

### 3.4 TLS — Origin CA certificate

SSL/TLS → Origin Server → **Create Certificate**.

- [ ] Hostnames: `staging.char.chat` (add `char.chat`, `*.char.chat` if you want one cert)
- [ ] Save the certificate and key to the host as
      `/etc/ssl/char.chat/origin.pem` and `/etc/ssl/char.chat/origin.key`
      (`chmod 600` the key)
- [ ] Zone SSL/TLS mode → **Full (strict)**

Why not certbot: see [§6.1](#61-why-not-certbot-for-staging).

### 3.5 Turnstile widget

- [ ] Dashboard → Turnstile → create a widget, **or** add `staging.char.chat` to
      the existing widget's allowed-hostnames list.
- [ ] Record **both** the site key and the secret key.

A site key does not validate on a hostname it does not list, and the failure mode
is a captcha that simply never passes.

### 3.6 R2 bucket — separate from prod

- [ ] Create bucket `char-images-staging`, **private** — never enable public
      access. `/img/[hash]` is the only intended reader.
- [ ] API token scoped **Object Read & Write** on that bucket only.
- [ ] Record: `CHAR_R2_ENDPOINT` (`https://<accountid>.r2.cloudflarestorage.com`),
      `CHAR_R2_BUCKET`, `CHAR_R2_ACCESS_KEY_ID`, `CHAR_R2_SECRET_ACCESS_KEY`.

Sharing a bucket with prod turns a staging mistake into a prod incident.

### 3.7 Cache purge token

- [ ] Record `CLOUDFLARE_ZONE_ID` and create `CLOUDFLARE_PURGE_TOKEN` (Zone →
      Cache Purge permission).

Without it, a removed or moderated image stays served from the edge until the
route's 24-hour TTL expires.

### 3.8 The age-verification geo-block (WAF custom rule) ⚠ gates the first public prod deploy

This is the "age" piece. It is **not** age *detection* — there is no
age-estimation product involved. It is **jurisdiction blocking**: the UK plus the
US states with age-verification laws, blocked at the edge so the site is never
served there. `architecture.md` §11 decided this must be live **before the first
public page is reachable**, and `/u/[handle]` is that page.

Because prod deploys are manual, merging shipped nothing — so this is a gate on
**the next production deploy** ([§11.3](#113-deploy-production)), not on a merge.

**Where:** Security → WAF → **Custom rules** → Create rule, action **Block**.

**Expression shape** — build it in the dashboard's Expression Editor, do not
paste; the editor only offers fields your plan supports:

```
(ip.src.country eq "GB")
or (ip.src.country eq "US" and ip.src.subdivision_1_iso_code in {"XX" "YY" ...})
```

- [ ] ⚠ Confirm `ip.src.subdivision_1_iso_code` **exists on your plan** first. If
      it does not, the choice is whole-US or a plan upgrade — decide deliberately
      rather than discovering it mid-rule.

#### The state list must NOT come from this document

`GB` is stable. **The US state list is not.** Adoption accelerated sharply after
the Supreme Court upheld Texas's HB1181 in *Free Speech Coalition v. Paxton*
(June 2025), and any list written down here goes stale within months — where
stale means **legally exposed**.

- [ ] Pull the current set from a maintained tracker (or counsel) **on the day you
      write the rule**
- [ ] Record the date + source in the rule's **description field**, so the next
      review knows what it was based on

#### Exclusions that must be in the rule ⚠

Skip these paths or the block breaks things **silently**:

| Path | Why |
|---|---|
| `/api/billing/webhook/stripe` | Stripe's egress is US-based. A state-scoped block drops top-up webhooks — **no credit applied, no error the user ever sees** |
| `/api/health` | container / load-balancer healthcheck |
| `/img/*` | must serve logged-out visitors **and** OG scrapers |

```
and not (http.request.uri.path in {"/api/health" "/api/billing/webhook/stripe"})
```

> **Same path, two independent mechanisms, both silent.**
> `/api/billing/webhook/stripe` needs an exclusion **here** *and* a Cloudflare
> Access **bypass** ([§3.3](#33-access-bypass-for-the-stripe-webhook--needs-a-second-application)). They are
> different systems; satisfying one does nothing for the other, and each fails
> the same invisible way.

#### Don't serve a bare 403

Cloudflare's default block response is an unbranded 403, which reads as "the site
is broken" to a real person in a blocked state.

- [ ] Set a **Custom Error Page**, or use a **Redirect Rule** (evaluated before
      WAF) pointing at a short explainer page — excluded from the geo rule itself,
      or hosted off-origin.

#### Verify it fires — the only check that works

`verify:edge` **cannot** prove the geo rule works: it runs from an allowed
jurisdiction, so a passing run says nothing about what a UK visitor sees. This is
the only method, which is why it is not automated away:

1. Temporarily append `or ip.src eq <your.public.ip>` to the rule's expression
2. Load the site — you should be blocked / redirected
3. Confirm the page a blocked visitor sees is comprehensible, not a raw 403
4. **Remove that clause**
5. Re-run `npm run verify:edge -- --url https://char.chat` — it asserts the
   exclusions are not returning 403, which is how over-blocking shows up

- [ ] Verified, clause removed, date recorded in the rule description.
- [ ] **Quarterly**: re-check the state list against a current tracker. Put it in
      a calendar, not in a file.

#### Zone scope vs staging

**Custom rules are ZONE-wide by default**, so a rule written for `char.chat` also
covers `staging.char.chat` — usually what you want. A rule scoped with
`http.host` to the prod hostname leaves staging **completely ungated**.

- [ ] Decided which, and the rule reflects it. (Staging is closed by Access
      anyway, so zone-wide is belt-and-braces rather than load-bearing there.)

### 3.9 Cloudflare CSAM Scanning Tool — the "content" piece

Free, zone-level, and an **open ops task since slice 2**. It fuzzy-hashes content
served through the Cloudflare cache against the NCMEC hash lists.

**Where:** dashboard → account + zone → **Caching → Configuration** →
*CSAM Scanning Tool* → **Configure**.

- [ ] Enabled, with a **notification address** (matches are emailed once a day
      with the file paths; Cloudflare also blocks matched content where it can)
- [ ] Note for later: managing blocks needs the **Admin, Super Admin or Trust &
      Safety** role → Security Center → *Blocked Content*

> ### ⚠ It only sees what Cloudflare CACHES
> The tool compares content *served through the Cloudflare cache*. `/img/[hash]`
> responds `Cache-Control: private` for private images, which **never enter the
> edge cache** — so the tool scans nothing for them. It covers real traffic only
> where published images are served `public, max-age=86400`.
>
> Turn it on regardless — it is free and changes nothing else — but **do not
> count it as coverage.** The fail-closed in-app `image_screen` gate at
> generation time is the real control; this is a backstop on public bytes only.
> It is a zone feature, so it has **no dev or local equivalent** and cannot be
> tested on staging behind Access (nothing there is publicly cached).

### 3.10 Domain categorization — declare the zone as adult content

**Not previously recorded anywhere in this repo** (added 2026-08-06). Cloudflare
maintains the content categories that DNS filters, school/workplace networks,
parental controls and `1.1.1.1 for Families` consume. If `char.chat` is
uncategorized — or miscategorized as something benign — those filters do not
block it, which is the opposite of what an 18+ platform wants.

Declaring it yourself is both the responsible posture and a cheap piece of
evidence that the platform takes age-gating seriously, alongside the geo-block
and the in-app 18+ gate.

**Where:** Security Center → **Investigate** → search the domain → *Request to
change categorization* → **content category**. Also submittable via
[Cloudflare Radar](https://radar.cloudflare.com/domains/feedback) or the Intel
API `miscategorization` endpoint.

- [ ] `char.chat` submitted with an adult content category (pornography / nudity /
      sexuality / adult themes, whichever the picker offers)
- [ ] Check what it is categorized as **today** before submitting — a domain can
      hold at most **two** content categories, so adding one may require removing
      an existing one

Do this for the **apex/prod** domain. `staging.char.chat` is closed by Access and
not publicly reachable, so it needs nothing here.

> **Related, and now resolved:** Cloudflare's old §2.8 CDN content restriction —
> the clause that historically made image-heavy sites nervous — was retired and
> moved into the CDN-specific Service-Specific Terms. Serving images through the
> CDN is explicitly permitted **when the bytes are hosted by a Cloudflare service
> — Stream, Images, or R2**. Char serves generated images out of R2, so this is
> already the sanctioned path and needs no action. Worth knowing before someone
> proposes "moving images off Cloudflare to be safe."

### 3.11 Origin lock-down

A geo-block at the edge is bypassable by anyone who finds the origin IP.
**Confirmed still open 2026-08-07** — a direct `curl -k --resolve` to
`5.78.204.241` returns 200, skipping Access entirely. Threat explanation, proof,
fix sketch and verify-after checklist: [`origin-lockdown.md`](../../operations/origin-lockdown.md).

- [ ] Firewall inbound 443/80 to [Cloudflare's published IP ranges](https://www.cloudflare.com/ips/) only.

This also makes the Origin CA certificate's "only trusted by Cloudflare" property
a non-issue — nothing else can reach the origin anyway.

---

## 4. Phase 3 — GitHub

Repo: `demsters/loob` (private). Use `gh auth switch -u navid-kalaei`.

### 4.1 Environments

Both deploy workflows declare an `environment:`; GitHub auto-creates them on
first run, but you want the protection rules in place *before* that.

```bash
gh api -X PUT repos/demsters/loob/environments/staging
gh api -X PUT repos/demsters/loob/environments/production
```

- [ ] `staging` created
- [ ] `production` created, with a **required reviewer** (yourself)

The required reviewer is what makes a prod deploy a deliberate act rather than a
button someone clicks by accident.

### 4.2 Repo secrets

```bash
gh secret set DISCORD_OPS_WEBHOOK_URL   -R demsters/loob
gh secret set STRIPE_TEST_SECRET_KEY    -R demsters/loob
gh secret set STRIPE_TEST_WEBHOOK_SECRET -R demsters/loob
```

- [ ] `DISCORD_OPS_WEBHOOK_URL` — **set this first.** `scripts/notify-discord.sh`
      is a deliberate no-op when it is unset, which means every deploy, nightly,
      offsite-backup and disk-alarm failure is currently **silent**.
- [ ] Stripe test keys (the nightly billing job skips loudly without them).

### 4.3 Self-hosted runner

Settings → Actions → Runners → **New self-hosted runner** (Linux x64).

- [ ] Install under a **dedicated user**, not root
- [ ] That user is in the `docker` group
- [ ] The age key is at that user's `~/.config/sops/age/keys.txt` (`chmod 600`)
- [ ] Label: **`deploy-host`** (both deploy workflows target `[self-hosted, deploy-host]`)
- [ ] Run as a service: `./svc.sh install && ./svc.sh start`
- [ ] Runner is scoped to **this repo only**, not the org

```bash
gh api repos/demsters/loob/actions/runners   # verify it registered
```

> ### ⚠ The runner security invariant
> **Nothing PR-triggered may ever run on the self-hosted runner.** It holds the
> prod secrets and the age key; a PR's code executing there would be game over.
> All four workflows already respect this — every CI job is `ubuntu-latest`, only
> deploy jobs are `deploy-host`. If you add a workflow, keep it that way.

Node is installed by `actions/setup-node` from `.nvmrc`, so the host's own Node
version does not matter.

---

## 5. Phase 4 — The server

SSH to `5.78.204.241`.

### 5.1 Packages

⚠ **Audited 2026-08-06: the box has docker + git, and a node that no shell can
see** (see below). No sops/age/restic. Treat this as an install list, not a
verification list.

```bash
sudo apt update
sudo apt install -y age restic git curl
```

⚠ **`sops` is NOT in the Ubuntu repos** (checked on 26.04 — `apt-cache policy sops`
returns no candidate). Install the upstream `.deb`:

```bash
VER=$(curl -fsSL https://api.github.com/repos/getsops/sops/releases/latest \
        | grep -m1 '"tag_name"' | cut -d'"' -f4)
curl -fsSL -o /tmp/sops.deb \
  "https://github.com/getsops/sops/releases/download/${VER}/sops_${VER#v}_amd64.deb"
sudo dpkg -i /tmp/sops.deb && rm -f /tmp/sops.deb
```

Docker is already present (prod runs on it). Verify:

```bash
docker --version && docker compose version
```

- [ ] All present.

#### Node — installed, but INVISIBLE to scripts ⚠

`deploy.sh` shells out to `node scripts/check-env.mjs` (step 2/6) and
`node scripts/check-catalog.mjs` (step 3/6), and **both `import yaml from
"js-yaml"`** — so the host needs node on `PATH` *and* an installed
`node_modules`. Without them the very first deploy in
[§8.1](#81-by-hand-first--this-proves-the-box-not-the-runner) dies before it does
anything.

> **Do not install a second node.** Audited 2026-08-06: node 24 is *already*
> present via nvm — `~/.nvm/versions/node/v24.16.0` and `v24.19.0`, both run
> fine by absolute path. What is missing is the **wiring**: nvm is sourced by
> nothing (no init lines in `~/.bashrc`, `/etc/profile`, `/etc/profile.d/*`,
> `/etc/bash.bashrc`), so `node` is on `PATH` in **no** shell — not
> non-interactive, not login, not even with a TTY. `npm` fails by absolute path
> too, because its shebang is `#!/usr/bin/env node`.

Symlink the existing binaries instead. This is the version-stable fix that also
works where a shell profile never runs — **cron and systemd**, which is what
[§10.6](#106-model--catalog-health)'s `npm run health:char` needs:

```bash
NV=$HOME/.nvm/versions/node/v24.19.0/bin      # matches .nvmrc (24) and the Dockerfile
sudo ln -sf $NV/node $NV/npm $NV/npx /usr/local/bin/
node --version && npm --version               # must print v24.x from a plain shell
```

Sourcing nvm from `~/.bashrc` instead is NOT equivalent: it fixes interactive
shells only, so the deploy works by hand and the cron jobs stay silently broken.

The workflow path is unaffected either way (`actions/setup-node` + `npm ci` run
on the runner, see [§4.3](#43-self-hosted-runner)).

- [ ] `node --version` prints v24.x from a **non-interactive** shell:
      `ssh <host> 'node --version'`

### 5.2 Age key on the host

- [ ] Append the `AGE-SECRET-KEY-…` line from the password manager to
      `~/.config/sops/age/keys.txt` for the **deploy user** and the **runner user**
      (they may be the same user).
- [ ] `chmod 600 ~/.config/sops/age/keys.txt`
- [ ] Verify it works:
      ```bash
      cd /opt/char && sops -d --input-type dotenv --output-type dotenv .env.staging.enc | head -3
      ```

### 5.3 Repo checkout

```bash
sudo mkdir -p /opt/char && sudo chown $USER /opt/char
# HTTPS, not SSH: the host has no GitHub deploy key, but it DOES have an
# authenticated `gh` whose credential helper is wired into ~/.gitconfig
# (credential.https://github.com.helper=!/usr/bin/gh auth git-credential),
# so HTTPS clones of the private repo just work.
git clone https://github.com/demsters/loob.git /opt/char
cd /opt/char && npm ci        # ⚠ the pre-flight checks need js-yaml — see §5.1
```

npm 11 prints `allow-scripts` warnings and skips postinstall for `sharp`,
`onnxruntime-node` and friends. **Harmless here** — this checkout only runs the
pre-flight checks and cron scripts; the app itself builds its own `node_modules`
inside Docker. Confirm what actually matters instead:

```bash
node scripts/check-env.mjs .env.production.example    # must RUN (errors about blanks are fine)
node scripts/check-catalog.mjs data/char-models.example.yaml
```

- [ ] Cloned **and `npm ci` run**. (The runner uses its own `_work` checkout and
      its own `npm ci`; `/opt/char` is for by-hand deploys and the cron jobs, and
      needs its own `node_modules`.)

### 5.4 The ops directory — outside the runner workdir ⚠

`actions/checkout` **cleans the work tree** on every run, and `.gitignore`d files
are never in a fresh checkout at all. Two things must therefore live outside it:

```bash
mkdir -p ~/char-ops/staging/backups ~/char-ops/production/backups
```

- [ ] `~/char-ops/<env>/backups` — backups + the append-only `deploys.log`
      (passed as `BACKUP_DIR`)
- [ ] `~/char-ops/<env>/char-models.yaml` — the managed model catalog
      (passed as `CATALOG_FILE`). Copy the live catalog there for each env.

`data/char-models.yaml` is gitignored because it holds real credentials. Without
`CATALOG_FILE`, the deploy's reasoning-reserve, structured-output, context-window
and negative-margin checks would all silently skip. They now **hard-fail** instead
when the file is missing and `OPENROUTER_MANAGED_KEY` is set.

> This is a host path, deliberately **not** the env file's `CHAR_MODELS_CONFIG` —
> that one resolves *inside the container*, against the mounted data volume.

---

## 6. Phase 5 — nginx + TLS

### 6.0 There are TWO TLS legs — know which one you're solving

Almost every confusion here comes from treating "SSL" as one thing. Proxied
through Cloudflare, it is two independent hops:

```
Browser  ──TLS #1──>  Cloudflare edge  ──TLS #2──>  your nginx (5.78.204.241)
```

Measured on the box, 2026-08-06:

| Leg | Certificate | Who issues it | Status |
|---|---|---|---|
| **#1** browser → edge | `CN=char.chat`, issuer **Google Trust Services** | Cloudflare **Universal SSL** — automatic + free | ✅ already working, and already covers `staging.char.chat` |
| **#2** edge → origin | `CN=char.chat`, issuer **Let's Encrypt**, expires 2026-10-29 | your certbot (snap, `snap.certbot.renew.timer` active) | ✅ for prod, ❌ **nothing for staging** |

"Use Cloudflare for SSL" **is leg #1, and you already have it** — which is why
`https://staging.char.chat` serves valid TLS today with no origin cert at all.
Everything below is only ever about **leg #2**, which no visitor sees.

⚠ **The gap:** the LE cert's SANs are `char.chat, www.char.chat` — nothing else.
For SNI `staging.char.chat` the origin presents that same cert, i.e. a hostname
mismatch. Verify any time with:

```bash
echo | openssl s_client -connect 5.78.204.241:443 -servername staging.char.chat 2>/dev/null \
  | openssl x509 -noout -subject -ext subjectAltName
```

### 6.1 Why not certbot (for staging)

Cloudflare Access intercepts **every** path on `staging.char.chat`, including
`/.well-known/acme-challenge/`. An HTTP-01 challenge gets 302'd to a login page,
so certbot fails — **and it fails at renewal, 90 days later**, when you have long
forgotten this constraint exists.

Use the **Cloudflare Origin CA** certificate from [§3.4](#34-tls--origin-ca-certificate):
free, valid 15 years, no ACME, no renewal cron, no Access conflict. It is trusted
only by Cloudflare, which is precisely your topology since the origin is
firewalled to Cloudflare IPs anyway ([§3.11](#311-origin-lock-down)).

Two alternatives that *do* work, and why they lose:

| Alternative | Why not |
|---|---|
| Access **bypass** for `/.well-known/acme-challenge/*` | needs a **third** Access application (policies bind to applications — trap #25), leaves a permanently open path, and keeps the 90-day treadmill |
| certbot **DNS-01** (`certbot-dns-cloudflare`) | works behind Access, but adds an API token and a *second* issuance mechanism alongside prod's HTTP-01, and still renews forever |

**Never HTTP-01 behind Access.** Production's existing certbot is fine as-is —
prod has no Access in front of it.

### 6.1a Create + install the Origin CA certificate

**Dashboard:** `char.chat` zone → **SSL/TLS** → **Origin Server** →
**Create Certificate**.

- Leave **"Generate private key and CSR with Cloudflare"** selected
- Private key type: **RSA (2048)**
- Hostnames — all three:
  ```
  char.chat
  *.char.chat
  staging.char.chat
  ```
  ⚠ A wildcard does **not** cover the apex, so `char.chat` must be listed
  separately. Listing it now is what makes [§6.3](#63-migrating-production-onto-the-origin-ca-later)
  a two-line edit later instead of a re-issue.
- Validity: **15 years** · key format **PEM**
- ⚠ **The private key is shown exactly once.** Copy both blocks before leaving.

**Install** (paste each block, then Ctrl-D):

```bash
ssh root@<host> 'mkdir -p /etc/ssl/char.chat && cat > /etc/ssl/char.chat/origin.pem'
ssh root@<host> 'cat > /etc/ssl/char.chat/origin.key && chmod 600 /etc/ssl/char.chat/origin.key'
```

**Verify before wiring nginx** — that the key matches the cert (equal moduli) and
that it really covers the staging hostname:

```bash
openssl x509 -noout -modulus -in /etc/ssl/char.chat/origin.pem | openssl md5
openssl rsa  -noout -modulus -in /etc/ssl/char.chat/origin.key | openssl md5   # must MATCH
openssl x509 -noout -ext subjectAltName -in /etc/ssl/char.chat/origin.pem
```

- [ ] Both files installed, key `600`, moduli match, SAN covers `staging.char.chat`.

### 6.1b Encryption mode — do this LAST ⚠

**SSL/TLS → Overview → Full (strict)**, and **only after
[§6.2](#62-the-staging-server-block)'s server block is live.**

**The mode is ZONE-WIDE.** Flip it before staging has a matching cert and
Cloudflare rejects the origin's mismatched certificate with **526** on
`staging.char.chat`. (Harmless today — Access blocks everything but the Stripe
bypass path — but there is no reason to do it in the wrong order.)

Evidence the zone is currently on plain **Full**, not strict: the bypassed
webhook path reaches the origin and returns 405, which strict mode would have
turned into a 526 given the hostname mismatch above.

Once staging has its Origin CA cert, Full (strict) is safe zone-wide: prod's LE
cert covers both its SANs and is publicly trusted.

- [ ] Order followed: cert installed → nginx block live → **then** Full (strict).

### 6.2 The staging server block

⚠ **Do not copy the `map $http_upgrade` directive.** It belongs in the `http{}`
context **once**, and the prod config already declares it. A second declaration
makes `nginx -t` fail with `duplicate map`.

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name staging.char.chat;

    ssl_certificate     /etc/ssl/char.chat/origin.pem;
    ssl_certificate_key /etc/ssl/char.chat/origin.key;

    # src/app/robots.ts serves allow:"/" unconditionally, so staging must be
    # made un-indexable here. (Access already blocks crawlers; this is belt
    # and braces for the day Access is misconfigured.)
    add_header X-Robots-Tag "noindex, nofollow" always;

    # Chat responses stream; don't buffer, allow long-lived requests.
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 25m;   # >= the app's own 24 MB ceiling

    location / {
        proxy_pass http://127.0.0.1:3001;      # staging port
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $connection_upgrade;
    }
}

server {
    listen 80;
    listen [::]:80;
    server_name staging.char.chat;
    return 301 https://$host$request_uri;
}
```

`Host` and `X-Forwarded-Proto` are load-bearing: auth checks the request origin
against `BETTER_AUTH_TRUSTED_ORIGINS`, and production cookies are `Secure`, so
the app must see the request as `https://staging.char.chat`.

Keep `client_max_body_size` at or above the app's cap
(`MAX_REQUEST_BODY_CONFIG = "24mb"` in `src/lib/chat-import/limits.ts`) — if nginx
rejects first, you mask the app's own, better error.

```bash
sudo nginx -t && sudo systemctl reload nginx
```

- [ ] `nginx -t` passes and nginx reloaded.

### 6.3 Migrating production onto the Origin CA (later)

Because the §6.1a certificate already lists `char.chat`, moving prod off certbot
is a **two-line edit**, not a re-issue:

```nginx
# /etc/nginx/conf.d/char.chat.conf
ssl_certificate     /etc/ssl/char.chat/origin.pem;   # was /etc/letsencrypt/live/char.chat/fullchain.pem
ssl_certificate_key /etc/ssl/char.chat/origin.key;   # was …/privkey.pem
```
```bash
sudo nginx -t && sudo systemctl reload nginx
```

Rollback is the same edit reversed, so the risk is genuinely low. Two ways to
time it:

- **At the swap (recommended).** The new instance's nginx points at the Origin CA
  from the start — one config, no certbot, nothing to migrate.
- **Any time before.** The edit above works today and retires the 90-day renewal
  cycle immediately.

> ### ⚠ Two prerequisites before prod depends on it
> 1. **Finish [§3.11](#311-origin-lock-down)'s origin lock-down** (443/80 → Cloudflare
>    IPs only). An Origin CA cert is trusted *only* by Cloudflare; locking the
>    origin makes that a property rather than a gap.
> 2. **Keep certbot installed and its timer running** until you are confident.
>    It is the escape hatch: if you ever grey-cloud the DNS during an incident,
>    traffic hits the origin directly and an Origin-CA-only box serves an
>    **untrusted certificate to every visitor** — a full outage at the worst
>    possible moment. With LE still renewing, recovery is those same two lines in
>    reverse.
>
> Do **not** delete `/etc/letsencrypt` either way. It costs nothing and buys the
> fallback.

---

## 7. Phase 6 — The staging env file

```bash
npm run env:edit -- .env.staging.enc
```

`check:env` currently reports **2 errors** (the two `CHANGE_ME` domains) and 10
warnings. For full parity, fill everything below.

### 7.1 Required — the deploy aborts without these

| Var | Value |
|---|---|
| `CHAR_ENV` | `staging` (already set) |
| `COMPOSE_PROJECT_NAME` | `char-staging` (already set) |
| `CHAR_CONTAINER_PREFIX` | `char-staging` (already set) |
| `CHAR_HTTP_PORT` | `3001` (already set) |
| `POSTGRES_PASSWORD` | pre-generated, URL-safe hex — leave as is |
| `BETTER_AUTH_SECRET` | pre-generated — leave as is |
| `CHAR_SECRETS_KEY` | pre-generated — leave as is, and **never change it later** |
| `BETTER_AUTH_URL` | `https://staging.char.chat` ⚠ currently `CHANGE_ME` |
| `BETTER_AUTH_TRUSTED_ORIGINS` | `https://staging.char.chat` ⚠ currently `CHANGE_ME` |

### 7.2 Build-time — must be correct **before** the first build ⚠

These 12 are inlined into the client bundle by the Dockerfile. Adding one later
means a **rebuild**, not a restart.

```
NEXT_PUBLIC_TURNSTILE_SITE_KEY            NEXT_PUBLIC_SENTRY_DSN
NEXT_PUBLIC_DISCORD_AUTH_ENABLED          NEXT_PUBLIC_DISCORD_INVITE_URL
NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS   NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION
NEXT_PUBLIC_POSTHOG_KEY                   NEXT_PUBLIC_POSTHOG_HOST
NEXT_PUBLIC_SOCIAL_X_URL                  NEXT_PUBLIC_SOCIAL_REDDIT_URL
NEXT_PUBLIC_SOCIAL_GITHUB_URL             NEXT_PUBLIC_FORCE_CAPTCHA
```

- [ ] `npm run check:nextpublic` — verifies each is wired
      example ↔ Dockerfile ARG ↔ compose build arg.

### 7.3a What is ISOLATED vs SHARED between staging and prod ⚠

The two stacks share one host, one docker daemon, and several external accounts.
Some of that is isolated **by construction** and needs no thought; the rest is
isolated **only if you configure it**, and the failure mode is quiet in every
case. Audited 2026-08-06.

**Isolated automatically — nothing to do:**

| Thing | How |
|---|---|
| Postgres data | volumes are namespaced by `COMPOSE_PROJECT_NAME`: `char-staging_char-pgdata` vs `char_char-pgdata` |
| App data (`/app/data`) | `char-staging_char-data` vs `char_char-data` |
| Containers / published port | `CHAR_CONTAINER_PREFIX`, `CHAR_HTTP_PORT` 3001 vs 3000 |
| Image tags + rollback alias | `char-app:<env>-<sha>` / `:<env>-previous` |
| Backups + `deploys.log` | `BACKUP_DIR` = `~/char-ops/<env>/backups` |
| Managed catalog | `CATALOG_FILE` = `~/char-ops/<env>/char-models.yaml` |

> ⚠ `COMPOSE_PROJECT_NAME` is what makes the volume split real. Editing it points
> the stack at a **new, empty** volume — which looks exactly like data loss.

**Isolated ONLY if you configure it — these are the ones that bite:**

| Service | Shared? | What makes it safe |
|---|---|---|
| **GlitchTip** | **ONE instance**, dashboard on `127.0.0.1:8001` (measured 2026-08-07 — NOT 8000, that's legacy sillytavern; loopback-only, reach it via `ssh -L 8001:127.0.0.1:8001` → http://localhost:8001) — staging gets no copy of its own | a **separate GlitchTip PROJECT** → its own `SENTRY_DSN`. Without it, staging errors land in prod's inbox. ⚠ `NEXT_PUBLIC_SENTRY_DSN` is **build-time** — wrong value = rebuild. (`GLITCHTIP_HOST_PORT` staying prod-only is CORRECT: it configures the GlitchTip stack, which prod launches.) |
| **Discord ops webhook** | same channel for both by default | `disk-alarm.sh` reports `$(hostname)` — and **both stacks are on the same host**, so the hostname disambiguates nothing. Use a separate webhook/channel for staging, or add `CHAR_ENV` to the message. |
| **restic / B2** | one repo if you let it | give each env its OWN repository path (`b2:char-backups:staging` vs `…:prod`). `offsite-backup.sh` tags everything `--tag char` with no env, and `restic forget --tag char --keep-daily 7 --prune` would then prune ACROSS environments — staging's churn evicting prod's snapshots. |
| **R2** | separate bucket | `char-images-staging`, done — a shared bucket turns a staging mistake into a prod incident |
| **Stripe** | separate by key | test keys only; `check:env` hard-errors on `sk_live_` under `CHAR_ENV=staging` |
| **Resend** | separate subdomain | `mail-staging.char.chat` so staging bounces never touch prod's deliverability ([§7.4](#74-email-resend--verification-on)) |
| **Discord OAuth** | separate application | redirect URIs are a fixed allowlist ([§7.5](#75-discord--two-independent-features-six-vars)) |
| **Cloudflare zone** | ONE zone | WAF custom rules are **zone-wide by default** ([§3.8](#38-the-age-verification-geo-block-waf-custom-rule--gates-the-first-public-prod-deploy)), and so is the SSL mode ([§6.1b](#61b-encryption-mode--do-this-last-)) |

### 7.3 Full-parity services

| Var(s) | Notes |
|---|---|
| `CHAR_TRUST_PROXY_HOPS` | **`2`** for orange-clouded. Re-derive it — see [§9.4](#94-the-edge) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | **test mode only** — see [§7.6](#76-stripe-on-staging--test-mode-and-the-cli) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | set **both or neither**; site key is build-time, secret is runtime |
| `CHAR_R2_*` (4 vars) | the staging bucket from [§3.6](#36-r2-bucket--separate-from-prod) |
| `RESEND_API_KEY`, `EMAIL_FROM` | see [§7.4](#74-email-resend--verification-on) — **required**, since verification is on |
| `REQUIRE_EMAIL_VERIFICATION` + `NEXT_PUBLIC_` twin | both **`1`**; must match, and the `NEXT_PUBLIC_` one is build-time |
| Discord (6 vars) | see [§7.5](#75-discord--two-independent-features-six-vars) |
| `SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN` | a **separate GlitchTip project**, or staging errors pollute prod |
| `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN` | from [§3.7](#37-cache-purge-token) |
| `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, `B2_ACCOUNT_ID`, `B2_ACCOUNT_KEY` | see [§10.2](#102-off-host-backups) |
| `DISCORD_OPS_WEBHOOK_URL` | same webhook as the GitHub secret |
| `CHAR_GALLERY` | `on` if you want `/gallery` exercised — its launch default is off |
| `CHAR_RECONCILE_*` (4 vars) | ⚠ **currently prod-only** — see below |

⚠ **Known parity gap.** `npm run config:diff` shows these exist only in
`.env.production.enc`: `CHAR_RECONCILE_{INTERVAL_MS,GRACE_MIN,ABANDON_MIN,LIMIT}`,
`CHAR_DEFAULT_{MODEL,SOURCE,TEMPERATURE,MAX_TOKENS}`, `CHAR_MAX_CONTEXT_TOKENS`,
`CHAR_MODELS_{CONFIG,RELOAD_TTL_MS}`, `SENTRY_DSN`, `GLITCHTIP_HOST_PORT`.

If staging is to prove prod, close every one of those that is not deliberately
environment-specific. The reconcile ones matter most — without them staging never
exercises the wallet-settle sweep.

### 7.4 Email (Resend) — verification ON

Staging runs with `REQUIRE_EMAIL_VERIFICATION=1` so the real signup flow is
exercised end to end. That makes Resend **mandatory**, not optional.

#### There is no fake option

`check-env.mjs:395` makes `CHAR_FAKE_EMAIL_LOG` a **hard error, unconditionally** —
it is not gated on `CHAR_ENV`, so it fails staging exactly as it fails prod. That
sink is CI-only (the nightly workflow uses it). Staging gets real Resend or no
email at all.

#### What the three check:env rules force

```
check-env.mjs:130  REQUIRE_EMAIL_VERIFICATION must EQUAL its NEXT_PUBLIC_ twin
check-env.mjs:133  REQUIRE_EMAIL_VERIFICATION=1 + blank RESEND_API_KEY  → ERROR
check-env.mjs:137  RESEND_API_KEY set + blank EMAIL_FROM                → ERROR
```

#### Setup — use a SUBDOMAIN, not the prod domain ⚠

Verify `mail-staging.char.chat` as its own domain entry in Resend (same account,
its own API key). Sending staging test traffic from the domain prod sends from
puts **prod's deliverability reputation** behind your test bounces and spam
complaints. A subdomain isolates that at zero cost.

- [ ] Resend → Domains → Add `mail-staging.char.chat`
- [ ] Add the SPF/DKIM/DMARC records it gives you to Cloudflare DNS
      (**grey-clouded** — DNS-only; these are TXT/CNAME records, not proxied traffic)
- [ ] Wait for verification (minutes to an hour)
- [ ] Create a staging-only API key

```
RESEND_API_KEY=re_…
EMAIL_FROM=Char Staging <noreply@mail-staging.char.chat>
REQUIRE_EMAIL_VERIFICATION=1
NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=1
```

#### The six emails you can now test

`src/lib/email/templates.ts` — all six should be exercised in [§9.6](#96-functional-parity-pass):

| Email | Triggered by |
|---|---|
| Email verification | signup (`sendOnSignUp`), and re-mailed if an unverified user signs in (`sendOnSignIn`) |
| Password reset | forgot-password |
| 2FA OTP | the email-code 2FA path |
| Top-up receipt | a Stripe test-mode top-up |
| Low-balance notice | wallet crossing the threshold |
| **Priority content report** | a report on a public target — the **24 h SLA** admin alert |

The priority report is the one worth deliberately triggering: it is a compliance
path, and without email it would ship unproven.

> **2FA is not blocked by email.** `auth.ts:331` configures `twoFactor` with TOTP
> as well as email OTP, so you can always enrol an admin with an authenticator
> app. Useful to know if Resend verification is still pending when you reach
> [§9.5](#95-first-user--admin--two-traps).

Verification behaviour worth knowing: the link expires in **1 hour**, and
`autoSignInAfterVerification` logs the user in the moment they click it.

### 7.5 Discord — two independent features, six vars

`DISCORD_*` covers **three unrelated things**. Wiring one does not wire another,
and it is easy to assume the login button appearing means the community surfaces
work (it does not).

| Feature | Vars | Timing |
|---|---|---|
| **A. Social login** | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `NEXT_PUBLIC_DISCORD_AUTH_ENABLED` | secret runtime, flag **build-time** |
| **B. Community funnel** | `NEXT_PUBLIC_DISCORD_INVITE_URL`, `DISCORD_GUILD_ID`, `NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS` | invite + cooldown **build-time**, guild id runtime |
| **C. Ops alerting** | `DISCORD_OPS_WEBHOOK_URL` | runtime — unrelated to A and B, see [§10.1](#101-set-the-ops-webhook-first) |

#### A. Social login — a SEPARATE Discord application

Do not reuse prod's app; its redirect URI is a fixed allowlist and staging needs
its own entry.

- [ ] https://discord.com/developers/applications → **New Application**
      (e.g. "Char Staging")
- [ ] OAuth2 → Redirects → add **exactly**:
      `https://staging.char.chat/api/auth/callback/discord`
- [ ] Copy Client ID + Client Secret

```
DISCORD_CLIENT_ID=…
DISCORD_CLIENT_SECRET=…
NEXT_PUBLIC_DISCORD_AUTH_ENABLED=1     # BUILD-TIME; set only when both above are filled
```

> **Account linking is automatic and trusted.** `auth.ts:128` enables
> `accountLinking` with `trustedProviders: ["discord"]` — a user who signed up
> with email/password can later "Continue with Discord" on the same address and
> get **linked** rather than hitting an "account exists" wall. This is safe
> because Discord verifies emails. Worth testing explicitly on staging: sign up
> with email, then sign in with Discord on the same address, and confirm you land
> in the *same* account rather than a duplicate.

#### B. Community funnel — invite URL + guild id

`NEXT_PUBLIC_DISCORD_INVITE_URL` is **build-time** and is the on/off switch for
**every** Discord community surface: nav, footer, first-visit modal, contextual
nudges, the Discover online-count strip, Settings → Community, and the welcome
email. Blank means they all self-hide — no dead buttons.

- [ ] Discord → your server → Invite People → Edit invite link →
      **Expire: Never**, **Max uses: No limit**
- [ ] Validate it before shipping:
      ```bash
      npm run discord:activate https://discord.gg/<code>
      ```
- [ ] Server Settings → Widget → **Enable Server Widget** (required for the
      online-count strip's server-side `widget.json` fetch)
- [ ] Copy the **guild id** (Server Settings → Widget, or right-click the server
      with Developer Mode on)

```
NEXT_PUBLIC_DISCORD_INVITE_URL=https://discord.gg/<code>   # BUILD-TIME
DISCORD_GUILD_ID=…                                          # RUNTIME
NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS=3                   # BUILD-TIME, defaults to 3
```

⚠ **`DISCORD_GUILD_ID` is a known parity gap** — it is absent from
`.env.staging.enc` entirely. Without it the online-count strip never fetches.
The strip also hides itself below **20 members online** or on any fetch failure,
so on a quiet staging server it will be invisible even when correctly configured
— do not read that as broken.

- [ ] Decide: separate staging Discord server, or point staging at the same
      server as prod? Same server is fine (the invite is just a link) and saves
      standing one up; a separate one keeps test traffic out of your real
      community.

#### C. Ops webhook

Different thing entirely — a channel webhook, not an OAuth app. Covered in
[§10.1](#101-set-the-ops-webhook-first). It goes in **both** the env file (for
cron jobs) and the GitHub repo secrets (for workflows).

### 7.6 Stripe on staging — test mode, and the CLI

**Test mode only.** `check-env.mjs:50` hard-errors on a live key under
`CHAR_ENV=staging`: *"a paste mistake here moves real money."* Keep it.

The reasoning, since "but I want to test real payments" is a fair instinct:
staging proves the **code path**, and test mode exercises byte-identical code. A
real charge only proves the **Stripe account** configuration — a production
concern, best tested on prod with a small real top-up you then refund. Running
live keys against a database you will repeatedly wipe and restore from prod
backups is how test events end up entangled with real ledger rows.

⚠ **Known hole:** that guard matches `/^sk_live_/` only, so a **restricted** live
key (`rk_live_…`) passes silently — and Stripe's current best practice recommends
`rk_` over `sk_`. Line 168's prod-side `sk_test_` warning has the mirror-image
hole. Fix both before putting any key here.

#### The CLI works because of the §3.3 bypass

```bash
stripe listen --forward-to https://staging.char.chat/api/billing/webhook/stripe
```

Without the Bypass application, Access would 302 every forwarded event to a login
page and the CLI would report delivery failures with no explanation. This is the
main day-to-day payoff of §3.3 — the prod webhook is the other half.

Alternative when you would rather not go through the edge: run the CLI **on the
host** and forward to `localhost:3001`.

- [ ] Use a Stripe **sandbox**, not the live account's test mode, so test data
      stays isolated
- [ ] Set `STRIPE_WEBHOOK_SECRET` from `stripe listen --print-secret` when using
      the CLI (it differs from a Dashboard endpoint's secret)
- [ ] ⚠ **Named `tok_`/`pm_card_` tokens only — never post a raw card number**,
      even a test one: Stripe blocks it *and* emails the account owner an advisory
- [ ] `radar.early_fraud_warning.created` cannot be `stripe trigger`ed — use
      `stripe charges create -d source=tok_createIssuerFraudRecord`

Full live-fire recipe: `docs/architecture/billing-reserve-and-reasoning.md` §7.

### 7.7 Validate

```bash
npm run config:diff                                       # names only, no values
sops -d --input-type dotenv --output-type dotenv .env.staging.enc > /tmp/s.env
chmod 600 /tmp/s.env && node scripts/check-env.mjs /tmp/s.env; rm -f /tmp/s.env
```

- [ ] `check:env` reports **0 errors**.
- [ ] Committed: `git add .env.staging.enc && git commit && git push`

---

## 8. Phase 7 — First deploy

### 8.1 By hand first — this proves the box, not the runner

```bash
cd /opt/char && git pull
BACKUP_DIR=$HOME/char-ops/staging/backups \
CATALOG_FILE=$HOME/char-ops/staging/char-models.yaml \
  ./scripts/deploy.sh .env.staging.enc
```

`deploy.sh` runs one ordered, gated sequence. Any failure aborts **before**
anything is deployed:

| Step | What | On failure |
|---|---|---|
| 1/6 | decrypt env (sops → transient tempfile, removed on exit) | abort |
| 2/6 | `check:env` | abort |
| 3/6 | `check:catalog` — reasoning reserves, structured output, context windows, margins | abort |
| 4/6 | **pre-migration backup — unconditional, no skip flag** | abort |
| 5/6 | build + migrate (one-shot service) + start | abort; app never starts if migration fails |
| 6/6 | health gate — poll the container healthcheck for ~2 min | abort + dump logs |

There is deliberately **no `--no-backup` escape hatch**. A backup failure aborting
the deploy is the correct behaviour when the safety net is broken.

On the first deploy, step 4 prints `char-staging-postgres is not running — first
deploy, nothing to back up yet`. Expected.

- [ ] Deploy completed and reported healthy.

### 8.2 Then the real pipeline

```bash
git push origin main:staging      # force-push is fine; it's a pointer, not a merge station
```

`staging` is a **deploy pointer**. Pushing any branch to it means "run this on the
staging host now". The workflow gates on CI-lite (tsc, lint, route-guard) on a
GitHub-hosted runner, then deploys on your self-hosted one via the same
`deploy.sh`.

- [ ] `gh run list -R demsters/loob` shows `Deploy staging` green.

### 8.3 Branch model, for reference

| Branch | CI | Deploy |
|---|---|---|
| feature branches / PRs | full CI | never |
| `main` | full CI on every push | **manual** to prod |
| `staging` | CI-lite | **automatic** to staging |

---

## 9. Phase 8 — Verification & smoke tests

### 9.1 Containers and database

```bash
docker ps --filter name=char-staging
docker compose --env-file /tmp/s.env -f docker-compose.prod.yml -p char-staging exec postgres \
  psql -U char -d char -c '\dt'      # lists user/session/account/verification + app tables
```

- [ ] Both containers up, postgres healthy, auth tables present.

### 9.2 Origin

```bash
curl -sI http://127.0.0.1:3001 | head -1        # 200 or a redirect — NOT 502/500
curl -s  http://127.0.0.1:3001/api/health       # {"status":"ok","db":true, "version":"<sha>"}
```

- [ ] `/api/health` reports the SHA you just deployed.

This bypasses Cloudflare entirely, so it says nothing about the edge — that's §9.4.

### 9.3 Through the edge

- [ ] `https://staging.char.chat` prompts for **Cloudflare Access**, then loads.
- [ ] The Stripe webhook path does **not** prompt (bypass policy works):
      `curl -sI https://staging.char.chat/api/billing/webhook/stripe` → not a 302 to Access.

### 9.4 The edge

```bash
npm run verify:edge -- --url https://staging.char.chat
```

Run it **on the server** (or pass `--hops`) to get a verdict on the hop count —
only the server knows what the app is actually running with. It probes the live
topology, feeds the resulting `X-Forwarded-For` chain into the **real**
`clientIp()`, and asserts it returns the visitor rather than Cloudflare's edge.

- [ ] Cloudflare proxying detected, `CHAR_TRUST_PROXY_HOPS` matches, `clientIp()`
      resolves the visitor.

It cannot prove the geo-block works — that needs a request from a blocked
jurisdiction. The VPN-free recipe (temporarily match your own IP) is
`cloudflare.md` task 3.

### 9.5 First user = admin ⚠ two traps

The **first account to register** becomes the instance admin.

- [ ] Register yourself at `https://staging.char.chat/signup`.
- [ ] **Enrol 2FA immediately.** `requireAdmin`/`withAdmin` enforce 2FA
      enrolment, so an admin who has not enrolled is **locked out of `/admin`**.

With Turnstile on, signup cannot be scripted with curl — it needs a real browser
session, which you have through Access.

### 9.6 Functional parity pass

Walk the surfaces that only exist when their integration is wired:

- [ ] Sign-up → **verification email arrives** and the link signs you straight in
      (`autoSignInAfterVerification`); it expires after 1 hour
- [ ] Forgot-password email arrives
- [ ] A content report on a public target fires the **priority report** email to
      the admin address (the 24 h SLA path — deliberately trigger this one)
- [ ] "Continue with Discord" works (OAuth redirect URI)
- [ ] **Account linking**: sign up with email/password, then "Continue with
      Discord" on the *same* address → lands in the SAME account, not a duplicate
      (`auth.ts:128`, `trustedProviders: ["discord"]`)
- [ ] Discord community surfaces render (nav / footer / Settings → Community) —
      they self-hide entirely if `NEXT_PUBLIC_DISCORD_INVITE_URL` was blank at
      **build** time
- [ ] A chat turn completes and is metered (managed inference + wallet)
- [ ] Image generation writes and reads back (R2)
- [ ] A Stripe **test-mode** top-up credits the wallet (webhook + bypass policy)
- [ ] An error appears in the staging GlitchTip project

### 9.7 Money integrity

```bash
npm run billing:integrity     # wallet.balance_micro == SUM(wallet_ledger), every wallet
npm run billing:reconcile     # unsettled reserves; idempotent
npm run health:char           # probes every managed backend down the REAL path
```

- [ ] All three clean.

---

## 10. Phase 9 — Monitoring, cron, and alerting

### 10.1 Set the ops webhook first

Everything below routes failures through `scripts/notify-discord.sh`, which is a
**deliberate no-op when `DISCORD_OPS_WEBHOOK_URL` is unset**. Until you set it,
every alarm here is silent.

- [ ] Set as a **repo secret** (workflows) *and* in **both env files** (cron jobs).
- [ ] Test it: `DISCORD_OPS_WEBHOOK_URL=… ./scripts/notify-discord.sh "test"`

### 10.2 Off-host backups

Local backups die with the host disk. That is the whole point of this step.

One-time:

- [ ] `restic` installed (done in §5.1)
- [ ] B2 bucket + a **bucket-scoped** application key created
- [ ] `RESTIC_PASSWORD` generated (`openssl rand -hex 32`) and stored **in the
      password manager** — losing it makes every offsite snapshot unreadable
- [ ] `RESTIC_*` / `B2_*` filled into the encrypted env files

Cron — **installed for staging 2026-08-08** (root's crontab; `crontab -l` is the
truth). ⚠ Two traps make the naive lines fail, both hit for real during wiring:

1. **`sops exec-env` cannot read `*.enc`** — it infers the store format from the
   file EXTENSION and has no `--input-type` flag, so `.enc` dies with
   `Could not unmarshal input data`. Fix: a symlink whose name ends in `.env`
   (`ln -s /opt/char/.env.staging.enc /root/char-ops/staging.env`) — kept outside
   the repo so `/opt/char` stays git-clean. (Trap #32.)
2. **`BACKUP_DIR` must point at the RUNNER's dir** — auto-deploy archives land
   under `/home/runner/char-ops/staging/backups` (the deploying user's `$HOME`),
   while root's staging dir holds only `deploys.log`. A root cron with the
   default would back up an empty directory and report success. (Trap #31.)

```cron
17 4 * * *   cd /opt/char && sops exec-env /root/char-ops/staging.env 'env BACKUP_DIR=/home/runner/char-ops/staging/backups ./scripts/offsite-backup.sh' >> /root/char-ops/staging/offsite.log 2>&1
*/30 * * * * cd /opt/char && sops exec-env /root/char-ops/staging.env './scripts/disk-alarm.sh' >> /root/char-ops/staging/disk-alarm.log 2>&1
```

The disk-alarm log doubles as a **cron heartbeat**: 48 `disk ok` lines/day
proves cron itself runs. Prod's offsite line stays uninstalled until
`.env.production.enc` is real (§11.1) and gets its own `RESTIC_*`/`B2_*` vars
(fresh `RESTIC_PASSWORD`, repo path `b2:char-backups:prod`).

`offsite-backup.sh` pushes archives to restic with keep-daily 7 / weekly 4 /
monthly 6 and a 1% read-data integrity check. `disk-alarm.sh` is the pre-Grafana
tripwire (default threshold 85%).

### 10.3 Nightly local backup

The pre-deploy backup covers only the deploy window. Add a nightly one.

⚠ `backups.md`'s suggested cron line hardcodes the **laptop** path
`/Users/navid/typescript/loob`. On the server it is `/opt/char` — and each env
needs its own `PG_CONTAINER` + `BACKUP_DIR` (see the §10.2 traps). Installed
2026-08-08:

```cron
30 3 * * * cd /opt/char && PG_CONTAINER=char-staging-postgres BACKUP_DIR=/home/runner/char-ops/staging/backups ./scripts/backup.sh --tag nightly-staging >> /root/char-ops/staging/backup.log 2>&1
40 3 * * * cd /opt/char && BACKUP_DIR=/root/char-ops/production/backups ./scripts/backup.sh --tag nightly-production >> /root/char-ops/production/backup.log 2>&1
```

- [x] Added, with the server path — both envs (prod's needs no env file; pg_dump
      + docker only).

### 10.4 The restore drill ⚠ highest value hour in this document

**A backup you have never restored is a hypothesis, not a backup.**

```bash
scripts/restore.sh <archive.tar.gz> /tmp/char-restore-check char_restore_check
```

`restore.sh` refuses the production database name as a target — it only ever
restores to a scratch DB. Then verify per `backups.md`: compare row counts per
table, and check the avatar blobs specifically (`character_avatar`,
`persona.avatar_blob`) since those are what prove images survived.

- [ ] Done once now.
- [ ] Also drill the restic path once: `restic restore latest --target /tmp/restore-drill`

### 10.5 External uptime monitoring ⚠ the biggest gap

**Every alarm above runs on the host. If the box dies, they die with it and
nothing tells you.**

- [ ] Add a free external pinger (UptimeRobot, Better Stack) on
      `https://char.chat/api/health`. Five minutes of work; it is the only thing
      that survives the host being gone.

### 10.6 Model + catalog health

```cron
*/5 * * * * cd /opt/char && npm run health:char >> /var/log/char-health.log 2>&1
```

Writes `data/char-health.json`, which the admin dashboard reads — so the status
page stays fresh without anyone clicking.

### 10.7 Stack registry

```bash
scripts/stack.sh list                    # every compose stack on this host
scripts/stack.sh ps|logs|up|down|backup <stack>
```

Stacks: `app` (deploys **only** via the gated `deploy.sh` — `stack.sh` refuses
`up`/`down` on it), `langfuse`, `glitchtip`.

### 10.8 What is still NOT covered — honestly

- **No cert expiry alarm.** Moot for staging (15-year Origin CA); prod's Let's
  Encrypt needs one.
- **No log rotation or retention policy.**
- **No metrics/dashboards.** `disk-alarm.sh` describes itself as "the pre-Grafana
  tripwire". A Prometheus/Grafana stack would join as one more `stack.sh` case
  with zero changes to the deploy pipeline.

---

## 11. Phase 10 — Catching production up

> ### ⛔ SUPERSEDED 2026-08-06 — prod is **replaced**, not upgraded
> The [server audit](../audits/prod-server-audit-2026-08-06.md) settled a different plan:
> leave prod running untouched, build the new instance through staging, and swap.
> **Do not execute §11.2 or §11.3 as written** — there is no 871-commit in-place
> upgrade to rehearse, and the new database is migrated from zero rather than
> restored from prod's dump.
>
> What survives from this section:
> - **§11.1 still applies in spirit** — whatever env file becomes the new prod
>   must be the real one, not the localhost template. (Confirmed still a template
>   on 2026-08-06.)
> - **§11.4's Stripe event subscriptions still apply**, unchanged.
>
> What replaces §11.2/§11.3: the cutover in the audit's §6 — migrate a fresh
> database from zero, carry `user` + `account` across with
> `scripts/carry-credentials.sh`, import **before anyone registers**, re-enrol
> both admins' 2FA, stop `sillytavern` + `loob-st`, repoint nginx. Rehearse the
> carry on staging first; that is the whole cutover risk.
>
> The rest of this section is kept for context and for the day a genuine
> in-place upgrade is needed again.

Production is far behind `main`. Do **not** skip to this until staging is green.

### 11.1 Fix `.env.production.enc` ⚠ before anything else

It is currently a **localhost template**, not the real prod config:

```
BETTER_AUTH_URL=http://localhost:3000
```

Deploying prod from it would supply a different `CHAR_SECRETS_KEY` and
`POSTGRES_PASSWORD`. Per [§2.1](#21-the-three-unrecoverable-secrets) that makes
**every stored BYOK key and every managed catalog credential undecryptable** —
platform-wide, instantly, and unrecoverable from backup.

- [ ] `scp` the host's real `.env.production` down
- [ ] `npm run env:edit -- .env.production.enc`, paste the real contents
- [ ] Add `CHAR_HTTP_PORT=3000` explicitly — `check:env` now requires it
- [ ] `npm run config:diff` to confirm the two files agree by name
- [ ] Commit and push

### 11.2 Rehearse the migration backlog

This is what staging is *for*.

- [ ] Restore the latest **prod** backup into staging's database
- [ ] `git push origin main:staging`
- [ ] Watch the migrate service run the whole backlog against prod-shaped data

⚠ Staging then holds real user data (PII) and must stay as locked down as prod.
Access already covers that.

### 11.3 Deploy production

```bash
gh workflow run deploy-prod.yml -R demsters/loob
```

Or on the host:

```bash
BACKUP_DIR=$HOME/char-ops/production/backups \
CATALOG_FILE=$HOME/char-ops/production/char-models.yaml \
  ./scripts/deploy.sh .env.production.enc
```

- [ ] Deployed; `/api/health` shows the new SHA.

### 11.4 The operator backlog — shipped code that stays dead until you click

`docs/operations/operator-backlog.md` is the index. Two entries are handlers that
already exist in the codebase and do **nothing** until subscribed in the Stripe
Dashboard — add them to the existing endpoint, **do not create a second one**
(the signing secret must stay the same):

- [ ] `radar.early_fraud_warning.created` — the auto-refund handler
- [ ] `checkout.session.async_payment_succeeded` — **without it a bank-debit
      payer is never credited**
- [ ] `checkout.session.async_payment_failed`, `checkout.session.expired`
- [ ] Add all of them to the staging **test-mode** endpoint too — otherwise
      staging cannot prove the path works, which defeats the parity decision.

---

## 12. Ongoing operations

| Cadence | Task |
|---|---|
| **Every deploy** | automatic: pre-migration backup, `check:env`, `check:catalog`, health gate |
| **Every 5 min** | `billing:reconcile` (in-process), `health:char` (cron) |
| **Every 30 min** | `disk-alarm.sh` |
| **Daily** | `billing:integrity` (in-process by default), local backup, offsite restic push |
| **Nightly (CI)** | billing e2e + security gates (`nightly.yml`, 07:00 UTC) |
| **Quarterly** | **restore drill** — scratch-restore + verify row counts and avatar blobs |
| **Quarterly** | re-run `verify:edge` after any Cloudflare change |
| **On any secret leak** | rotate **at the provider**, not by re-encrypting |

**Normal release flow:**

```bash
# 1. develop on a branch, PR to main → full CI
# 2. land on main → full CI, no deploy
git push origin main:staging          # 3. exercise it on staging
gh workflow run deploy-prod.yml       # 4. ship prod deliberately
```

---

## 13. Rollback

Rollback drives `docker compose` directly (`deploy.sh` only rolls *forward*), so
decrypt the env transiently first:

```bash
sops -d --input-type dotenv --output-type dotenv .env.production.enc > /tmp/char-env
chmod 600 /tmp/char-env       # rm it when done
```

### 13.1 App-only rollback (bad code, schema fine — the common case)

```bash
GIT_SHA=previous docker compose --env-file /tmp/char-env \
  -f docker-compose.prod.yml up -d --no-build char
```

Image tags are **env-scoped**: `char-app:<env>-<sha>`, plus the alias
`char-app:<env>-previous` that `deploy.sh` stamps on the running image before
every build. The `<env>` half comes from `CHAR_ENV` in the env file you pass, so
the same command rolls back staging or prod depending on `--env-file` — and
staging can never hand prod its image.

`deploy.sh` keeps the last 5 SHA tags **per environment**
(`docker images char-app`); any of those works as `GIT_SHA=<sha>`.

Verify: `curl .../api/health` shows the expected `version`.

### 13.2 Schema rollback too (the migration was the problem)

```bash
ls -1t ~/char-ops/production/backups/char-backup-*-pre-deploy-production-*.tar.gz | head -1
# scratch-verify FIRST, then restore:
./scripts/restore.sh <that-archive> /tmp/char-restore char_restore
GIT_SHA=<pre-deploy-sha> docker compose --env-file /tmp/char-env \
  -f docker-compose.prod.yml up -d --no-build char
```

The pre-deploy SHA is in the archive name. `deploys.log` in `BACKUP_DIR` is the
append-only history of what went out when.

---

## 14. The trap index

Every one of these fails **silently** — no error, no alert, just wrong behaviour.

| # | Trap | Symptom | Guard |
|---|---|---|---|
| 1 | **`CHAR_SECRETS_KEY` changed** | all BYOK + catalog credentials undecryptable; backups don't help | password manager + §11.1 |
| 2 | **Access blocks machine callers** | Stripe records delivery failures with no explanation | bypass policy §3.3 |
| 3 | **certbot HTTP-01 behind Access** | cert renewal fails 90 days later | Origin CA §6.1 |
| 4 | **`CHAR_TRUST_PROXY_HOPS` wrong** | too low: every visitor shares one rate-limit bucket. too high: trusts a client header | `verify:edge` §9.4 |
| 5 | **WAF rule scoped to prod host** | staging completely ungated | §3.8 |
| 21 | **Geo-block missing the Stripe webhook exclusion** | US-egress webhook dropped: no credit applied, no error the user sees — and it is a SECOND mechanism on the same path as the Access bypass | §3.8 |
| 22 | **Stale US state list in the geo rule** | legally exposed; the list goes stale in months | quarterly re-check §3.8 |
| 23 | **Counting CSAM Scanning as coverage** | it only sees CACHED bytes — private `/img/[hash]` is never scanned | §3.9 |
| 24 | **Zone left uncategorized** | DNS/parental filters and 1.1.1.1 for Families don't block an 18+ site they don't know is 18+ | §3.10 |
| 25 | **Access Bypass on a multi-destination app** | opens EVERY destination, incl. the bare hostname — Bypass is evaluated before Allow. Measured, not theoretical | second app §3.3 |
| 26 | **Bypass policy created as Allow** | wizard defaults to Allow; the path still 302s but the redirect carries the new app's ID, so routing looks right | check the action §3.3 |
| 27 | **New subdomain inherits nginx's default server** | `staging.char.chat` served PRODUCTION from the moment the DNS record existed | nginx block §6 |
| 28 | **`rk_live_` Stripe key on staging** | `check-env.mjs:50` matches `sk_live_` only, and Stripe now recommends `rk_` — best practice defeats the guard | open, §0.1 |
| 29 | **node installed but on no `PATH`** | nvm node 24 exists yet nvm is sourced by nothing, so `node` resolves in NO shell and `npm`'s `env node` shebang fails — a by-hand `deploy.sh` dies at step 2/6, and `health:char` cron would too. "node is installed" is true and irrelevant; symlink into `/usr/local/bin` | §5.1 + §5.3 |
| 30 | **Carried-over `twoFactorEnabled` with no `twoFactor` row** | at cutover: Better Auth demands a TOTP code whose secret was never carried — both admins hard-locked out of `/admin` | `carry-credentials.sh` clears the flag — [audit §3](../audits/prod-server-audit-2026-08-06.md) |
| 31 | **`BACKUP_DIR` split by deploying user** | runner deploys write archives under `/home/runner/char-ops/…`, root's dir has only `deploys.log` — a root cron with the default path backs up an EMPTY dir and reports success | point cron at the runner's dir §10.2 |
| 32 | **`sops exec-env` on a `.enc` file** | store format is inferred from the file EXTENSION (no `--input-type` flag): `Could not unmarshal input data` — the runbook's own original cron lines had this | `.env`-suffixed symlink §10.2 |
| 6 | **Image tag not env-scoped** | rollback serves the *other* env's Turnstile key + Sentry DSN | fixed — `char-app:<env>-<sha>` |
| 7 | **Catalog file missing on the runner** | every reasoning-reserve and margin check skips | fixed — `CATALOG_FILE` hard-fails |
| 8 | **`CHAR_HTTP_PORT` left to default** | staging and prod both bind 3000; fails *after* backup + build | fixed — `check:env` requires it |
| 9 | **`NEXT_PUBLIC_*` added after the build** | value is empty in the browser bundle | `check:nextpublic` |
| 10 | **Turnstile site key on an unlisted hostname** | captcha never passes | §3.5 |
| 11 | **Admin without 2FA** | locked out of `/admin` | §9.5 |
| 12 | **`DISCORD_OPS_WEBHOOK_URL` unset** | every failure alarm is a no-op | §10.1 |
| 13 | **Duplicate `map $http_upgrade`** | `nginx -t` fails outright (loud, for once) | §6.2 |
| 14 | **Node version drift** | CI validates on a Node the app never runs on | fixed — `test:node-version` |
| 15 | **Host-only alarms** | box dies, nothing tells you | external pinger §10.5 |
| 16 | **Backup never restored** | discovered at the worst possible moment | drill §10.4 |
| 17 | **Stripe events not subscribed** | bank-debit payers never credited | §11.4 |
| 18 | **Staging mails from the prod domain** | staging bounces degrade **prod's** deliverability reputation | subdomain §7.4 |
| 19 | **`NEXT_PUBLIC_DISCORD_INVITE_URL` blank at build** | every Discord surface self-hides — looks like a feature that doesn't exist, not a config error | §7.5 |
| 20 | **`DISCORD_GUILD_ID` unset / widget disabled** | online-count strip never fetches; also hides below 20 online, so "invisible" is ambiguous | §7.5 |

---

## 15. Appendix

### 15.1 Host port map

All bind **loopback only**; nginx maps each domain to its port.

| Port | Stack | Set by |
|---|---|---|
| 3000 | prod app | `CHAR_HTTP_PORT` in `.env.production.enc` |
| 3001 | staging app | `CHAR_HTTP_PORT` in `.env.staging.enc` |
| 8000 | sillytavern (legacy) | loopback-only |
| 8001 | GlitchTip web | `GLITCHTIP_HOST_PORT` (one shared instance, loopback-only — SSH tunnel to reach) |

Postgres publishes **no** host port in either stack, so the two databases cannot
collide.

### 15.2 Command reference

```bash
# Secrets
npm run env:edit -- .env.staging.enc      # decrypt → edit → re-encrypt
npm run config:diff                       # compare env files by NAME only
node scripts/check-env.mjs <path>         # validate a decrypted env file

# Pre-flight
npm run ci:local                          # predict CI locally (--no-db to skip DB)
npm run check:nextpublic                  # NEXT_PUBLIC wiring
npm run check:catalog                     # managed model catalog
npm run test:guards                       # all fast static guards

# Deploy
BACKUP_DIR=… CATALOG_FILE=… ./scripts/deploy.sh .env.staging.enc
git push origin main:staging              # auto-deploy staging
gh workflow run deploy-prod.yml -R demsters/loob

# Verify
curl -s http://127.0.0.1:3001/api/health
npm run verify:edge -- --url https://staging.char.chat
npm run billing:integrity
npm run billing:reconcile
npm run health:char

# Backup / restore
scripts/backup.sh --tag <tag>
scripts/restore.sh <archive> <extract-dir> <scratch-db>
scripts/stack.sh list

# Rollback
GIT_SHA=previous docker compose --env-file /tmp/char-env \
  -f docker-compose.prod.yml up -d --no-build char
```

### 15.3 Where the deeper detail lives

| Topic | Doc |
|---|---|
| Full deploy reference, env, Docker, migrations, R2, GlitchTip | [`deployment.md`](../../operations/deployment.md) (§0 agent runbook, §0b CI/CD) |
| CI/CD design rationale | [`../CICD-DEVOPS-PROPOSAL.md`](./cicd-devops-proposal.md) |
| The edge: hop count, origin lock, geo-block | [`cloudflare.md`](../../operations/cloudflare.md) |
| Backup archive format, verification procedure | [`backups.md`](../../operations/backups.md) |
| Migration ownership + rollback | [`db-migrations.md`](../../operations/db-migrations.md) |
| Owner's manual-task list | [`operator-backlog.md`](../../operations/operator-backlog.md) |
| Stripe risk posture | [`stripe-survival-plan.md`](../../operations/stripe-survival-plan.md) |
| Postgres major upgrades | [`postgres-major-upgrade.md`](../../operations/postgres-major-upgrade.md) |

---

## 16. Master checklist

```
BLOCKERS  (RESOLVED 2026-08-07 — landed, CI green on main, run 31130213429)
[x] sitemap prerender fixed — build with an unreachable DB succeeds
[x] env-contract test passes (+ fixed the silently-OFF integrity scan)
[x] character-edit test passes (needed seedPromptsIfAbsent, not a code fix)
[x] ci:local green
[x] generate-wand race (§1.4) — PROVEN by real CI (green unit-tests job)
[x] committed + pushed, and `gh run list` shows GREEN on main
[x] BONUS: nightly workflow green too (run 31151965051 — cold-resume note 3)

SECRETS
[ ] age key in password manager + laptop + host
[ ] CHAR_SECRETS_KEY (prod) in password manager
[ ] RESTIC_PASSWORD in password manager
[ ] repo is private; age key not in GitHub

CLOUDFLARE
[x] DNS staging → 5.78.204.241, orange-clouded
[x] Access application on staging.char.chat
[x] Access BYPASS on /api/billing/webhook/stripe
[ ] Access service token for verify:edge          <-- still open
[x] Origin CA cert issued + installed; SSL mode Full (strict)
[x] Turnstile widget covers staging.char.chat (site-key binding proven only in §9.6)
[x] R2 bucket char-images-staging (private) + scoped token — round-trip verified
[x] Cache purge token + zone id — verified against the real zone
[ ] WAF geo-block: GB + current US state list (dated + sourced in the rule)
[ ] geo-block exclusions: /api/health, /api/billing/webhook/stripe, /img/*
[ ] geo-block verified via the temporary own-IP clause, then clause REMOVED
[ ] custom error page or redirect (not a bare 403)
[ ] WAF zone-vs-host scope decided
[ ] CSAM Scanning Tool enabled + notification address
[ ] char.chat submitted for ADULT content categorization (Security Center →
    Investigate → Request to change categorization; max 2 categories)
[ ] origin firewalled to Cloudflare IPs

GITHUB  (all done 2026-08-07)
[x] environments staging + production (reviewer rule UNAVAILABLE on this plan —
    prod stays deliberate via workflow_dispatch only)
[x] DISCORD_OPS_WEBHOOK_URL secret — live-proven (real failure alerts landed)
[x] Stripe test key secrets — CI-proven (billing suite 60/0/0)
[x] self-hosted runner, label deploy-host, dedicated user, docker group, age key

SERVER  (all done 2026-08-06 except the catalog file)
[x] sops age restic git installed (sops from the upstream .deb — not in Ubuntu repos)
[x] node 24 REACHABLE from a non-interactive shell (symlinked from nvm; do NOT
    install a second node, and do NOT "fix" it by sourcing nvm in ~/.bashrc —
    that leaves cron broken)
[x] age key at ~/.config/sops/age/keys.txt (600) — decrypts both env files
[x] repo cloned to /opt/char AND `npm ci` run there (js-yaml)
[x] ~/char-ops/{staging,production}/backups created
[x] 8G swapfile (added 2026-08-07, persisted in /etc/fstab, vm.swappiness=10):
    the 7.6G box has NO headroom for a docker image rebuild while prod +
    staging + GlitchTip are all resident — the first real staging rebuild was
    OOM-killed mid-build (dmesg: oom-kill of docker-buildx under the runner
    service; deploy.sh reported `Killed` at `$DC up -d --build`). The runner's
    oom_score_adj makes BUILDS the first victim, so running services survive —
    but every cache-cold deploy would die. Swap turns the build spike into
    slowness instead of death; swappiness=10 keeps services in RAM
[x] catalog: SUPERSEDED (2026-08-07) — the catalog is now committed sops-encrypted
    as data/char-models.<env>.enc.yaml (secrets-only cipher, .sops.yaml);
    deploy.sh decrypts, validates, and syncs it into the char-data volume
    itself, so NO ~/char-ops/<env>/char-models.yaml copy is needed. Fill the
    real apiKeys first: npm run catalog:edit -- data/char-models.staging.enc.yaml
[x] nginx staging block + reload (no duplicate map) — staging 502s, no longer prod

ENV FILE
[ ] BETTER_AUTH_URL + TRUSTED_ORIGINS = https://staging.char.chat
[ ] CHAR_TRUST_PROXY_HOPS = 2
[ ] all 12 NEXT_PUBLIC_* correct BEFORE first build
[ ] Stripe test, Turnstile, R2, Sentry, Cloudflare, restic
[ ] Resend: mail-staging.char.chat verified, REQUIRE_EMAIL_VERIFICATION=1 + twin
[ ] Discord: staging OAuth app + redirect URI, permanent invite, guild id, widget on
[ ] config:diff parity gaps closed (CHAR_RECONCILE_*, DISCORD_GUILD_ID)
[ ] check:env = 0 errors
[ ] committed + pushed

DEPLOY
[ ] hand deploy succeeded
[ ] git push origin main:staging succeeded
[ ] /api/health shows the right SHA

VERIFY
[ ] Access prompts; webhook path bypasses
[ ] verify:edge clean
[ ] registered first user, ENROLLED 2FA
[ ] all six emails fire (verification, reset, 2FA OTP, receipt, low-balance,
    priority content report)
[ ] Discord login works AND links to an existing email account
[ ] chat / image / Stripe / GlitchTip all exercised
[ ] billing:integrity + reconcile + health:char clean

MONITORING
[ ] ops webhook set and tested
[ ] restic + B2 + cron
[ ] nightly local backup cron (SERVER path, not laptop path)
[ ] RESTORE DRILL done
[ ] external uptime pinger on /api/health
[ ] health:char cron

PRODUCTION  (§11 SUPERSEDED — swap, don't upgrade; see the 2026-08-06 audit)
[ ] new prod env file is the REAL config, not the localhost template
[ ] credential carry REHEARSED on staging (old password still signs in)
[ ] new instance migrated from ZERO, then user+account imported
    BEFORE anyone registers
[ ] both admins re-enrolled 2FA
[ ] sillytavern + loob-st stopped, nginx repointed
[ ] Stripe events subscribed (EFW + 3 async-payment)
```
