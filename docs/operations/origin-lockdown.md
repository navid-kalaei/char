# Origin lock-down — the open back door at `5.78.204.241`

**Status: CLOSED 2026-10-08** (finding confirmed live 2026-08-07). Applied as
the Hetzner Cloud Firewall `cloudflare-only` (id 11763747) via
`./scripts/hetzner-firewall.sh`, attached by label `role=web` to
`char-dev-hil-1` (`5.78.204.241`). Cloudflare ranges fetched
2026-10-09T01:00Z (15 v4 + 7 v6) — re-run the script when Cloudflare changes
them. Verified from outside: both back doors (v4 + v6) and the legacy
SillyTavern nginx on :8080 time out (that standalone SillyTavern and its
nginx `sillytavern.conf` were then removed by the owner the same day); `char.chat`, `www`, `staging` (→ Access)
and both Stripe webhook paths answer through Cloudflare; SSH still connects.
ufw on the host stays inactive (the cloud firewall is the one layer). Owns the detail for
[`staging-and-cicd-bringup.md`](../archive/cicd/staging-and-cicd-bringup.md) §3.11 and trap #2's
cousin: the edge is bypassable.

## The threat, in plain words

Cloudflare is the front door: the staging login wall (Access) lives there, and
the UK/US-state geo-block will live there too. But the server also has a back
door — its real IP, `5.78.204.241`. Anyone who knocks on that address directly
gets answered by nginx, **skipping Cloudflare entirely**: no Access login, no
geo-block, no WAF.

Server IPs are not secret in practice. Scanners sweep the whole IPv4 space,
old DNS records leak, IPs show up in TLS certificate logs. "Nobody knows the
IP" is not a control.

What that means concretely:

- **Today:** a stranger can reach the staging app directly despite Access
  closing it at the edge.
- **After launch:** a visitor in a blocked jurisdiction can reach prod despite
  the geo-block — which is the legal exposure the geo-block exists to prevent.

## Proof (2026-08-07)

Run from a laptop (i.e. from outside — running it on the server proves
nothing about the firewall):

```bash
curl -sk -o /dev/null --resolve staging.char.chat:443:5.78.204.241 \
  -w "%{http_code}\n" https://staging.char.chat/api/health
# → 200   ← the back door is open. A CONNECTION FAILURE is the pass.
```

Without `-k` the request fails TLS verification (the origin serves a
Cloudflare Origin CA cert that public clients don't trust) — that is an
inconvenience for a naive client, **not** a security control.

`npm run verify:edge` passed 6/6 the same day on the server (topology proxied,
`CHAR_TRUST_PROXY_HOPS=2` correct, `clientIp()` resolves the visitor, no
edge-blocking on the excluded paths). This finding is the one check the script
hands off rather than runs.

## The fix

**Preferred: the Hetzner Cloud Firewall** — filtered before the host, and a bad
rule is fixed in the Hetzner console instead of costing SSH.
`./scripts/hetzner-firewall.sh` builds it from Cloudflare's live ranges
(`--dry-run` prints the rules first), creates or refreshes the `cloudflare-only`
firewall, and applies it by label (`role=web`), so every labelled server is
covered. Re-run it to refresh the ranges. Needs `hcloud` + a project token.
Then run the verification below. The ufw sketch that follows is the
host-level alternative.

Firewall inbound **80/443 to Cloudflare's published IP ranges only**
(https://www.cloudflare.com/ips/). Sketch — verify against the current ranges
and the host's firewall tooling before running:

```bash
# ⚠ FIRST: keep SSH open or you lock yourself out
ufw allow 22/tcp

for ip in $(curl -s https://www.cloudflare.com/ips-v4) \
          $(curl -s https://www.cloudflare.com/ips-v6); do
  ufw allow from "$ip" to any port 443,80 proto tcp
done
ufw deny 443/tcp
ufw deny 80/tcp
ufw enable
```

Notes:

- **One host, both stacks** — this protects prod and staging in the same
  stroke; there is nothing per-environment about it.
- **Let's Encrypt renewal keeps working**: prod is orange-clouded, so the
  HTTP-01 challenge arrives through Cloudflare like any other request.
- Cloudflare's ranges change rarely but do change; note the fetch date
  wherever the rule set is recorded, and re-check when Cloudflare announces
  changes.
- This also completes the Origin CA story: a cert "trusted only by
  Cloudflare" is a property, not a gap, once only Cloudflare can connect
  ([bring-up §6.3](../archive/cicd/staging-and-cicd-bringup.md#63-migrating-production-onto-the-origin-ca-later)).

## Verify after applying

All of these, in order:

```bash
# 1. The back door is closed — CONNECTION FAILURE is the pass:
curl -sk --max-time 10 --resolve staging.char.chat:443:5.78.204.241 \
  https://staging.char.chat/api/health   # must FAIL to connect

# 2. The front door still works:
curl -sI https://char.chat/api/health                 # 200 via Cloudflare
curl -sI https://staging.char.chat/                   # 302 → Access

# 3. Machine paths still work: Stripe webhook reaches the origin (405 to GET):
curl -s -o /dev/null -w "%{http_code}\n" https://staging.char.chat/api/billing/webhook/stripe

# 4. The full probe, on the server:
npm run verify:edge -- --url https://staging.char.chat --hops 2
```

And confirm SSH still connects from a **second** terminal before closing the
one that ran `ufw enable`.

## Risk of the fix itself

Low, but real: the failure mode is locking yourself out (SSH) or over-blocking
(a stale/incomplete Cloudflare range list → 522s for real visitors). Both are
caught by the verification steps above; Hetzner's console is the escape hatch
if SSH is lost.
