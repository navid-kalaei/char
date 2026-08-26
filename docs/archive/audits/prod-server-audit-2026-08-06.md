# Production server audit — 2026-08-06

First direct inspection of `5.78.204.241` since the CI/CD work began. Everything
below was **measured on the box or against the live database**, not inferred from
the repo. Read it alongside
[`staging-and-cicd-bringup.md`](../cicd/staging-and-cicd-bringup.md) — it corrects two of
that document's assumptions.

**No changes were made to production.** The audit was read-only apart from taking
a backup and restoring it into a scratch database that was then dropped.

---

## 0. The decision this audit produced

**Leave production running untouched. Build the new instance on staging, and
swap when staging is ready.**

Rejected alternative: back up everything (app, GlitchTip, SillyTavern, all
dependencies), tear the box down, rebuild in place. That path pays a full
migration + restore cost for data the audit shows is worth very little (§4), and
it takes the site down during the rebuild for no gain.

What the swap approach means in practice:

- Prod keeps serving from `/root/typescript/loob` on its 2026-07-01 build until
  the day of the cutover. Nothing about it needs to be preserved *except* the
  user rows and the secret that decrypts them (§3).
- GlitchTip, SillyTavern and `loob-st` do **not** need backing up or migrating.
  GlitchTip holds error events only; the two SillyTavern containers are dead
  weight from before the ST decoupling and should simply be stopped at cutover.
- The staging build becomes the new production: same host or a fresh one, but
  built through `deploy.sh` from the start, with `/opt/char`, encrypted env
  files, backups and the runner in place.

### The data payload: login credentials ONLY

**The new database is created empty and migrated from zero. The old dump is NOT
restored into it.** The only thing carried across is `user` + `account` —
~103 rows — via `scripts/carry-credentials.sh`.

Rejected alternative: restore the dump and let the migrate service run the 97
pending migrations against it. That reasoning is what changed:

- **Migrations against an empty database is the path CI exercises on every run.**
  Migrations against 5-week-stale prod-shaped data is a path nobody has executed
  once. Any mid-chain failure would be a live debugging session on the only
  production database, during a cutover.
- The value at risk is small enough to name exactly: **16 non-admin messages**
  (§4). 45 of the 64 messages belong to the two admin accounts.
- Characters do not transfer by product decision — the new instance ships its own
  forged characters.

**Deliberately dropped:** chats, messages, character cards, personas, wallets,
analytics, and `twoFactor`. **Deliberately kept:** email, name, verified status,
role, birthdate/gender, ban state, scrypt password hashes and Discord OAuth
links — so every existing user signs in with the password they already have.

This also removes the §11 "catch production up" problem from the runbook: there
is no 871-commit in-place upgrade to rehearse, because prod is replaced rather
than upgraded, and the new schema is built from zero.

### Why a plain data-only dump is safe

Verified, not assumed:

- **No migration between the deployed SHA and `main` DROPs or RENAMEs a column**
  on `user` or `account`. The old schema is a strict *subset* of the new one, and
  `pg_dump` emits explicit column lists, so new columns (`handle`, `bio`,
  `avatar_image_hash`, …) simply take their defaults.
- Old `account` columns match better-auth's canonical set exactly — nothing to
  reconcile against `better-auth@^1.6.13`.
- `account."userId"` → `user.id` is a live FK and `pg_dump` would emit `account`
  first alphabetically, so the script dumps **`user` first, then appends
  `account`**, and imports in one transaction with `ON_ERROR_STOP=1`.

> ### ⚠ Two traps the export surfaced
> 1. **Stale `twoFactorEnabled` is a hard lockout.** The dump carries
>    `twoFactorEnabled = true` for both admins, but the `twoFactor` table
>    (encrypted secret + backup codes) is not carried. Left alone, Better Auth
>    demands a TOTP code at sign-in with no secret to satisfy it — and admins are
>    exactly who `requireAdmin`/`withAdmin` force 2FA on. The import step clears
>    the flag; both admins re-enrol normally afterwards.
> 2. **Import before anyone registers on the new instance.** A new account
>    sharing an email with a carried row violates the unique index. The old
>    admins carry `role='admin'` across, so first-user-becomes-admin is not
>    needed.

Because 2FA is re-enrolled by hand and BYOK secrets are not carried,
**`BETTER_AUTH_SECRET` is no longer on the critical path** — both 2FA users are
the admins (§4). Preserve it anyway (it costs nothing), but the cutover no longer
depends on it.

---

## 1. What is actually running

| Container | Image | Up |
|---|---|---|
| `char-app` | `char-char` | 5 weeks (healthy) |
| `char-postgres` | `pgvector/pgvector:pg18` | 5 weeks (healthy) |
| `char-glitchtip-{web,worker,postgres,redis}` | GlitchTip stack | 5 weeks |
| `sillytavern`, `loob-st` | legacy ST | 6 weeks — **dead weight, drop at cutover** |

- Deployed from **`/root/typescript/loob`** (not `/opt/char`), compose project
  `char`, using a **plaintext `.env.production`** on disk.
