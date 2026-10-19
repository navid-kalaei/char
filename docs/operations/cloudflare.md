# Cloudflare — the edge in front of char (owner action list)

**Status:** the production server sits behind Cloudflare (owner-confirmed 2026-07-26).
`deployment.md` predates that and describes only `DNS → host nginx → 127.0.0.1:3000`,
which is why an agent reading it will conclude there is no CDN. This file is the
Cloudflare home; it will also collect the R2 / cache-purge / CSAM-scanning setup when
slice 2 lands.

Every task below is an **owner action in the Cloudflare dashboard or on the server** —
none of it can be done from the repo. Tasks are ordered: task 0 may be a live
misconfiguration, the geo-block is task 2.

---

## Task 0 — verify the trusted-proxy hop count ⚠ possibly live

**Why this is first:** Cloudflare's proxy **appends** the visitor's IP to
`X-Forwarded-For`, and our nginx then appends Cloudflare's edge IP. So the header
arriving at the app looks like:

```
X-Forwarded-For: <client-forged>, <real visitor IP>, <cloudflare edge IP>
                                                      ^ nginx appended this
```

`clientIp()` (`src/lib/client-ip.ts`) counts from the **right**, skipping
`CHAR_TRUST_PROXY_HOPS - 1` entries. With the default of `1` it therefore reads
**Cloudflare's edge IP** as the visitor — and every visitor on that edge node collapses
into a single rate-limit bucket. One abusive client then 429s unrelated users.
`deployment.md` §224 already documents this as the "too low" failure; it just never
said we're behind a CDN.

**Check — run this ON THE SERVER, from the repo directory:**

```bash
npm run verify:edge -- --url https://<your-domain> --origin <your-origin-ip>
```

It probes the live host for Cloudflare's `cf-ray`, derives the hop count that
topology requires, reads the actual `CHAR_TRUST_PROXY_HOPS` from `.env.production`,
and then feeds the exact `X-Forwarded-For` chain that topology produces into the
**shipped `clientIp()`** — asserting it returns the visitor and not Cloudflare's
edge. A wrong value fails loudly and says which direction it's wrong in:

```
✗ CHAR_TRUST_PROXY_HOPS=1 matches the detected topology (expected 2)
    — TOO LOW: the app reads the CDN edge IP as the visitor, so every visitor
      shares one rate-limit bucket
✗ clientIp() resolves the visitor (198.51.100.77) from "1.2.3.4, 198.51.100.77, 172.70.100.5"
    — got 172.70.100.5 — that's Cloudflare's edge, not your visitor
```

From a laptop it still reports the topology and everything external; it just skips
the hop verdict (no `.env.production` to read) unless you pass `--hops <n>`.

The manual equivalent, if you'd rather not run the script:

```bash
curl -sI https://<your-domain>/api/health | grep -iE 'cf-ray|^server:'   # cf-ray ⇒ proxied ⇒ needs 2
grep CHAR_TRUST_PROXY_HOPS /path/to/.env.production                      # what it's running
```

**Fix, if proxied and the value is 1** — on the server, in the repo checkout:

```bash
# 1. Set it. It must be a NON-EMPTY 2 (see the traps below).
sed -i 's/^CHAR_TRUST_PROXY_HOPS=.*/CHAR_TRUST_PROXY_HOPS=2/' .env.production
grep '^CHAR_TRUST_PROXY_HOPS=' .env.production        # expect exactly: CHAR_TRUST_PROXY_HOPS=2

# 2. Recreate the app container so the process re-reads it (see trap 3).
./scripts/deploy.sh
#    …or, if the GlitchTip overlay is running, the two-file `up` from deployment.md §9.

# 3. Verify the PROCESS has it — not just the file.
docker compose --env-file .env.production -f docker-compose.prod.yml \
  exec char printenv CHAR_TRUST_PROXY_HOPS          # must print 2

# 4. Verify the behaviour.
npm run verify:edge -- --url https://<your-domain>
```

### Three traps that make the edit a silent no-op

1. **Blank ≠ 2.** Compose forwards it as `${CHAR_TRUST_PROXY_HOPS:-1}`
   (`docker-compose.prod.yml:186`), and `:-` treats **absent *and* empty** as unset.
   So `CHAR_TRUST_PROXY_HOPS=` or a commented-out line both silently mean **1**. The
   line must exist with a non-empty value.
