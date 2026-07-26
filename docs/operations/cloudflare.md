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

**Check (2 minutes):**

```bash
# 1. Is the app hostname actually PROXIED (orange cloud), not DNS-only (grey)?
#    A proxied response carries Cloudflare's own headers.
curl -sI https://<your-domain>/api/health | grep -iE 'cf-ray|^server:'
#    cf-ray present  → proxied → hops must be 2
#    no cf-ray       → DNS-only → hops stays 1, nothing to change

# 2. What is the server actually running with?
grep CHAR_TRUST_PROXY_HOPS /path/to/.env.production
```

**Fix, if proxied and the value is 1:**

```bash
# on the server
sed -i 's/^CHAR_TRUST_PROXY_HOPS=1$/CHAR_TRUST_PROXY_HOPS=2/' .env.production
./scripts/deploy.sh          # restart so the app re-reads it
```

**Then confirm the app sees real visitor IPs**, not one shared edge IP: hit a
rate-limited endpoint from two different networks (phone on cellular vs. laptop on
wifi) and confirm they don't share a budget. A quicker proxy check: the
`rateLimit` table should show many distinct hashed subjects, not a handful.

**Knock-on:** `hashIp()` is also what slice 6's view-count dedupe will key on
(`architecture.md` §4 — "a view = one `(viewer_hash, target)` per 24 h"). If the hop
count is wrong when that ships, every logged-out visitor counts as the same person.
Fix it before slice 6 regardless of the rate-limit impact.

---

## Task 1 — lock the origin to Cloudflare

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

## Task 2 — the geo-block (the slice-1b precondition)

`architecture.md` §11 decided log: **geo-block the UK + the US age-verification states
via Cloudflare rules, live before the first public page.** `/u/[handle]` (slice 1b) is
that page, so this gates 1b's *merge*.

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
5. Spot-check an exclusion still works while the rule is live:
   `curl -sI https://<your-domain>/api/health` → 200.

Record the date you verified in the rule description.

---

## Task 4 — recurring

- **Quarterly:** re-check the US state list against a current tracker; update the rule
  and its recorded date. Put it in a calendar, not in this file.
- **On every Cloudflare change that adds or removes a proxy hop:** re-run task 0.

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