- Host: `so-dev-hil`, Ubuntu, up 74 days, disk 25 G / 150 G used (18 %).
- Prod is healthy: `char.chat/api/health` → `{"status":"ok","db":true}`, and
  forcing DNS to `5.78.204.241` returns the same, confirming the documented IP is
  the real origin.

### Deployment drift

| | |
|---|---|
| Deployed SHA | `82e570ced87a` — 2026-07-01 |
| Commits behind `main` | **871** |
| Pending migrations | **97** (`0010` → `0106`) |

### No safety net exists today

- `docker images char-app` returns **nothing**. The running image is tagged
  `char-char` from a plain `compose build`, so none of `deploy.sh`'s env-scoped
  tags (`char-app:<env>-<sha>`) or the `:<env>-previous` rollback alias exist.
  **There is no rollback path.**
- **No backups anywhere on disk** before this audit.
- **Empty crontab** — no nightly backup, no disk alarm, no `health:char`.

---

## 2. Runbook correction — §5 is bigger than it looks

`staging-and-cicd-bringup.md` §5 reads as "verify docker, add an age key, clone
the repo." The box is much emptier than that:

| Item | State |
|---|---|
| `docker` 29.6.0, `git` 2.53.0 | ✅ installed |
| **`node` 24** | ⚠ **installed but unreachable** — `~/.nvm/versions/node/{v24.16.0,v24.19.0}` run by absolute path, but nvm is sourced by no shell init, so `node` is on `PATH` in none (non-interactive, login, or TTY) and `npm`'s `env node` shebang fails |
| `sops`, `age`, `restic` | ❌ not installed |
| age key `~/.config/sops/age/keys.txt` | ❌ missing |
| `/opt/char` | ❌ missing |
| `~/char-ops/{staging,production}/` | ❌ missing (created `production/backups` during this audit) |
| `/etc/ssl/char.chat/` (Origin CA, step 4) | ❌ missing |
| nginx block for `staging.char.chat` (step 11) | ❌ **absent** |
| GitHub Actions runner | ❌ not installed, no service |

> **`deploy.sh` cannot run on this host at all right now.** It shells out to
> `node scripts/check-env.mjs` and `node scripts/check-catalog.mjs` at steps 2/6
> and 3/6, and neither `node` nor `npm` resolves. The fix is a **symlink, not an
> install** — `ln -sf ~/.nvm/versions/node/v24.19.0/bin/{node,npm,npx}
> /usr/local/bin/` — which also makes node reachable from cron and systemd,
> where a shell profile never runs. Wiring nvm into `~/.bashrc` would fix
> interactive shells only and leave `health:char`'s cron silently broken.

nginx confirms trap #27: `/etc/nginx/conf.d/` holds only `char.chat.conf`,
`default.conf` and `sillytavern.conf` — no `staging.char.chat` block, which is
why the staging hostname falls through to prod.

Externally verified as **working**: Cloudflare Access on staging (302 to
`charchat.cloudflareaccess.com`, `auth_status: NONE`) and the Stripe webhook
bypass (`/api/billing/webhook/stripe` → 405 from the origin, no Access redirect).
Progress-log steps 1–3 are genuinely done.

---

## 3. The backup — taken and restore-verified

`scripts/backup.sh` does not exist in the host's 2026-07-01 checkout, so the dump
was taken directly (the same `pg_dump -Fc` that script runs internally).

| | |
|---|---|
| Host copy | `/root/char-ops/production/backups/char-db-20260806-171842-pre-rebuild.dump` |
| Off-host copy | `~/char-prod-recovery/` on the laptop, mode 600 |
| Size | 924 K (custom format — includes avatar `bytea`) |
| SHA256 | `2299fac7e3c1ff862b72f3448bccec3968e6bb4dfd5bae3530ea051cec55b0dc` — **identical on host and laptop** |
| Verified by | full `pg_restore` into scratch DB `char_restore_check`, row counts checked, scratch dropped |

Contents confirmed **from the restored copy**, not the live database:

| Table | Rows |
|---|---|
| `user` | 52 (all with an email) |
| `twoFactor` (encrypted secret + backup codes) | 2 |
| `account` — password hashes | 51 |
| `account` — OAuth (Discord) | 2 |
| `user_secret` (BYOK) | 2 |
| admins | 2 |

### The credentials export — already taken and tested

`scripts/carry-credentials.sh export` was run against live prod (read-only) to
prove the dump is well-formed before cutover day:

| | |
|---|---|
| File | `~/char-prod-recovery/credentials-2026-08-06.sql` (mode 600) |
| Size | 29 K, 2 `COPY` blocks |
| Order verified | `"user"` at line 26, `account` at line 113 — correct for the FK |
| Rows | 52 users / 22 verified / 2 admins / 51 password logins / 2 OAuth / **0 orphaned accounts** |

Re-export on cutover day if anyone signs up in the meantime.

### ⚠ The secret that is no longer critical (but keep it anyway)

**`CHAR_SECRETS_KEY` is not set in production at all.** Per `secret-box.ts:22` it
falls back to `BETTER_AUTH_SECRET`, so on this instance **one secret encrypts
everything**:

- both users' **TOTP secrets and backup codes** — Better Auth `symmetricEncrypt`,
  `two-factor/index.mjs:90,124`
- both **BYOK provider keys** in `user_secret`
- the managed catalog credentials

If the new instance generates a fresh `BETTER_AUTH_SECRET`, the dump restores
perfectly and **all of that decrypts to garbage** — both 2FA users locked out of
`/admin` (admins must be enrolled), BYOK keys dead. A database backup cannot save
you here, because it stores ciphertext.

- [ ] **Carry `BETTER_AUTH_SECRET` verbatim** from `~/char-prod-recovery/env.production.LIVE`
      into the new instance's env file.
- [ ] Put it in the **password manager** — right now the only copies are one host
      file and one laptop file.

Password hashes are unaffected (scrypt, no app secret). Sessions will invalidate;
everyone signs in again.

### Still only on that box

- `data/char-models.yaml` — the managed catalog with real provider credentials,
  gitignored, never backed up. `deploy.sh` hard-fails without it.
- The rest of `data/` — only Postgres was dumped.

---

## 4. The user base — what is actually worth carrying

52 accounts. June was a bot burst; July was real:

| Month | Signups | Verified |
|---|---|---|
| 2026-06 | 41 | 11 |
| 2026-07 | 11 | **11** (100 %) |

June's unverified 30 are disposable domains (`a7gi.ru`, `emailinbo.live`,
`sigizmundgrp.com`), nearly all created on 2026-06-02. **The genuine user base is
the 22 verified accounts.**

### Depth of use, across all 22 verified users

| Bucket | Users |
|---|---|
| Sent metered AI turns | **1** |
| Chatted, no metered turn | 11 |
| Added a character only | 1 |
| Browsed only (analytics events) | 5 |
| No activity at all | 4 |

### System-wide totals

| | |
|---|---|
| Chats / messages | 25 / 64 |
| Character cards | 78 |
| **Metered turns** | **4** |
| Wallets | 7 |
| **Top-ups (real money)** | **0** — no money has ever moved |
| Analytics events | 663 |

### Last 30 days — 5 signups, all verified

| User | Joined | Chats | Msgs | Chars | Turns | Last seen |
|---|---|---|---|---|---|---|
| `ta***@gmail.com` | 07-13 | 2 | 4 | 3 | 0 | 07-13 |
| `wa***@gmail.com` | 07-11 | 2 | 2 | 2 | 0 | 07-13 |
| `ga***@gmail.com` | 07-10 | 0 | 0 | 0 | 0 | 07-11 |
| `li***@gmail.com` | 07-12 | 0 | 0 | 0 | 0 | 07-12 |
| `de***@email.com` | 07-25 | 0 | 0 | 0 | 0 | **never** |

Two chatted; two browsed and left; the most recent verified their email and then
produced no analytics events at all. **Nobody returned for a second session.**

### When the system last saw use

| Signal | Last |
|---|---|
| Metered turn | 2026-07-02 |
| Chat message | 2026-07-13 |
| Analytics event | 2026-07-23 |
| Session created | 2026-07-25 |

**4 metered turns against 64 messages** suggests inference was mostly failing or
unconfigured on this stale build — consistent with everyone leaving after one
session. Worth confirming on the new instance rather than assuming the funnel is
the problem.

---

## 5. Where the user data lives

PII is **deliberately not in this repo**. The full export is on the laptop only:

| File | What |
|---|---|
| `~/char-prod-recovery/users-2026-08-06.csv` | all 52 users — email, name, verified, 2FA, role, registered, auth providers, chats, messages, characters, metered turns, BYOK, last seen |
| `~/char-prod-recovery/char-db-20260806-171842-pre-rebuild.dump` | the full database |
| `~/char-prod-recovery/env.production.LIVE` | the live prod env — **holds `BETTER_AUTH_SECRET`** |

Directory is mode 700, files mode 600. It is outside the repository and must stay
that way. Back it up somewhere durable — it is currently the only off-host copy.

---

## 6. What to do next

1. **Nothing to prod.** It keeps running as-is until the swap.
2. `BETTER_AUTH_SECRET` → password manager (§3), today.
3. Pull `data/char-models.yaml` off the host before anything else changes.
4. Continue the bring-up runbook from step 4 (Origin CA), with §5's real install
   list: **node**, sops, age, restic.
5. **Rehearse the credential carry on staging** once staging is up — import into
   the staging database and confirm a known account can sign in with its old
   password. This is the whole cutover risk, and it costs one command:
   ```bash
   scripts/carry-credentials.sh import char-staging-postgres credentials-2026-08-06.sql
   ```
6. At cutover: re-export from prod (fresh signups), import into the new instance
   **before anyone registers**, stop `sillytavern` + `loob-st`, repoint nginx,
   re-enrol both admins' 2FA.
7. Expect every carried-over user to hit `/onboarding` once — `needsOnboarding`
   requires `handle`, which does not exist in the old schema. The 14 who already
   have birthdate + gender owe only the handle step; the other 8 verified users
   owe all three.
8. Optional: tell the 22 verified users. You have their addresses in
   `users-2026-08-06.csv`.