2. **Compose must be invoked with `--env-file`.** The `${...}` substitution only
   happens when it is. `./scripts/deploy.sh` does this (`docker compose --env-file
   $ENV_FILE -f $COMPOSE_FILE`). A hand-typed `docker compose -f
   docker-compose.prod.yml up -d` **without** `--env-file` falls back to 1 while the
   file on disk says 2 — which looks correct to anyone reading the file.
3. **A restart is required; a rebuild is not.** `client-ip.ts` reads the value into a
   module-level `const` at import time, so the running process never picks up a
   change. But it is a *runtime* var, not a `NEXT_PUBLIC_*` build-time one, so
   recreating the container is enough — no image rebuild needed.

**Nothing fails the deploy if this is wrong.** `check:env` does not validate this var
(there is no way to know the topology without a network probe), so step 3 and step 4
are the only things standing between a wrong value and a silently degraded rate
limiter. Do them.

**Expect rate-limit counters to reset.** The subject is `hashIp(ip)`, so changing which
IP gets hashed orphans every existing bucket. Harmless — old rows age out of the
window — but limits will feel freshly empty right after the change.

Then re-run `npm run verify:edge` and confirm every line is green.

`verify:edge` proves the resolution logic against the live topology, which is the
part that was previously unverifiable. If you want end-to-end confirmation from real
traffic as well: hit a rate-limited endpoint from two different networks (phone on
cellular vs. laptop on wifi) and confirm they don't share a budget.

**Knock-on:** `hashIp()` is also what slice 6's view-count dedupe will key on
(`architecture.md` §4 — "a view = one `(viewer_hash, target)` per 24 h"). If the hop
count is wrong when that ships, every logged-out visitor counts as the same person.
Fix it before slice 6 regardless of the rate-limit impact.

---

## Environments — what applies where

**The correct `CHAR_TRUST_PROXY_HOPS` is a property of the environment's topology, not
a global constant.** Same template file, different right answer per environment. Never
copy the value between them; run `verify:edge` in each.

