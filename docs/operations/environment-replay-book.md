# Environment replay book — stand up Char again without re-deriving staging

The distilled, forward-looking sequence for the next environment: the **prod
cutover** (same box) or a **fresh server**. Staging (2026-08) was the trail
being cut; this is the trail map. Deep detail stays in
[`staging-and-cicd-bringup.md`](../archive/cicd/staging-and-cicd-bringup.md) (linked per step —
"§n" means that doc); the lessons behind this shape are in the
[retro](../archive/cicd/cicd-bringup-retro.md).

**Legend:** ⚙ automated (script/CI does it) · 🖱 manual dashboard/owner click ·
⌨ manual terminal (scriptable someday — retro lists the ranked candidates) ·
✅ verify command — never skip; every trap in §14 failed silently.

---

## 0. The per-environment value sheet — fill this FIRST

Every bring-up pain that wasn't a tool bug was a value that had to differ per
env and silently didn't (or vice versa). Decide all of these before touching
anything; store secrets in the password manager as you mint them.

| Value | staging (reference) | rule for a new env |
|---|---|---|
| Domain | `staging.char.chat` | DNS A record, **orange-clouded** |
| `COMPOSE_PROJECT_NAME` / `CHAR_CONTAINER_PREFIX` | `char-staging` | unique per env — this IS the volume/network isolation. Never edit later (points at a new empty volume = looks like data loss) |
| `CHAR_HTTP_PORT` | `3001` | unique per box (prod 3000) |
| `CHAR_TRUST_PROXY_HOPS` | `2` (CF→nginx→app) | re-derive with verify:edge, don't copy |
| `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `CHAR_SECRETS_KEY` | generated | fresh per env; `CHAR_SECRETS_KEY` is **unrecoverable** (§2.1) — password manager BEFORE first boot, never change after |
| Mail domain | `mail-staging.char.chat` | own Resend subdomain per env (deliverability isolation) |
| R2 bucket | `char-images-staging` | own private bucket + bucket-scoped token per env |
| GlitchTip project | `char-staging` | own project → own `SENTRY_DSN` (host-surgeried to `glitchtip-web:8080` on this box — §0.1.2) |
| Discord OAuth app | "Char Staging" | own app per env (redirect URI allowlist) |
| Stripe | sandbox `sk_test_` | staging: test only (hard-error on live). Prod: live key — **fix the `rk_live_` check:env hole first** (§0.1 open item) |
| restic repo | `b2:char-backups:staging` | same bucket, **own repo path** per env + **fresh `RESTIC_PASSWORD`** (password manager first — unrecoverable) |
| Catalogs | `data/{char,image}-models.staging.enc.yaml` | own sops-encrypted pair in-repo; MUST carry `char-prime` (registry prompts pin it; task executor 503s without) |

## I. Prerequisites (skip what's already true)

| Step | Type | Detail |
|---|---|---|
| CI green on `main` | ✅ | `gh run list -R demsters/loob --limit 3` — deploying a red main rehearses nothing (§1) |
| Age key custody | ⌨ | laptop + host + password manager (§2.1) |
| Repo private, no age key in GitHub secrets | ✅ | §2.4 — the runner holds prod secrets; PR-triggered jobs must never run on it (§4.3) |

## II. Edge (Cloudflare) — ~1–2 h of 🖱, do BEFORE the env file

Order matters: these mint values the env file needs, and the DNS record
exposes the hostname to nginx's default server (= prod) until the server block
exists — trap #27. Full commands: §3.

1. 🖱 DNS A record, proxied · ✅ `dig` returns CF IPs, not the origin
2. 🖱 Access application (only if the env must be closed; prod is public) · ✅ `curl -sI` → 302 to `charchat.cloudflareaccess.com`
3. 🖱 **Second** Access app for the Stripe webhook Bypass — never a policy on the main app (trap #25); wizard defaults to Allow (trap #26) · ✅ webhook path not redirected, `/` still redirected, `/api/billing/webhook` (prefix) still redirected
4. 🖱 Origin CA cert (one cert covers `char.chat, *.char.chat` — already at `/etc/ssl/char.chat/`, valid to 2041; a new box needs it installed) · ✅ moduli match, SAN covers the hostname
5. 🖱 Turnstile: add hostname to the widget · ✅ only provable in a browser (console error `110200` = unlisted)
6. 🖱 R2 bucket (private) + scoped token · ✅ `npm run check:r2` round-trip (§V)
7. 🖱 Zone SSL **Full (strict)** — only AFTER nginx serves the right cert (§6.1b)
8. 🖱 **Prod-gating set** (before the first public deploy, §3.8–3.11): WAF geo-block (current state list, dated in the rule; exclusions `/api/health`, webhook, `/img/*`; verify via temp self-IP clause), CSAM scanning tool, adult categorization, **origin firewall to CF IPs** ([`origin-lockdown.md`](origin-lockdown.md) — confirmed still open)

## III. Server (fresh box only — same-box envs skip to IV)

§5, audited reality not theory. This whole phase = retro automation candidate #1.

1. ⌨ Packages: `age restic git curl` via apt; **sops via upstream .deb** (not in Ubuntu repos)
2. ⌨ **Node symlinks into `/usr/local/bin`** — nvm-sourced node is invisible to cron/systemd (trap #29); ✅ `ssh host 'node --version'` non-interactively
3. ⌨ Age key at `~/.config/sops/age/keys.txt` (600) for deploy user AND runner user · ✅ decrypt test as each user
4. ⌨ Clone `/opt/char` + `npm ci` (pre-flight checks need js-yaml)
5. ⌨ `~/char-ops/<env>/backups` dirs
6. ⌨ 8G swapfile + `vm.swappiness=10` — a rebuild while both stacks run OOM-kills the build otherwise (§16 SERVER)
7. ⌨ GitHub runner: dedicated user, docker group, `deploy-host` label, repo-scoped, `svc.sh install` (§4.3)
8. ⌨ nginx server block (own cert paths, `X-Forwarded-*`, no duplicate `map` — §6.2) · ✅ hostname 502s (correct until first deploy) and no longer falls through to prod · `/etc/nginx/conf.d/00-security.conf` = `server_tokens off;` (2026-11-03; ✅ origin `Server:` header reads `nginx`, no version)
9. ⌨ **fail2ban** (installed 2026-11-03; port 22 is open to the world and took ~89k failed logins/week before it). WRITE `/etc/fail2ban/jail.local` BEFORE `apt install fail2ban` so it never starts without the allowlist: `[DEFAULT] ignoreip = 127.0.0.1/8 ::1 <owner IPv4> <owner IPv6 /64>`, `backend = systemd`, `banaction = nftables-multiport`, `findtime = 10m`, `maxretry = 5`, `bantime = 1h`, `bantime.increment = true`, `bantime.maxtime = 1w`; `[sshd] enabled = true, mode = aggressive`. ✅ fail ≥6 logins from the owner IP → `/var/log/fail2ban.log` says `Ignore <ip> by ip`, and a fresh login still works. ⚠ **Never test the allowlist with `fail2ban-client set sshd banip <own-ip>`** — a manual ban BYPASSES `ignoreip` and locks you out (it did, 2026-11-03). Lockout recovery: SSH over IPv6 (`root@2a01:4ff:1f0:5e66::1`, the ban sets are per-family) or the Hetzner console → `fail2ban-client unban --all`.
10. ⌨ **Key-only SSH** (2026-11-03): `/etc/ssh/sshd_config.d/00-hardening.conf` = `PasswordAuthentication no` · `KbdInteractiveAuthentication no` · `PermitRootLogin prohibit-password` (Ubuntu defaults password auth to YES; the `00-` drop-in wins because sshd keeps the first value it reads). Apply with a ControlMaster session held open, `sshd -t` before `systemctl reload ssh`. ✅ `ssh -v -o PubkeyAuthentication=no x@host` shows `Authentications that can continue: publickey` (was `publickey,password`) · a forced password attempt → `Permission denied (publickey)` · fresh key login works over IPv4 AND IPv6.

## IV. Env file → first deploy

1. ⌨ `npm run env:edit -- .env.<env>.enc` per the value sheet; the 12
   `NEXT_PUBLIC_*` are **build-time** — wrong = full rebuild (§7.2)
2. ✅ `check:env` **0 errors** on laptop AND host; `npm run config:diff` for name-parity
3. ⌨ Catalogs: `npm run catalog:edit -- data/char-models.<env>.enc.yaml` (+ image twin) · ✅ `check:catalog`
4. ⚙ **By hand once** — proves the box: `BACKUP_DIR=… ./scripts/deploy.sh .env.<env>.enc` (§8.1; the gated 6-step chain aborts before damage)
5. ⚙ Then the pipeline: `git push origin main:staging` (staging auto) / `gh workflow run deploy-prod.yml` (prod, manual forever)
6. ✅ `/api/health` 200 with the deployed SHA, from origin AND through the edge

## V. The proof ladder — run ALL of it (execution-verified 2026-08-08 for staging)

```bash
npm run verify:edge -- --url https://<domain>    # on the server; hops verdict + clientIp
npm run check:r2 -- .env.<env>.enc              # R2 put → read-back → delete (+ prod/staging isolation); also deploy.sh step 2
sops exec-env /root/char-ops/<env>.env 'restic snapshots'          # repo reachable
./scripts/offsite-backup.sh                       # push + prune + 1% integrity check
restic restore latest --target /tmp/drill         # + sha256-compare vs originals
PG_CONTAINER=<env>-postgres ./scripts/restore.sh <archive> /tmp/drill2 char_restore_check
                                                  # scratch restore: table count vs live, avatar tables present
```

Then the human half (§9.5–9.7): first user = admin (**enrol 2FA immediately** or
locked out), the six emails, Discord login + account-linking, a metered chat
turn, image gen, a test top-up, an error in GlitchTip, and
`billing:integrity` + `billing:reconcile` + `health:char` clean.

## VI. Cron + monitoring (working lines, installed for staging 2026-08-08)

The §10.2–10.3 blocks are the tested truth. The two traps that break the naive
lines: `sops exec-env` can't read `*.enc` (→ `.env`-suffixed symlink, trap #32)
and `BACKUP_DIR` must point at the **runner's** dir (trap #31). Install:
nightly `backup.sh` per env, offsite push after it, 30-min disk alarm (its log
is the cron heartbeat). ✅ next morning: new archives, +1 restic snapshot,
`no errors were found`, heartbeat growing. Plus: external uptime pinger on
prod's `/api/health` (§10.5 — the only alarm that survives the box) and the
🖱 Hetzner whole-box backups ([`backups.md`](backups.md) decision table).

## VII. Prod-cutover deltas (the swap plan — NOT the generic flow)

Prod is **replaced, not upgraded** ([audit §6](../archive/audits/prod-server-audit-2026-08-06.md), supersedes §11):

1. `.env.production.enc` is still a **localhost template** — make it the real
   config; **carry `CHAR_SECRETS_KEY`/`BETTER_AUTH_SECRET` verbatim** or every
   BYOK key and 2FA enrolment is garbage (backups don't help — §2.1)
2. Fix the `rk_live_` check:env hole before a live Stripe key exists
3. Rehearse `scripts/carry-credentials.sh` on staging (old password still signs in)
4. New instance migrates from **zero**; import `user`+`account` **before anyone
   registers**; both admins re-enrol 2FA (trap #30)
5. Gate on the §3.8–3.11 prod set (geo-block, CSAM, categorization, origin lock)
6. Stripe live webhook: same endpoint gets the EFW + 3 async-payment events
   added (never a second endpoint — signing secret must stay the same, §11.4)
7. Stop `sillytavern` + `loob-st`, repoint nginx, keep certbot as escape hatch (§6.3)
8. Prod offsite backups: fresh `RESTIC_PASSWORD`, `b2:char-backups:prod`, then
   the §10.2 cron lines with prod paths