| Environment | In front of the app | Hops | Geo-block |
| --- | --- | --- | --- |
| **Local dev** (`next dev`) | nothing — `docker-compose.yml` is only Postgres | **1** (the default; don't set it in `.env.local`) | n/a, Cloudflare isn't in the path |
| **Staging** | *does not exist yet* — see below | 2 if proxied (orange), 1 if DNS-only (grey) | see the zone-wide caveat below |
| **Production** | Cloudflare → host nginx | **2** | task 2 |

### Local dev: per-IP rate limiting is silently OFF

There are no proxy headers on `localhost`, so `clientIp()` returns `null`, `ipSubject()`
returns `null`, and callers skip the IP limit entirely — see the `if (ip)` guard in
`src/lib/chat/chat-transfer-rate.ts`. Only the per-user limit applies. **That is not a
bug, but it means you cannot observe IP limiting locally by accident.** To exercise it,
supply the header yourself (at hops=1 the rightmost entry is taken, so one value is
enough):

```bash
curl -H 'X-Forwarded-For: 198.51.100.5' http://localhost:3000/api/...
```

`verify:edge` works locally too, and correctly reports `DIRECT (no CDN)`:

```bash
npm run verify:edge -- --url http://localhost:3000 --hops 1
```

(Pass `--hops` on a dev box: there's no `.env.production` to read, so the hop verdict is
skipped otherwise.)

### Staging: not built, and this is the release that makes it matter

`scripts/deploy.sh` already accepts a different env file (`./scripts/deploy.sh
.env.staging`), so the deploy path supports staging — but there is no `.env.staging`, no
staging compose file, and no staging DNS. Everything ships dev → prod.

That has been survivable. It stops being survivable around this slice, because both
changes in flight fail in ways prod can't safely absorb:

- **The handle gate locks out 100% of users if the claim path breaks** — `needsOnboarding()`
  now includes `handle IS NULL`, so a bad deploy doesn't degrade a feature, it denies
  the app.
- **A geo-block misconfiguration is invisible from your own country.** You cannot see
  what a UK visitor sees from where you are, so "it looks fine" carries no information.

Deciding whether to build staging is out of scope for this doc; the point is that the
usual "test carefully in prod" answer doesn't cover these two.

### If you do add staging, the Cloudflare-specific traps

- **WAF custom rules are ZONE-wide by default.** If staging is a subdomain of the same
  zone, the geo rule applies to it too — usually what you want, but if the two must
  differ, scope the rule with `http.host`. Conversely, a rule scoped to the prod
  hostname leaves staging completely ungated.
- **A publicly reachable staging host serving adult content is a real exposure**, not
  just untidy: it needs to be un-indexable *and* closed. Cloudflare Access (zero-trust)
  or basic auth at nginx, in addition to the same geo rule.
- **Run task 0 there independently.** A staging subdomain that's grey-clouded needs
  hops=1 while prod needs 2 — and the failure is silent in both directions.
- Staging needs its own Postgres, its own Stripe **test-mode** keys, and (from slice 2)
  its own R2 bucket. Sharing any of those with prod turns a staging mistake into a prod
  incident.

---

## Task 1 — lock the origin to Cloudflare

**Done 2026-10-08** — Hetzner Cloud Firewall via `scripts/hetzner-firewall.sh`;
see [`origin-lockdown.md`](origin-lockdown.md) Status.

A geo-block at the edge is bypassable by anyone who finds the origin IP and connects
directly. Before relying on task 2, restrict the origin to Cloudflare:

- Allow inbound 443/80 **only** from [Cloudflare's published IP ranges](https://www.cloudflare.com/ips/)
  (host firewall, or nginx `allow`/`deny`), **or** use a Cloudflare Tunnel so the
  origin has no public port at all.
- Keep SSL/TLS mode at **Full (strict)** — a real cert already terminates on nginx, so
  don't drop to Flexible.
- If the origin IP was ever public in DNS before proxying, assume it is known and
  consider rotating it.

Without this, task 2 is a speed bump rather than a control.

---

## Task 2 — the geo-block (gates the first PUBLIC DEPLOY)

`architecture.md` §11 decided log: **geo-block the UK + the US age-verification states
via Cloudflare rules, live before the first public page.** `/u/[handle]` (slice 1b) is
that page. It was originally written as a gate on 1b's *merge*; since merging ships
nothing (prod deploys are `workflow_dispatch`/by-hand — deployment.md §0), 1b merged to
`main` on 2026-07-26 and **this is now a gate on the next production DEPLOY** — the
moment the page actually becomes reachable.

**Where:** Cloudflare dashboard → **Security → WAF → Custom rules → Create rule**,
action **Block**.

**Expression shape** (build it in the dashboard's Expression Editor, don't paste —
the editor only offers fields your plan supports):

```
(ip.src.country eq "GB")
or (ip.src.country eq "US" and ip.src.subdivision_1_iso_code in {"XX" "YY" ...})
```

⚠ **Confirm `ip.src.subdivision_1_iso_code` is available on your plan** before
assuming the rule can be state-scoped. If it isn't, the choice is whole-US or an
upgrade — decide deliberately rather than discovering it mid-rule.

### Which jurisdictions — source this yourself, at implementation time

`GB` is stable. **The US state list is not, and must not come from this file or from an
agent's memory.** Adoption accelerated sharply after the Supreme Court upheld Texas's
HB1181 in *Free Speech Coalition v. Paxton* (June 2025), and any list written here goes
stale within months — where stale means legally exposed. Pull the current set from a
maintained tracker (or counsel) on the day you write the rule, and record the date +
source in the rule's description field so the next review knows what it was based on.

Related decision already on record: `architecture.md` §11 notes the legal bundle ships
**without counsel review, as an owner-accepted risk**. That's the standing call; the
jurisdiction list is the part of it where currency does the most work.

### Exclusions that must be in the rule

Skip these paths, or the block breaks things silently:

| Path | Why |
| --- | --- |
| `/api/billing/webhook/stripe` | Stripe's egress is US-based. A state-scoped block can drop top-up webhooks — and that fails **silently**: no credit applied, no error the user ever sees. |
| `/api/health` | Container / load-balancer healthcheck. |
| `/img/*` (from slice 2) | Must serve logged-out visitors **and** OG scrapers (`architecture.md` §3.3). |

Add them as `and not (http.request.uri.path in {"/api/health" "/api/billing/webhook/stripe"})`
— and revisit the list when slice 2 adds `/img/[hash]`.

### Prefer a redirect over a bare block page

Cloudflare's default block response is an unbranded 403, which reads as "the site is
broken" to a real person in a blocked state. Either set a **Custom Error Page**, or use
a **Redirect Rule** (evaluated before WAF) pointing at a short explainer page —
excluded from the geo rule itself, or hosted off-origin.

---

## Task 3 — verify the rule fires (no VPN needed)

1. Temporarily append `or ip.src eq <your.public.ip>` to the rule's expression.
2. Load the site. You should be blocked / redirected.
3. Confirm the page a blocked visitor sees is comprehensible, not a raw 403.
4. **Remove that clause.**
5. With the rule live, re-run `npm run verify:edge -- --url https://<your-domain>` —
   it asserts the exclusions (`/api/health`, `/api/billing/webhook/stripe`) are not
   returning 403, which is how over-blocking shows up.

`verify:edge` **cannot** confirm the geo rule itself works — it runs from an allowed
jurisdiction, so a passing run says nothing about what a UK visitor sees. Step 1 is
the only check that does, which is why it isn't automated away.

Record the date you verified in the rule description.

---

## Task 4 — recurring

- **Quarterly:** re-check the US state list against a current tracker; update the rule
  and its recorded date. Put it in a calendar, not in this file.
- **On every Cloudflare change that adds or removes a proxy hop:** re-run task 0.

---

## Cache — the query string is LOAD-BEARING (verified 2026-10-18)

Three derivative flags select which object an image URL serves — `/img/<hash>?tile=1`
(400 px WebP), `/img/<hash>?view=1` (1200 px WebP) and
`/api/public-avatars/<cardId>?s=160|400` (avatar WebP) — all on the SAME path as the
PNG master (`docs/roadmap/engineering/image-derivatives-webp-2026-10-18.md` §4.7
pitfall 8). If the edge ever keyed its cache on the path alone, a tile request could
poison the master's entry for a day (a 400 px WebP served as the full image, with
the wrong `Content-Type`) and a purge-by-URL would miss the other tiers.

**What the zone does today — measured from outside, not read off a dashboard
(no API token with `Zone Settings:Read` exists in the repo; the purge token has
`Cache Purge` only):**

| probe (2026-10-18, edge `YVR`) | result | meaning |
| --- | --- | --- |
| `GET https://char.chat/_next/static/chunks/<x>.js?cfprobe=a` twice | `MISS` then `HIT` | the edge caches static assets |
| …then `?cfprobe=b` | `MISS` | **the query string is part of the cache key** — caching level "Standard" |
| `/img/<hash>?tile=1`, `?view=1` on `char.chat` and `staging.char.chat` | `cf-cache-status: DYNAMIC` | **not edge-cached at all**: an extension-less path with no cache rule is never eligible |
| `/api/public-avatars/<cardId>`, `?s=160` on both hosts | `DYNAMIC` | same — the route's `public, max-age=86400` is honoured by browsers only |

So: the derivative flags are safe on every environment today for two independent
reasons (the key includes the query string, AND the two routes are not cached at
the edge). Two consequences the repo depends on:

- **Never set the caching level to "Ignore Query String", and never add a cache
  rule on `/img/*` or `/api/public-avatars/*` whose cache key drops the query
  string.** If a rule is added to cache those routes (it would cut origin load
  on Discover — see below), its *Cache Key → Query string* setting must be
  "All" / the default. Re-run the four probes above after any caching change
  and record the date here.
- **`CLOUDFLARE_PURGE_TOKEN` / `purgeImageCache` (`src/lib/images/purge.ts`)
  is a no-op in effect** until such a rule exists — there is nothing at the
  edge to purge, and the removal cascade's "purged" audit field records URLs
  that were never cached. That is safe (a removal takes effect at the origin
  immediately); it only means the purge is not yet load-bearing either.

Re-verify with:

```bash
JS=$(curl -s https://char.chat/ | grep -o '/_next/static/chunks/[^"]*\.js' | head -1)
for q in a a b; do curl -sI "https://char.chat$JS?cfprobe=$q" | grep -i cf-cache-status; done   # MISS HIT MISS
H=$(printf 'ab%.0s' $(seq 1 32))
curl -sI "https://char.chat/img/$H?tile=1" | grep -i cf-cache-status                              # DYNAMIC (or MISS/HIT once a rule exists)
```

---

## What the repo needs from you when you do this

- `CHAR_TRUST_PROXY_HOPS=2` in the server's `.env.production` (task 0). The repo's
  `.env.production.example` ships `1` because the documented no-CDN deploy is 1; the
  comment there points here.
- Nothing else. The geo-block is entirely edge-side — there is no application code, no
  env var, and no migration behind it. `src/proxy.ts` and `PUBLIC_PATHS` are unrelated
  (they gate sessions, not geography).

**Deferred repo work, deliberately:** a `check:env` assertion that fails when Cloudflare
is in use but `CHAR_TRUST_PROXY_HOPS` is still `1` would turn task 0 into an automated
check. It isn't built yet because there is currently **no env var that reliably signals
"we're behind Cloudflare"** — the honest signal arrives with slice 2's R2 credentials.
Wire it then (`scripts/check-env.mjs`), and this whole class of misconfiguration stops
depending on someone reading task 0.
