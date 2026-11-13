# Deploying char to a server

This guide hosts char with Docker behind **your existing host nginx** (you
terminate TLS). `char.chat` is used as the example domain throughout —
substitute your real domain everywhere it appears (nginx `server_name`,
`BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, smoke-test URLs).

The stack runs two containers on a private network:

| Container | Role | Exposure |
| --- | --- | --- |
| `char-app` | Next.js app (inference, secrets, characters, vectors — all native) | **127.0.0.1:3000** only (host nginx proxies to it) |
| `char-postgres` | Auth + billing/usage + pgvector vector memory | **internal network only** — never published |

`https://char.chat` → host nginx → `127.0.0.1:3000` → char → (internal) Postgres.

> **The live deployment also sits behind Cloudflare** (owner-confirmed 2026-07-26) —
> this guide describes the origin only. That extra hop is not cosmetic: it changes
> `CHAR_TRUST_PROXY_HOPS` (§ env table below) and it is where the geo-block, R2, and
> cache purging live. **Read [`cloudflare.md`](cloudflare.md)** before changing
> anything about proxying, rate limiting, or client IPs.

Persistent data lives in named Docker volumes: `char-pgdata` (Postgres — persona
avatars included; character avatars live in R2 with the generated images, §0
"Avatars → the blob store") and `char-data` (encrypted BYOK secrets, instance admin
settings, the `char-models.yaml` catalog seed).

**Deploy order at a glance** (each step is a section below):

1. Fill in `.env.production`
2. `docker compose ... up -d --build`
3. Create the auth tables (one-time `better-auth` migrate)
4. Point host nginx at `127.0.0.1:3000`
5. Register yourself first → you're the admin
6. Optional: admin settings, public library, backups, error monitoring (§8)

> **One compose file unless told otherwise.** Every command in this guide uses
> `-f docker-compose.prod.yml` and nothing else. Error monitoring (§8) is the *only*
> opt-in that adds a second file (`docker-compose.glitchtip.yml`). If you weren't asked
> to set up monitoring, skip §8 entirely and never reference that file — the deploy is
> complete without it.

---

## 0. Agent runbook (read this first)

If you're an AI agent told to "deploy", this is the executable path. Run from the
repo checkout on the server, with `.env.production` already filled in.

**Re-deploy an existing instance (the common case):**

```bash
git pull
# One gated command — deploy.sh runs the whole ordered sequence:
#   1/8 decrypt env (.enc via sops, transient)
#   2/8 check:env + LIVE preflights: Stripe + Discord (billing webhook ping;
#       bot token: a read-only GET of the guild, when DISCORD_BOT_TOKEN is
#       set — 401/403/404 blocks) + PhotoDNA block only on
#       a PROVEN misconfig (a vendor outage warns); GlitchTip + Langfuse
#       (self-hosted) block on ANY failure incl. unreachable — the boot gate
#       would refuse those containers anyway. PhotoDNA runs only when
#       CHAR_CSAM_PROVIDER=photodna: a synthetic JPEG must come back
#       Status 3000 / IsMatch=false; a 401/403 key blocks. R2: a probe
#       object is put, read back byte-for-byte and deleted with the env's key
#       (any 4xx / unresolvable or TLS-refusing endpoint blocks; under
#       production a bucket, R2 key or RESTIC_REPOSITORY shared with staging
#       blocks). NOWPayments (when set): GET /v1/merchant/coins must 200;
#       401/403 (wrong or sandbox key) blocks
#       3/8 check:catalog (+ live Novita key auth on the image catalog:
#       401/403 blocks, a Novita outage warns — vendor doctrine; + the Runpod
#       preflight: GET <endpoint>/health with credentials.runpod — 401/403 or a
#       404'd endpoint id blocks, unhealthy workers warn, an outage warns)
#   4/8 PRE-MIGRATION BACKUP (unconditional — no skip flag; a backup failure aborts)
#   5/8 MIGRATION REHEARSAL — restores the backup just taken into a scratch DB and
#       runs the new migrator image against it; a migration that would fail on
#       live data fails HERE, with the live DB untouched and the old app serving
#   6/8 build (image tagged char-app:<env>-<git-sha>) + migrate (one-shot service; failure
#       stops the app from ever starting — the OLD container keeps serving, see
#       "Migration safety" below) + start; then the decrypted catalogs are synced
#       into char-data and BOTH catalogs (char + image) are FORCE-re-imported
#       into Postgres (git is their source of truth — /admin/models edits are
#       overwritten)
#   7/8 health gate
#   8/8 RELEASE SMOKE (import of the embedding library inside the running image,
#       then scripts/smoke-release.mjs against the origin: deployed SHA
#       on /api/health, pages render, referenced static assets serve, unauth API → 401)
./scripts/deploy.sh .env.production.enc   # plaintext .env.production also still works
# Edge half. NOTE: everything deploy.sh probes is the ORIGIN — it bypasses
# Cloudflare entirely and says nothing about the edge. verify:edge covers that.
docker compose -f docker-compose.prod.yml ps
npm run verify:edge -- --url https://<your-domain>   # topology + trusted-proxy hops
# The smoke also runs standalone, against any base:
#   npm run smoke:release -- --base https://<your-domain> --sha $(git rev-parse --short=12 HEAD)
```

**Privacy pass sweep:** `CHAR_PRIVACY_PASS_INTERVAL_MS` must NOT be `0` while `CHAR_PRIVATE_CHATS` is on (`check:env` warns) — compose defaults it to hourly; see §8-area "Private chats LAUNCH FLAG".

**Switching payment methods** is an env edit, not a code change: set
`CHAR_PAYMENT_RAILS` (`stripe,nowpayments` | `stripe` | `nowpayments` | `none`)
with `npm run env:edit -- .env.<env>.enc`, run `npm run check:env -- <decrypted
file>` (or let deploy.sh step 2/8 do it), and redeploy. A rail you switch off
keeps settling in-flight payments as long as its keys stay in the file.

**Prompt templates ship themselves.** App boot runs `syncPrompts()`
(`docs/architecture/prompts.md` §sync): code changes to `TASK_DEFS` templates
propagate as appended, audited versions; a task whose active version was
admin-edited is HELD (warned in the app logs as "draft vN already saved —
activate or ignore in /admin/prompts") and never clobbered. Inspect any env
with `npm run prompts:sync -- --dry-run`; no deploy.sh step needed. Sync
failures, HELD tasks, and tasks with no active version also report to
GlitchTip (scope `prompt-sync`), and the release smoke (step 8) FAILS the
deploy if `/api/health` reports any task without an active prompt
(`prompts.missing`).

### Migration safety — why a failed migration cannot take the site down

Three layers, in the order they fire:

1. **Rehearsal (step 5/8).** The pre-deploy backup — real production data,
   seconds old — is restored into a scratch DB (`char_rehearsal`, inside the
   env's own postgres container, dropped afterwards either way) and the SAME
   migrator image the deploy is about to use runs against it
   (`scripts/rehearse-migration.sh`). The failure mode staging can't catch — a
   constraint violated by one legacy row, a backfill wrong at real scale —
   fails here, before anything live is touched. Side effect: every deploy
   proves its backup actually restores.
2. **Compose ordering (step 6/8).** The app depends on
   `migrate: service_completed_successfully`, and compose only recreates a
   dependent after its dependencies complete — so if the live migrate fails
   anyway, the OLD app container was never stopped and keeps serving on the old
   schema. `up` exits non-zero; deploy.sh prints the migrate log and aborts.
3. **The unconditional backup + `:previous` image tag** for the residual case
   (a migration that *succeeds* but is wrong): `scripts/restore.sh` +
   `GIT_SHA=previous $DC up -d --no-build char`.

What these layers can NOT absorb: a **destructive** migration (dropping or
renaming a column the running code still reads) breaks the old app the moment
it commits — and breaks `:previous` as a rollback target too. Ship those
expand-contract: deploy N adds the new shape and code that handles both;
deploy N+1 (after N is verified live) drops the old shape. Plain additive
migrations need no ceremony.

### Release verification — before a prod deploy

Prod deploys are a deliberate act; this checklist is what earns one.

1. **CI green** on the commit (typecheck, lint, guards, DB suites + the
   `test:db-residue` guard).
2. **Staging runs the same SHA** (push to `staging` auto-deploys; staging's
   deploy.sh runs the identical 8 steps, so rehearsal + smoke already passed
   against staging data).
3. **Golden path, by hand, on staging** (~10 min — catches the class no probe
   can, like 0024's "a broken handle claim locks out every user"):
   - sign in with a real account; if the release gates existing users through
     anything new (onboarding step, handle claim, consent), complete it
   - open an existing chat, send one message on the cheapest managed model
     (reserve → inference → settle), check the wallet moved sensibly
   - exercise whichever surface the release touched (create/publish/generate)
   - open Discover logged out + one public page (`/c/…`)
   - sign in as admin (2FA) and load /admin (308s to /admin/users) + the moderation queue
   - check GlitchTip for anything the pass just threw
4. **Deploy prod** — steps 1–8 gate it; a failure at any step leaves the old
   version serving.
5. **Watch the first minutes**: `docker compose logs -f char` + GlitchTip for
   10–15 min. The fast exit is `GIT_SHA=previous … up -d --no-build char`.

Do **not** run migrations by hand before `deploy.sh` — the pre-migration backup
lives inside the script (step 4/6), so a manual migrate would run against an
un-backed-up database. The compose `migrate` service already orders
postgres-healthy → migrate-succeeded → app-start.

- ⚠ **The community-handle release (migration 0024) gates EVERY existing user once.**
  `needsOnboarding()` now includes `handle IS NULL`, and every pre-existing account
  has a NULL handle, so on first load after this deploy every user — including you —
  is redirected to `/onboarding` to claim a handle. That is the intended one-time
  prompt (community architecture §2), but it means **a broken claim path locks the
  entire user base out of the app**, not just out of publishing. So immediately after
  this deploy: sign in as a real account and claim a handle end-to-end before
  announcing anything. If it fails, the fast unblock is to set a handle directly
  (`UPDATE "user" SET handle = '<something>' WHERE id = '<id>'` — the DB is the only
  writer besides the route) while you fix forward; rolling back 0024 discards every
  handle already claimed and handles are permanent by design, so prefer fixing
  forward. Support load is one-time per user.
- **Migration 0025 (`generated_image`) is additive and inert.** It adds one empty
  table for the image generator (community slice 2); nothing writes to it until
  generation ships, and no existing table is touched. The new `CHAR_R2_*` /
  `CLOUDFLARE_*` vars are **optional right now** — leave them blank and the deploy
  is unaffected (`check:env` warns, doesn't fail). Wire them before enabling image
  generation: §8 "Generated-image storage (Cloudflare R2)".
- ⚠ **The `/u/[handle]` public profile is in this release.** It is the first
  logged-out-reachable page beyond Discover, and the owner gated it on the
  **Cloudflare geo-block for the UK + US age-verification states being live**
  (`docs/operations/cloudflare.md`, community architecture §11). Merging it to
  `main` does NOT ship it — production deploys are a deliberate act
  (`workflow_dispatch` / this runbook). **Confirm the geo-block before you run
  this deploy**, not before you merge.
- A release note mentioning an **auth**-schema change → also run the Better Auth
  migrate one-off (§4). A `NEXT_PUBLIC_*` change only takes effect on this rebuild
  (baked at build time) and must be wired as a Dockerfile ARG + compose build arg
  (§2) or it's silently empty in prod. Likewise every **runtime** var must be
  forwarded in the compose app service's explicit `environment:` map (there is no
  `env_file:` — an unlisted var is **silently dropped** and the container runs on
  code defaults while `check:env` reports green). Both contracts are enforced by
  `npm run test:env-contract` (also part of `npm test`): it fails if a documented
  var the app reads is missing from the compose wiring, or if src/ reads an env
  var documented nowhere.
- **If error monitoring (§8) is enabled**, this stack runs two compose files —
  replace `./scripts/deploy.sh` with the two-`-f` `up` command in §9, and never
  run with a single `-f` while GlitchTip is up.
- **If the Langfuse trace platform (§8) is enabled**, it is a SEPARATE compose
  project (`-p char-langfuse`, its own overlay env file) — not part of the app
  stack. Bring it up and let it self-migrate to healthy BEFORE you flip
  `CHAR_PROMPT_PLATFORM=langfuse` and rebuild the app. `check:env` (run by
  `deploy.sh`) **hard-fails** if the flag is on with a missing key, a `*.langfuse.com`
  host, or an `.env.langfuse.production` overlay still carrying a dev-default secret.
  Leave the flag blank and this is a no-op — the app makes zero Langfuse calls.
- **Managed catalog (item #17):** the catalog's source of truth is now Postgres.
  Migration `0013` (applied in step 1) just adds the `char_catalog` table. The new
  app **auto-seeds** it from `data/char-models.yaml` on first boot (credentials
  encrypted); until then reads fall back to the YAML, so managed inference stays up
  the whole time — **no extra step, zero downtime**. Thereafter edit via `/admin/models` →
  "Char models"; push a later YAML hand-edit with `npm run catalog:seed -- --force`.
  *(Superseded 2026-10-12: every `deploy.sh` run force-re-imports the env's
  encrypted catalog, so the YAML in git wins and admin edits last until the
  next deploy.)*
  Requires `CHAR_SECRETS_KEY`/`BETTER_AUTH_SECRET` (already set for BYOK).
- **Avatars → the blob store (history, 2026-10; design:
  `docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md`
  §5.1).** Character avatars moved out of the `character_avatar` `bytea` table
  (~12 GB of MB-scale creator renders) into R2 as `<sha256>.avatar` — the same
  bucket, posture and durability as generated images; persona avatars stay
  `bytea`. The table is dropped by migration
  **`0106_drop_character_avatar`**, which **RAISES while any row remains**: an
  environment must have been copied, verified and pruned by the dual-read
  release FIRST, or this deploy fails at the guard (no data lost, but a broken
  deploy). The order, and the `avatars:migrate` runbook for an environment that
  has not been pruned yet (it lives in this file at the dual-read merge
  `1939ab459`, the last commit that has the script): §Rollout order of
  `docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md`.

- **The ops wrapper (one-off `scripts/` runs in prod).** The app container is
  the Next standalone bundle and cannot run a `scripts/` file, so one-offs run
  in a throwaway container with the repo checkout, `.env.production`, the
  internal network and the `char-data` volume:

  ```bash
  PGPW="$(grep '^POSTGRES_PASSWORD=' .env.production | cut -d= -f2-)"
  docker run --rm --network char_internal --env-file .env.production \
    -e DATABASE_URL="postgres://char:${PGPW}@postgres:5432/char" \
    -v "$PWD":/repo -v char_char-data:/repo/data -w /repo node:20-alpine \
    sh -c "npm ci --no-audit --no-fund && npm run <script>"
  ```

- **Card body hashes (migration `0089`, 2026-09-15):** `character_card.body_hash`
  is the publish duplicate gate's "same character, any name" predicate, computed
  in TS (`cardBodyHash`) at every card write. `0089` is **additive** (nullable
  column + index) and the new app **auto-backfills** older rows at boot
  (`body-hash-backfill.ts`, idempotent, NULL rows only). Until it lands the gate
  still refuses an exact-card clone (its `card_id` floor), so there is no unsafe
  window — but for a verifiable deploy run it once explicitly and confirm a second
  run hashes `0`:

  ```bash
  # the ops wrapper above, then:
  npm run cards:backfill-body-hash
  # → "N hashed, M unparseable (left NULL)"; second run → "0 hashed"
  ```

- **Retired image model (or a `SEED_MAX` change):** a `creator_cast_member` row
  freezes its portrait model + seed, so after disabling an image catalog model
  or lowering `SEED_MAX`, sweep the stranded rows. Report first (read-only),
  review the table, then repair:

  The app container (`char-app`) is the Next standalone bundle — it cannot run
  a `scripts/` file — so use the ops wrapper above (repo checkout +
  `.env.production`, the `char-data` mount):

  ```bash
  # the ops wrapper above, then:
  npm run ops:cast-sweep                 # report only
  npm run ops:cast-sweep -- --apply      # repair
  # flags: --user <email|id>  --wait <seconds>  --all (also list rows needing no action)
  ```

  `--apply` re-fires each failed portrait through the retry path — **one
  platform-paid render per failed row** — waits for verdicts, then flips any
  draft that still satisfies the ready gate to `ready` with the portrait left
  failed. Rows it must not touch (an unpaid build — a retry would re-reserve the
  user's wallet) are `no_action`, never a failure. A **non-zero exit** means a row
  it TRIED to repair is still broken, or the run could not start (no
  `DATABASE_URL`); read its line in the output and fix by hand
  ([manual SQL: cast audit §6](../roadmap/engineering/cast-page-ux-audit-2026-09-16.md#6-re-runnable-evidence-queries)).

**Before step 2, diff for new env vars** — `git pull` can bring in vars added to
`.env.production.example` since your `.env.production` was last filled in. These
often ship with a working `${VAR:-default}` fallback in the compose file, so
`check:env` (which only validates *required* vars) stays silent and the deploy
succeeds on the default without you ever deciding whether that default is right:

```bash
diff <(grep -oE '^[A-Z0-9_]+' .env.production.example | sort) \
     <(grep -oE '^[A-Z0-9_]+' .env.production | sort)
```

For every key `.env.production.example` has that `.env.production` doesn't
(the `<` lines): read that var's comment block in `.env.production.example` for
what it does, note whether the compose file gives it a default, form a
recommendation (keep the default / set a value, and why), and **ask the user**
for each one rather than silently deploying on the default — do not just list
them and proceed. Only skip asking for a var a release note explicitly marks
optional-and-fine-to-leave-blank.

**Fresh install:** §1 → §2 → §4 (`db:setup` one-off, required on an empty DB) →
§3 (`./scripts/deploy.sh`) → §5 (nginx) → §6 (first user = admin) → §7 (smoke).

**STOP and ask the user first** before: enabling error monitoring (§8), wiping
any volume (§11 destructive), or anything a release note flags as manual.

---

## 0b. CI/CD: staging, secrets custody, rollback (design: docs/archive/cicd/cicd-devops-proposal.md)

> **Standing the pipeline up for the FIRST time?** Use
> [`staging-and-cicd-bringup.md`](../archive/cicd/staging-and-cicd-bringup.md) — the ordered,
> self-contained, checkbox-driven runbook (blockers → keys → Cloudflare → GitHub
> → server → nginx → env → deploy → verify → monitoring → prod catch-up). This
> section stays the *reference* for the same ground; that one is the *sequence*.

### Branch model & triggers

| Branch | CI | Deploy |
|--------|----|--------|
| feature branches / PRs | full CI | never |
| `main` | full CI on every push | **manual** to prod: `deploy-prod.yml` via *workflow_dispatch*, or `./scripts/deploy.sh` on the host |
| `staging` | CI-lite (tsc, lint, route-guard) | **automatic** to staging (`deploy-staging.yml`, self-hosted runner) |

`staging` is a deploy *pointer*, not a merge station: `git push origin
main:staging` (or any branch → `staging`, force-push fine) means "run this on
the staging host now". Auth-surface PRs additionally trigger the nightly
workflow's security-gate steps (2FA + onboarding) per-PR. UI PRs (`src/app`,
`src/components`, `globals.css`, the visual harness) and a nightly cron also
run `visual.yml`, the screenshot gate: five `ubuntu-latest` jobs (one per
viewport) comparing every page against `tests/visual/__screenshots__/`, with
the diff triplets uploaded as artifacts on failure
(`docs/testing/visual-regression.md` §6.3; never the self-hosted runner).

### Env-file custody (SOPS + age)

The real env files are committed **encrypted**: `.env.production.enc`,
`.env.staging.enc` (names plaintext → `git diff` shows *which* var changed;
values AES-256-GCM). Access = possession of the project age key, which lives in
exactly three places: laptop `~/.config/sops/age/keys.txt` (macOS sops also
reads `~/Library/Application Support/sops/age/keys.txt` — symlink it), the
deploy host's same path, and the password manager (recovery copy). Never in
GitHub secrets, never in the repo.

- **Edit**: `npm run env:edit -- .env.production.enc` (decrypt → `$EDITOR` →
  re-encrypt on save; commit like any file). The dotenv `--input-type`/
  `--output-type` flags matter — always go through `env:edit` or `deploy.sh`.
- **Deploy**: `deploy.sh` decrypts to a `chmod 600` tempfile and removes it on
  exit — plaintext never persists.
- **Rotating a compromised secret**: rotate **at the provider**; git history
  keeps old ciphertext decryptable to key-holders forever, so re-encrypting
  alone fixes nothing.
- **Cross-env drift**: `npm run config:diff` (variable *names* only, no values).

### One-time host setup (staging + runner)

> **Settled decisions** (2026-08-06, owner): staging is **`staging.char.chat`**
> on the **same host as prod** (5.78.204.241), closed with **Cloudflare Access**
> rather than nginx basic auth, and built at **full service parity with prod** —
> its own R2 bucket, its own Resend sender, Stripe **test-mode** keys, its own
> Discord OAuth app. Parity is the whole point: staging exists so a prod deploy
> is boring, and a staging that stubs out half the integrations can't tell you
> that. Everything below assumes those four choices.
>
> **Three ways this bites you silently:**
>
> 1. **Cloudflare Access blocks machine callers, not just people.** Access
>    intercepts *every* request to the hostname and 302s it to a login page —
>    including Stripe's webhook POST to `/api/billing/webhook/stripe`, which
>    Stripe records as a delivery failure with no hint why. Add an Access
>    **bypass policy** for that path before registering the test-mode webhook,
>    and a **service token** for anything else scripted (`npm run verify:edge`
>    goes through the edge; `deploy.sh`'s health gate does not — it polls the
>    container healthcheck on the origin, so it is unaffected). Browser flows
>    (Discord OAuth callback, Resend verification links) are fine: the browser
>    already carries the Access cookie.
> 2. **`CHAR_TRUST_PROXY_HOPS` must be re-derived for staging, independently.**
>    An orange-clouded `staging.char.chat` needs **2**; grey-clouded needs 1. The
>    failure is silent in both directions — too low and `clientIp()` returns
>    Cloudflare's edge IP, so per-IP rate limits bucket every visitor together;
>    too high and it trusts a client-supplied header. Run cloudflare.md task 0
>    against staging on its own; do not copy prod's number on faith.
> 3. **WAF custom rules are ZONE-wide.** A geo-block written for `char.chat`
>    covers `staging.char.chat` too (usually what you want) — but a rule scoped
>    to the prod hostname with `http.host` leaves staging completely ungated.
>    Decide which, explicitly.
>
> Staging must also be **un-indexable** (it serves the same adult content) and
> must never share an R2 bucket, a Stripe key, or a database with prod — that is
> what turns a staging mistake into a prod incident.

1. **Age key onto the host**: append the project's `AGE-SECRET-KEY-…` line (from
   the password manager) to `~/.config/sops/age/keys.txt` (`chmod 600`) for the
   user that runs deploys. Install `sops` (and `age`) on the host.
2. **Staging plumbing**: DNS record for the staging domain → this host; an nginx
   server block mirroring §5 but `proxy_pass http://127.0.0.1:3001` + its own
   cert; fill the real staging domain into `.env.staging.enc` (`env:edit` —
   `check:env` blocks deploy while `CHANGE_ME` remains). Staging's isolation
   from prod on the same host is entirely `COMPOSE_PROJECT_NAME=char-staging`
   (own volumes/network) + `CHAR_CONTAINER_PREFIX=char-staging` (own container
   names) + `CHAR_HTTP_PORT=3001`, all inside `.env.staging.enc`. Test-mode
   Stripe keys + a staging Discord OAuth app only — `check:env` refuses
   `sk_live_` under `CHAR_ENV=staging`.

   > **Host port map** (everything binds loopback-only; nginx maps each domain
   > to its port, and the two domains differ — staging is NOT a path on prod):
   >
   > | Port | Stack | Set by |
   > |------|-------|--------|
   > | 3000 | prod app | `CHAR_HTTP_PORT` in `.env.production.enc` |
   > | 3001 | staging app | `CHAR_HTTP_PORT` in `.env.staging.enc` |
   > | 8000 | GlitchTip | `GLITCHTIP_HOST_PORT` (one shared instance) |
   >
   > Postgres publishes **no** host port in either stack, so the two databases
   > can't collide. `CHAR_HTTP_PORT` is **required, never defaulted**, once
   > `CHAR_ENV` names a real environment: two env files both leaving it unset
   > would both bind 3000, and the collision surfaces at `docker compose up` —
   > *after* the pre-deploy backup and the image build. `check:env` fails first.

   Image tags are env-scoped too (`char-app:<env>-<sha>`), because the two
   stacks share this host's docker daemon and `NEXT_PUBLIC_*` is baked in at
   build time — a bare `:<sha>` would let whichever env built last overwrite the
   other's image, and a `--no-build` rollback would serve the wrong
   environment's Turnstile key and Sentry DSN.
3. **Self-hosted runner** (deploy jobs only): GitHub repo → Settings → Actions →
   Runners → New self-hosted runner; install under a dedicated user with docker
   group + the age key; add the label **`deploy-host`**; run as a systemd
   service (`./svc.sh install && ./svc.sh start`); restrict the runner to this
   repo. **Invariant: nothing PR-triggered ever runs on this runner** — CI runs
   on GitHub-hosted runners only (a PR's code executing on the box that holds
   prod secrets would be game over). Keep the repo private.
4. Workflow-driven deploys keep state OUTSIDE the runner workdir, because
   `actions/checkout` cleans it and because `.gitignore`d files are never in a
   fresh checkout at all. Two paths, both set in the workflow env:
   - `BACKUP_DIR=~/char-ops/<env>/backups` — backups + `deploys.log`.
   - `CATALOG_FILE` — **usually unnecessary since 2026-08-07**: the catalog is
     committed sops-encrypted as `data/char-models.<env>.enc.yaml` (`.sops.yaml`
     ciphers the whole `credentials` block; edit with
     `npm run catalog:edit -- data/char-models.<env>.enc.yaml`). When that file
     exists, `deploy.sh` decrypts it transiently, runs the pre-flight gates
     (reasoning-reserve, structured-output, context-window, negative-margin)
     against it, and after `up` syncs it into the `char-data` volume as
     `data/char-models.yaml`, where `CHAR_MODELS_CONFIG` resolves inside the
     container, then force-re-imports it into Postgres through the migrator
     image (`catalog:seed -- --force`, the env's `CHAR_SECRETS_KEY`). A host-path
     `CATALOG_FILE` override is validated and synced but NOT re-imported. Setting `CATALOG_FILE` to a host path still overrides (the old
     `~/char-ops/<env>/char-models.yaml` contract).
     **A task pinned to a model the env's catalog lacks is a real failure mode**
     — the per-env encrypted catalogs are edited separately from the code that
     pins models, so adding a branded model to `data/char-models.yaml` (the dev
     seed — **gitignored**, local only) does NOT put it in staging or prod. Add
     it to `data/char-models.staging.enc.yaml` and to whatever prod resolves
     (its own `.enc.yaml` or the `CATALOG_FILE` host path), or the task fails per
     call at run time. Since 2026-08-12 the release smoke
     blocks that: `/api/health` reports `prompts.unresolved` and
     `scripts/smoke-release.mjs` fails the deploy on it, naming the tasks.
     (Currently load-bearing for `char-concept`, the Character Creator's
     suggestion writer.) No encrypted file, no
     `CATALOG_FILE`, **and** no `OPENROUTER_MANAGED_KEY` = a real BYOK-only
     deploy and the check stays a no-op; a managed key with no catalog fails
     the deploy. The image-generation catalog
     (`data/image-models.<env>.enc.yaml`, Novita key) rides the same
     decrypt-and-sync path when present — it has no pre-flight validator, and
     without it image generation fails per-request with a refund.
5. **Node on the runner**: the deploy jobs install Node via `actions/setup-node`
   with `node-version-file: .nvmrc`, so the host's own Node version is
   irrelevant (the pre-flight checks and `npm ci` run on the host; only the app
   build is in Docker). `.nvmrc` is the single source for CI, the deploy
   pre-flight, and the Dockerfile's `ARG NODE_VERSION` — `npm run
   test:node-version` (in `test:guards`) fails if any of them drift, which they
   had: `.nvmrc` said 20 and the workflows pinned 22 while the runtime image was
   already 24, so CI was validating the app on a Node it never runs on. The
   runner user still needs docker group membership, `git`, `sops`, and the age
   key.

### Rollback runbook

Rollback drives `docker compose` directly (deploy.sh only rolls *forward*), so
if the host has no plaintext env file, decrypt transiently first and use that
path as `--env-file`:

```bash
sops -d --input-type dotenv --output-type dotenv .env.production.enc > /tmp/char-env \
  && chmod 600 /tmp/char-env   # rm it when done
```

1. **App-only rollback** (bad code, schema fine — the common case):
   ```bash
   GIT_SHA=previous docker compose --env-file /tmp/char-env \
     -f docker-compose.prod.yml up -d --no-build char
   ```
   Image tags are **env-scoped**: `char-app:<env>-<sha>`, plus the alias
   `char-app:<env>-previous` that `deploy.sh` stamps on the running image before
   every build. The `<env>` half comes from `CHAR_ENV` in the env file you pass,
   so the same command rolls back staging or prod depending on `--env-file` —
   and staging can never hand prod its image. `deploy.sh` keeps the last 5 SHA
   tags **per environment** (`docker images char-app`); any of those SHAs works
   as `GIT_SHA=<sha>`. Verify: `curl .../api/health` shows the expected
   `version`.
2. **Schema rollback too** (migration was the problem): restore the
   SHA-stamped pre-deploy backup, then roll the app back:
   ```bash
   ls -1t <BACKUP_DIR>/char-backup-*-pre-deploy-production-*.tar.gz | head -1
   # scratch-verify first, then restore per §10 / docs/operations/backups.md:
   ./scripts/restore.sh <that-archive>
   GIT_SHA=<pre-deploy-sha> docker compose --env-file /tmp/char-env \
     -f docker-compose.prod.yml up -d --no-build char
   ```
   The pre-deploy SHA is in the archive name; `deploys.log` (in `BACKUP_DIR`)
   is the append-only history of what went out when.
3. **Breaking-change rehearsal** (do this BEFORE scary prod migrations):
   restore the latest prod backup into staging's database, push the branch to
   `staging`, watch the migrate service run against prod-shaped data. Note:
   staging then holds real user data (PII) — it must stay as locked down as prod.

### Off-host backups, disk alarm, failure notifications (host cron)

`scripts/offsite-backup.sh` pushes the local backup archives to an encrypted
restic repository (Backblaze B2; any restic backend works) with a
keep-daily/weekly/monthly prune policy and a 1% read-data integrity check.
`scripts/disk-alarm.sh` is the pre-Grafana disk tripwire. Both read their
config (`RESTIC_*`, `B2_*`, `DISCORD_OPS_WEBHOOK_URL`, `DISK_ALARM_THRESHOLD`
— see `.env.production.example`) from the encrypted env file via
`sops exec-env`, and both ping the Discord ops webhook on failure
(`scripts/notify-discord.sh` — a deliberate no-op when the webhook is unset).

One-time: install `restic` on the host; create the B2 bucket + a bucket-scoped
application key; generate `RESTIC_PASSWORD` (`openssl rand -hex 32`) and store
it **in the password manager too** — losing it makes every offsite snapshot
unreadable. Give each env its OWN repository path (`b2:char-backups:staging` vs
`…:prod`): `offsite-backup.sh` prunes by `--tag char` with no env, so a shared
repo lets staging's churn evict prod's snapshots (`check:r2` refuses a shared
`RESTIC_REPOSITORY` under `CHAR_ENV=production`). Then `env:edit` the values in
and add the cron lines.

Two traps break the naive `sops exec-env .env.production.enc …` form:
`sops exec-env` infers the format from the extension and cannot parse `*.enc`
(it has no `--input-type`), so point it at a `.env`-suffixed symlink; and
`BACKUP_DIR` must be the dir the nightly `backup.sh` line writes to. The
working lines (root's crontab; `crontab -l` on the host is the truth):

```cron
# one-time: ln -s /opt/char/.env.production.enc /root/char-ops/production.env
37 4 * * *    cd /opt/char && sops exec-env /root/char-ops/production.env 'env BACKUP_DIR=/root/char-ops/production/backups ./scripts/offsite-backup.sh' >> /root/char-ops/production/offsite.log 2>&1
17 4 * * *    cd /opt/char && sops exec-env /root/char-ops/staging.env 'env BACKUP_DIR=/home/runner/char-ops/staging/backups ./scripts/offsite-backup.sh' >> /root/char-ops/staging/offsite.log 2>&1
*/30 * * * *  cd /opt/char && sops exec-env /root/char-ops/staging.env './scripts/disk-alarm.sh' >> /root/char-ops/staging/disk-alarm.log 2>&1
```

The symlink reads `/opt/char`'s checkout, so a `RESTIC_*` edit reaches the
cron only after `git pull` there. One disk alarm covers the host (both envs
share the disk).

Restore test (do once after setup, then occasionally): `restic restore latest
--target /tmp/restore-drill` + scratch-verify the newest archive per §10.

The deploy/nightly workflows post to the same webhook on `failure()` — set the
`DISCORD_OPS_WEBHOOK_URL` **repo secret** in GitHub for that half.

### Stack registry

`scripts/stack.sh list` enumerates every compose stack on the host (app,
langfuse, glitchtip) with its compose file, project name, and lifecycle;
`stack.sh <ps|logs|up|down|backup> <stack>` operates on one. The app stack
refuses `up`/`down` there — it deploys only via the gated `deploy.sh`.
`stack.sh backup langfuse` captures its three stores (pg_dump + ClickHouse +
MinIO volume tars — crash-consistent; Langfuse holds *derived* traces, the app
DB is the source of truth). Langfuse org/project/API keys are reproducible
from env via the compose `LANGFUSE_INIT_*` vars (see
`docs/operations/langfuse-local-dev.md`) — that, not click-config, is the R7
seed path.

---

## 1. Prerequisites

- A server with Docker Engine + the Compose plugin.
- The repo cloned to the server.
- DNS: `char.chat` A/AAAA record → the server.
- A TLS cert for `char.chat` (your existing nginx setup).

## 2. Configure environment

```bash
cp .env.production.example .env.production
# then edit .env.production and fill in EVERY CHANGE_ME value
```

Generate the secrets:

```bash
openssl rand -base64 32   # BETTER_AUTH_SECRET
openssl rand -hex 32      # CHAR_SECRETS_KEY  (optional — encrypts BYOK keys at rest;
                          #   falls back to BETTER_AUTH_SECRET. Keep stable once set.)
openssl rand -hex 24      # POSTGRES_PASSWORD  (hex, NOT base64 — it's spliced
                          #   into DATABASE_URL; '/', '+', '=' would break the URL)
```

`.env.production` is gitignored — keep it on the server only.

The full set of values and what each does is documented inline in
`.env.production.example`. The minimum that MUST be changed from the example:
`POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`,
`BETTER_AUTH_TRUSTED_ORIGINS`.
Strongly recommended for a public instance: Turnstile keys (bot protection),
`RESEND_API_KEY` + `EMAIL_FROM` (password reset), and
`REQUIRE_EMAIL_VERIFICATION=1` (both flags).

> ⚠️ **`BETTER_AUTH_URL` (or `APP_URL`) is the public origin every OUTBOUND link
> is built from** — not just auth callbacks. Since community slice 8 it also
> stamps every OG link-preview card (`og:image`, `twitter:image`) and every
> `/sitemap.xml` entry, both of which must be absolute. A stale or wrong value
> points every shared link's preview and the whole sitemap at the wrong host,
> and neither failure is visible from inside the app. Verify it after any
> domain change: `curl -s https://<host>/sitemap.xml | head -3`.

> Email: to send password-reset / verification mail to real users, set
> `RESEND_API_KEY` and an `EMAIL_FROM` on a domain you've **verified in Resend**.
> Leave `RESEND_API_KEY` blank to disable email (admins can still reset at /admin/users).

> ⚠️ **Build-time vs runtime — this determines how you apply a change.**
> Every `NEXT_PUBLIC_*` variable is **inlined into the client bundle at image
> build time**, so changing one requires a **rebuild** (`up -d --build`), not
> just a restart. All other (non-`NEXT_PUBLIC_`) variables are read at **runtime**
> — changing them only needs `up -d`. The compose file already wires each
> `NEXT_PUBLIC_*` var through as a build arg, so it's enough to set them in
> `.env.production`; just remember the rebuild. Setting a `NEXT_PUBLIC_*` value in
> `.env.production` and running a plain `up -d` (no `--build`) is the #1 reason a
> feature "doesn't show up."
>
> **The compose `environment:` map is the runtime allowlist.** The app service
> passes env explicitly (no `env_file:`), so a runtime var that isn't listed in
> `docker-compose.prod.yml` never reaches the container — the documented override
> is silently ignored. When adding an env var: document it in
> `.env.production.example`, forward it in the compose `environment:` block (or
> Dockerfile ARG + build arg for `NEXT_PUBLIC_*`), and add it to
> `scripts/check-env.mjs` if it's safety-relevant. `npm run test:env-contract`
> (part of `npm test`) fails on a documented-but-unforwarded var AND on an
> undocumented `process.env` read, so drift in either direction can't ship.

### Optional features

Each block below is independent and **off when its vars are blank** — the app
runs fine without any of them. Set what you want, then build (step 3). External
accounts (Discord, Stripe) are created in their own dashboards; the redirect/
webhook URLs use your real domain in place of `char.chat`.

| Feature | Vars (in `.env.production`) | Kind | External setup |
| --- | --- | --- | --- |
| **Discord login** ("Continue with Discord") | `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` (runtime) **+** `NEXT_PUBLIC_DISCORD_AUTH_ENABLED=1` (build) | both | [discord.com/developers](https://discord.com/developers/applications) → your app → OAuth2. Add redirect URI **exactly** `https://char.chat/api/auth/callback/discord`. Both server vars **and** the build flag must be set or the button won't render. |
| **Discord community funnel** (Join buttons everywhere) | `NEXT_PUBLIC_DISCORD_INVITE_URL` (build) | build | Discord → server → **Invite People → Edit invite link → Expire: Never, Max uses: No limit → Copy**. Confirm it's live (not expired): `curl -s https://discord.com/api/v10/invites/<code>` returns the guild, not `Unknown Invite`. Blank = all Discord community surfaces self-hide. |
| **Discord live online count** | `DISCORD_GUILD_ID` (runtime) | runtime | Discord → **Server Settings → Widget → Enable Server Widget**. Guild id is the first number in a `discord.com/channels/<guild>/<channel>` URL. Strip hides itself under 20 online. |
| **Discord membership detection** (members are never asked to join; nav reads "Open Discord") | `DISCORD_BOT_TOKEN` (runtime, SECRET, optional) **+** `DISCORD_GUILD_ID` | runtime | [discord.com/developers](https://discord.com/developers/applications) → your app → **Bot → Reset Token**. Invite the bot to the server with **no permissions** (OAuth2 → URL Generator → scope `bot`, no permission boxes); `GET /guilds/{id}/members/{id}` needs only membership, no privileged intents. Blank = off (everyone gets the Join ask). `npm run check:env` **errors** on a malformed token (three base64url segments, no quotes/spaces/`Bot ` prefix) and on a token without a guild id; `npm run check:discord-bot` (`scripts/discord-bot-preflight.mjs`, `deploy.sh` step 2/8) GETs the guild read-only — 401 (reset token) / 403 / 404 (bot not in the server, wrong id) **block the deploy**, 429/5xx/network warn. Only users who signed in with Discord can be detected (their id is in Better Auth's `account` table); the answer is cached on `user_moment` for 7 days per user. See `docs/features/discord-growth.md` §2.4. |
| **Payment methods switch** | `CHAR_PAYMENT_RAILS` (runtime, **REQUIRED**) | runtime | None. Comma list of `stripe` / `nowpayments`, or `none` — which rails may START a top-up. A listed rail with blank keys fails `check:env`; an unlisted keyed rail is "Switched off" (buttons hidden, new checkouts 503) but still settles in-flight payments. Change: `npm run env:edit -- .env.<env>.enc` + redeploy. See `docs/architecture/billing-reserve-and-reasoning.md` §9 "Switching rails". |
| **Payments / wallet top-ups** | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (runtime), `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (build-time) | mixed | [dashboard.stripe.com](https://dashboard.stripe.com) → API keys (`sk_live_…` + its `pk_live_…` sibling — the publishable key is BUILD-TIME: Dockerfile ARG + compose build arg; blank = the studio top-up sheet falls back to hosted Checkout). Add a webhook → endpoint `https://char.chat/api/billing/webhook/stripe`, copy its signing secret (`whsec_…`). See `docs/architecture/payments-billing.md`. |
| **Metered managed inference** | `OPENROUTER_MANAGED_KEY` (runtime) | runtime | An [OpenRouter](https://openrouter.ai/keys) key char uses to run turns and debit wallets. **Also** flip "Metered billing" ON in `/admin/models` — key and toggle are each inert alone. **Set a hard monthly spend limit on this key in the OpenRouter dashboard** — the wallet caps each user, nothing caps char's total bill. Branded models + their prices live in `data/char-models.yaml`; **reasoning models cost more than their visible output** — see [Managed model catalog & reasoning costs](#managed-model-catalog--reasoning-costs). |
| **OpenRouter BYOK one-click connect** (PKCE) | none (no key/secret — PKCE) | none | **Provider-side config only, and it MOVED.** The `callback_url` char sends is `<origin>/settings/connection` — it was `<origin>/connection` until the 2026-08-21 URL cutover (`ui-url-inventory.md` §13). Update the return URL in the **OpenRouter dashboard** to match, or the one-click "Connect with OpenRouter" flow returns to a 404 and no key is exchanged. Nothing in the app or the env files needs changing: the code builds it from `CONNECTION_PATH` (`src/lib/app-urls.ts`), so the route and the outbound URL cannot drift from each other. Manual key paste is unaffected. |
| **Inference rate limit** | `CHAT_RATE_PER_MIN` (def 30), `CHAT_RATE_PER_DAY` (def 2000) (runtime) | runtime | None — per-user cap on `/api/chats/[id]/messages`; admins exempt; window `0` disables. Defaults apply if blank. The only request-rate brake for BYOK users. |
| **Chat import/export rate limit** | `CHAR_IMPORT_RATE_PER_MIN` (def 6), `CHAR_IMPORT_RATE_PER_DAY` (def 100), `CHAR_EXPORT_RATE_PER_MIN` (def 20), `CHAR_EXPORT_RATE_PER_DAY` (def 300) (runtime) | runtime | None — defaults apply if blank; `0` disables a window. Own bucket, so an import can't eat a user's message allowance. **Also enforced per-IP at 4×** these numbers, so a compromised session can't vacuum an account's history in a loop. |
| **Image upload rate limit** | `CHAR_IMAGE_UPLOAD_RATE_PER_MIN` (def 10), `CHAR_IMAGE_UPLOAD_RATE_PER_DAY` (def 200) (runtime) | runtime | None — defaults apply if blank; `0` disables a window. One bucket for every multipart image upload (persona avatar, character create/edit, cast card): each is a sharp decode + re-encode and up to 10 MB of bytea. Also per-IP at 4×. Fails open (not platform-paid). |
| **Trusted proxy hops** | `CHAR_TRUST_PROXY_HOPS` (def 1) (runtime) | runtime | **Set this correctly or per-IP rate limiting is wrong.** It's how many reverse proxies APPEND to `X-Forwarded-For` before the request reaches the app. Plain host nginx (`proxy_add_x_forwarded_for`) is **1**; behind a CDN that also appends, **2**. nginx appends the real peer to whatever XFF the *client* sent, so the trustworthy entry is the **rightmost** — too high and a client can forge its IP to bypass limits; too low and everyone behind the proxy shares one bucket. ⚠ **This deployment sits behind Cloudflare, so the live value is 2, not the 1 that `.env.production.example` ships.** Don't set it from memory — `npm run verify:edge -- --url https://<domain>` detects the topology and tells you the required value ([cloudflare.md](cloudflare.md) task 0). Re-run it after any change to the proxy chain. |
| **Memory backfill worker** | `CHAR_MEMORY_JOB_INTERVAL_MS` (blank = ON @ 5 s) (runtime) | runtime | None — drains `chat_memory_job` (embeds imported chat history; runs an opted-in "Build memory from this history" pass) in bounded slices with retry/backoff, so a 1000-message import never runs inline in a request. `0` turns it OFF. Fleet-safe: the queue leases rows with `FOR UPDATE SKIP LOCKED`, so every replica can drain it concurrently. |
| **LLM task-run retention prune** | `CHAR_RETENTION_INTERVAL_MS` (blank = ON @ 24 h) (runtime) | runtime | None — tiered retention (D10c): scrubs raw `llm_task_run` bodies (input/output/final_text) older than **30 days** (`RAW_BODY_RETENTION_DAYS`) while keeping per-version aggregate stats forever. Batched (partition-friendly, never one big DELETE); DAILY, fleet advisory-locked (one instance per tick), first sweep ~2 min after boot. `0` turns it OFF (run the prune from external cron instead). When `CHAR_PROMPT_PLATFORM=langfuse`, the SAME sweep also prunes the **derived Langfuse trace copy** older than the SAME 30-day window via its delete API (Langfuse OSS TTL is Enterprise-gated, so we drive it) — best-effort, so a Langfuse hiccup never fails the Postgres scrub. Separately, `llm_task_run` rows **cascade-delete** with the user account (R15b) via the account-delete hook, which also best-effort erases the user's Langfuse traces (ClickHouse rows + MinIO blobs). |
| **Secondary social links** | `NEXT_PUBLIC_SOCIAL_X_URL`, `…_REDDIT_URL`, `…_GITHUB_URL` (build) | build | None — just URLs. Shown in footer + Settings → Community; blank hides each. |
| **Product analytics** | `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`, `NEXT_PUBLIC_POSTHOG_AUTOCAPTURE` (kill switch, blank = on), `NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE` (0..1, default 0.1) — all build-baked | build | [posthog.com](https://posthog.com) → Project API Key. Blank key = analytics never load; the same key drives server-side `posthog-node` at runtime. See `docs/features/behavior-tracking.md`. |
| **Error monitoring** (self-hosted GlitchTip) | `SENTRY_DSN` (runtime, **REQUIRED**) **+** `GLITCHTIP_API_TOKEN` (runtime, REQUIRED for deploy targets) **+** `NEXT_PUBLIC_SENTRY_DSN` (build, optional) | both | Bring up the GlitchTip overlay and copy a project DSN (key DASH-LESS) — see [§8 Error monitoring](#error-monitoring-glitchtip) below. **The app refuses to BOOT without a live, valid `SENTRY_DSN`** (`src/lib/observability-gate.ts`, owner call 2026-08-22); `npm run check:env` errors on blank/malformed, and `npm run check:glitchtip` (`scripts/glitchtip-preflight.mjs`, deploy.sh step 2/8) **blocks the deploy** unless a canary event is accepted, stored (deep-verified via the API token), and ≥1 alert rule exists. Explicit opt-out: `CHAR_ALLOW_NO_OBSERVABILITY=1` (CI/emergency only). Server DSN alone = server errors only; add the public client DSN for browser errors too. |
| **Billing alerts → Discord** | `DISCORD_BILLING_WEBHOOK_URL` (runtime, SECRET) | runtime | Discord channel → Settings → Integrations → Webhooks → copy URL. Every `payment-anomaly` (wallet drift, clawbacks, Stripe smells, payment-watch pattern detectors) posts a facts line + admin deep link + JSON payload. **REQUIRED in production** (`CHAR_ENV=production`): it is the only PUSH path an alert takes to a human, so `npm run check:env` **errors** on a blank *or* malformed value there — and `npm run check:discord` (`scripts/discord-preflight.mjs`, run by `deploy.sh` step 2/8) POSTs a real ping: 401/403/404 = deleted/rotated webhook → **blocks the deploy**; 429/5xx/network → warns and continues. Optional on staging/dev (blank = channel off; log + GlitchTip still fire). The channel also receives a **weekly margin heartbeat** (models checked, worst price/cost ratio, priced-debit volume, pricing-fetch health) from the margin-watch loop, so a dead channel is noticed between incidents rather than during one. Payment-watch tuning knobs (`CHAR_PAYMENT_WATCH_INTERVAL_MS`, `CHAR_PAYWATCH_*`, `CHAR_TOPUP_MAX_PER_HOUR`) are optional with safe defaults — see `.env.production.example` + billing doc §6. |

> LLM model defaults (default model, completion source, temperature, context
> budget, etc.) are **not required** here — they have code defaults and are
> managed in `/admin` settings (persisted in the `char-data` volume) once the
> app has booted. `CHAR_DEFAULT_SOURCE`, `CHAR_DEFAULT_MODEL`,
> `CHAR_DEFAULT_TEMPERATURE`, `CHAR_DEFAULT_MAX_TOKENS`, and
> `CHAR_MAX_CONTEXT_TOKENS` only seed the value a **new user's** settings start
> with — set them in `.env.production` to change the out-of-the-box default;
> existing users keep whatever is stored in their settings doc, so changing an
> env var never moves them. **Leave `CHAR_DEFAULT_MAX_TOKENS` blank** unless you
> mean it: blank = the code default (`DEFAULT_REPLY_TOKENS`, now `0` = model max);
> `0` = "model max" (bounded by the 16384 platform ceiling); `check:env` rejects
> anything above the ceiling. The compose file deliberately carries no literal
> fallback for it (`test:context-budget` fails if one returns). `CHAR_MODELS_CONFIG` (default
> `data/char-models.yaml`, resolved against the app's `/app` cwd — i.e. the
> mounted `char-data` volume) and `CHAR_MODELS_RELOAD_TTL_MS` (default `5000`)
> control the managed-model catalog file — see
> [Managed model catalog & reasoning costs](#managed-model-catalog--reasoning-costs).
> Managed OpenRouter calls carry the routing policy unconditionally
> (`require_parameters`, `data_collection=deny`, `sort=latency`, a `max_price`
> ceiling from the estimate — `docs/operations/provider-selection.md` §4b), and
> `check:catalog` judges host eligibility the same way. Managed turns bill
> cost-plus (`price-drift.md` §2): the provider's cost × 3 clamped at 1.5× the
> estimate, holds widened to that ceiling. (Both were rollout flags —
> `CHAR_ROUTING_POLICY`, `CHAR_BILLING_MODE` — deleted at the 2026-09-06
> cutover; the rollback is the previous image tag.) `CHAR_HOST_HEALTH_INTERVAL_MS`
> (default 24 h, `0` = off) paces the nightly host-health sweep that quarantines
> outlier OpenRouter hosts (`provider-selection.md` §10; migration 0081 adds
> `usage_event.served_host/finish_reason/attempts` and `host_quarantine`). The
> same tick first lets the ESTIMATE track the market (`provider-selection.md`
> §5; migration 0082 adds `catalog_cost_auto`) — `CHAR_COST_AUTO=off` disables
> that refresh; `npm run cost:auto -- --list|--run|--reset` is the human side.
> The same refresh re-prices enabled Venice image rows from Venice's published
> per-image price (`image-model-pricing.md`; stored in the `image_catalog`
> table's `cost_auto` row, untouched by the image-catalog force reimport).
> End users connect their own provider key (BYOK) in the app; nothing to set
> server-side for that.

> **Wallet reconciliation** (only relevant if metered managed inference is on):
> the **in-process** sweep loop is **ON by default** — it's the backstop that
> recovers a leaked reserve (a config throw before settle) and a lost
> fire-and-forget settle (a post-stream DB hiccup that would otherwise bill
> nothing). Blank/unset `CHAR_RECONCILE_INTERVAL_MS` runs it every **5 min**
> (`300000`ms); set an explicit value to change the cadence, or `=0` to turn it
> **off** (e.g. if you run the `npm run billing:reconcile` cron instead — both
> paths are idempotent, so running both is safe). A Postgres advisory lock makes
> exactly one instance in a fleet sweep per tick. `CHAR_RECONCILE_GRACE_MIN`
> (default `15`), `CHAR_RECONCILE_ABANDON_MIN` (default `60`), and
> `CHAR_RECONCILE_LIMIT` (default `500`) tune both the in-process loop and the
> cron script identically. The **promo backstop** (missed grant credits, missed
> top-up bonuses, expiring-grant clawbacks — `sweepPromoGrants`) rides this same
> loop and lock; `=0` turns it off together with the settle sweep. See
> `docs/archive/code-quality/priority-4-wallet-reconciliation-and-zod.md` for the reconciliation design.

> **Provider snapshots (data survival):** a **DAILY** in-process loop
> (`startProviderSnapshotLoop`, fleet advisory-locked, first run ~5 min after
> boot) pulls each configured rail's own records (Stripe charges/checkout
> sessions/refunds/disputes/payouts; NOWPayments payments) into
> `provider_snapshot` and diffs them against `payment_topup` — drift fires a
> `provider-drift` payment anomaly. Together with the `webhook_event` payload
> archive (written by the webhook routes; raw bodies scrubbed after
> `CHAR_WEBHOOK_ARCHIVE_RETENTION_DAYS`, default 180) this is the
> provider-account-loss survival copy of the money history — see
> `docs/operations/stripe-survival-plan.md` §9. Blank/unset
> `CHAR_SNAPSHOT_INTERVAL_MS` = every 24h; `=0` off.
> `CHAR_SNAPSHOT_WINDOW_DAYS` (default 30) bounds the re-pull window — raise it
> once for a deeper backfill. Per-rail health + live drift:
> `GET /api/admin/billing/providers`.

> **Wallet ledger integrity** (`verifyAllBalanceInvariants`): a **DAILY** check —
> not part of the 5-minute reconcile sweep above — that asserts the wallet's core
> correctness property across every wallet: the cached `wallet.balance_micro` (what
> the credit gate spends against) equals `SUM(wallet_ledger.amount_micro)` (the
> append-only truth). Drift means a balance write escaped `applyLedger`'s
> transaction, i.e. money is mis-stated — the check is the only thing that would
> ever notice. Each drifted wallet fires a `wallet-balance-drift` payment anomaly
> (container log **+** GlitchTip, same channel as `wallet-went-negative`).
>
> It runs **automatically, in-process, by default** — `startBalanceIntegrityLoop()`
> in `instrumentation-node.ts`, fleet advisory-locked (one instance scans per tick),
> first scan ~1 min after boot then every 24h. `CHAR_INTEGRITY_INTERVAL_MS=0` opts
> out; a positive value overrides the cadence (ms). So a stock prod deploy is
> covered with no cron setup. It is deliberately NOT in the 5-minute reconcile loop:
> it is an O(ledger rows) scan, so it belongs on a daily cadence.
>
> Two manual paths remain, for when you'd rather drive it externally:
> - Admins can run it on demand — the **Ledger integrity** panel on `/admin/billing`
>   calls the same function via `GET /api/admin/billing/integrity`.
> - `npm run billing:integrity` (`scripts/billing-integrity.ts`) is a standalone
>   twin that **exits 1** on drift so cron monitoring pages on it (clean run exits 0);
>   it takes no env vars. If you prefer this to the in-process loop, set
>   `CHAR_INTEGRITY_INTERVAL_MS=0` and add a crontab entry (host):
>
> ```cron
> # 04:15 daily — wallet balance == ledger sum, for every wallet. Non-zero exit = drift.
> 15 4 * * * cd /srv/char && docker compose -f docker-compose.prod.yml exec -T app npm run billing:integrity
> ```
>
> **The daily billing watch** (simplified 2026-08-17) runs on the same pattern:
> `startRealizedMarginLoop()` — daily, fleet advisory-locked, first sweep ~6 min
> after boot, one tick with three parts. (1) The **realized-margin sweep** groups
> the ledger's priced debits by `(meta.kind, meta.model|modelId)` over a trailing
> **7-day** window and alerts `realized-margin-thin` (< `MARGIN_WARN`) or
> `realized-margin-loss` (< `MARGIN_FLOOR`), thresholds single-sourced in
> `src/lib/billing/margin-policy.ts`, with a $1 volume floor on
> `max(revenue, cost)` and the reprice runbook in the payload. (2) The
> **platform-COGS cap alarm** sums total provider COGS over the trailing 24h —
> `usage_event` for the platform-paid calls (screens, which never reach the
> wallet) plus the ledger's priced debits — and alerts `platform-cogs-spike`
> past the **$10/day** cap (`PLATFORM_COGS_DAILY_CAP_MICRO`); it is the only
> watcher platform-paid spend has, since revenue there is $0 by design. (3) On
> **Mondays** it posts a one-line billing heartbeat to
> `DISCORD_BILLING_WEBHOOK_URL` — a channel that only ever speaks on failure is
> indistinguishable from a dead one. `CHAR_REALIZED_MARGIN_INTERVAL_MS=0` opts
> out of all three. The other layers: every settle fires the per-debit
> `negative-margin` anomaly instantly, `mutateCatalog` **rejects** an admin edit
> priced below a declared backend cost at save time, and `check:catalog` warns
> at the deploy (§ catalog).

### Validate `.env.production` before building

Run the env validator — it checks required vars, build-vs-runtime mirrors, live-vs-test
key mistakes, and **fails if any dev/test-only or emergency flag leaked in** (the
`CHAR_FAKE_*` seams, `CHAR_PROMPT_INSPECTOR`, `CHAR_CARD_SCREEN=off`,
`CHAR_PUBLISH_SCREEN=off`,
`AUTH_DISABLE_RATELIMIT`, `CHAR_MIGRATE_NONFATAL`, `CHAR_ALLOW_UNRESERVED_REASONING`).
Exit code is non-zero on any error. It validates the *file*; the companion
`npm run test:env-contract` validates the *wiring* (that the compose file actually
forwards what the file documents):

```bash
npm run check:env            # validates .env.production (or: node scripts/check-env.mjs <path>)
```

Fix every `✗` before building. Warnings (`⚠`) are advisory (e.g. test Stripe key,
Turnstile off). Needs Node on the host, or run it in the same one-off `node:20-alpine`
container used in step 4.

## 3. Build & start

**Recommended — gated deploy** (validates env + catalog, then brings up the stack;
aborts before deploying if any check fails):

```bash
./scripts/deploy.sh            # = npm run deploy ; uses .env.production + docker-compose.prod.yml
```

It runs `check:env` + the live Stripe/Discord (webhook + bot)/GlitchTip/PhotoDNA/R2/NOWPayments preflights (step 2/8) and
`check:catalog` (step 3/8 — fails if a reasoning
model is missing `reasoningReserveMultiplier`, if a `structuredOutput: true` model
has an OpenRouter backend that doesn't actually support structured output, if a
declared `contextWindow` exceeds a backend's real limit (§11.18), or if a price is
below a **declared** backend cost. A price below only OpenRouter's **live**
pricing warns loudly and lets the deploy through — see §8), then only on success
runs:

```bash
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
```

That `up` line is the raw deploy if you prefer to run the checks yourself. Either way
it brings up both containers (`char-app`, `char-postgres`). Do **not** add
`-f docker-compose.glitchtip.yml` unless you were explicitly asked to set up error
monitoring (that's §8, optional).

Check status / logs:

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f char
```

The app is now listening on `127.0.0.1:3000` (not reachable from the LAN/public).

## 4. Create the auth tables (one-time)

A fresh Postgres volume has **no schema** — Better Auth's tables are created by
its CLI, which is not part of the runtime image. Run it once after the stack is
up (and again after any upgrade whose release notes mention an auth migration).
It is idempotent — re-running on an already-migrated DB is a no-op.

Run it as a one-off container on the stack's internal network (no Node needed on
the host; the repo is mounted in):

```bash
PGPW="$(grep '^POSTGRES_PASSWORD=' .env.production | cut -d= -f2-)"
docker run --rm --network char_internal \
  --env-file .env.production \
  -e DATABASE_URL="postgres://char:${PGPW}@postgres:5432/char" \
  -v "$PWD":/repo -w /repo \
  node:20-alpine \
  sh -c "npm ci --no-audit --no-fund && npx @better-auth/cli migrate --config src/lib/auth/auth.ts --yes"
```

(If the server has Node ≥ 20 you can instead temporarily publish Postgres on
`127.0.0.1` with a compose override and run
`DATABASE_URL=... npx @better-auth/cli migrate --config src/lib/auth/auth.ts --yes`
from the repo checkout — same result.)

Verify: `docker compose -f docker-compose.prod.yml exec postgres psql -U char -d char -c '\dt'`
should list `user`, `session`, `account`, `verification`.

> Only the **auth** tables (`user`/`session`/`account`/`verification`/`rateLimit`)
> need this CLI step — Better Auth owns them across upgrades.

### Application tables — Drizzle migrations

Every other table (chat tree, characters, lorebooks, personas, billing, usage,
analytics, vector memory, the doc-store/id-set tables, plus the extra `user`
stat columns) is owned by **Drizzle migrations** in `migrations/`. The app
applies them at boot (`src/instrumentation.ts` → `src/db/migrate.ts`,
advisory-locked + idempotent), logging the pending set before applying.

> **Boot now FAILS FAST.** If migrations fail at boot, the server **refuses to
> start** (it no longer limps on with a broken schema) — so the orchestrator
> restart recovers a transient hiccup, and a genuinely-broken migration or an
> un-bootstrapped DB stays visibly down. Because of the ordering dependency
> (migration `0001` `ALTER`s the Better-Auth `user` table), **a fresh DB that
> hasn't had the auth step will crash the boot.** Escape hatch (unsafe):
> `CHAR_MIGRATE_NONFATAL=1`.

**Recommended: migrate before the app boots.** Run the ordered bootstrap as a
one-off (Better Auth → Drizzle, in the required order) — this replaces doing
section 4 and the Drizzle step separately:

```bash
PGPW="$(grep '^POSTGRES_PASSWORD=' .env.production | cut -d= -f2-)"
docker run --rm --network char_internal \
  --env-file .env.production \
  -e DATABASE_URL="postgres://char:${PGPW}@postgres:5432/char" \
  -v "$PWD":/repo -w /repo \
  node:20-alpine \
  sh -c "npm ci --no-audit --no-fund && npm run db:setup"
```

Then verify before/after starting the app:
`docker run … npm run db:migrate:status` (exits non-zero if anything is pending).

To apply only the Drizzle migrations (auth already done), use `npm run db:migrate`
instead of `db:setup`:

```bash
PGPW="$(grep '^POSTGRES_PASSWORD=' .env.production | cut -d= -f2-)"
docker run --rm --network char_internal \
  --env-file .env.production \
  -e DATABASE_URL="postgres://char:${PGPW}@postgres:5432/char" \
  -v "$PWD":/repo -w /repo \
  node:20-alpine \
  sh -c "npm ci --no-audit --no-fund && npm run db:migrate"
```

> Migrations never run at `npm run build` (no DB in the builder stage). The
> standalone runtime image carries the `migrations/` SQL (copied in the
> Dockerfile) but **not** drizzle-kit — the boot-time migrator uses drizzle-orm,
> which is already bundled.

> The one-off `npm ci` writes `node_modules/` into the repo checkout (owned by
> root). Harmless; `rm -rf node_modules` if you want it gone.

## 5. Host nginx reverse proxy

Add a server block on the host (terminate TLS with your cert), proxying to the
loopback port:

```nginx
# Only send `Connection: upgrade` for real WebSocket requests; everything else
# keeps keep-alive. Place this in the http{} context (once).
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name char.chat;

    ssl_certificate     /etc/ssl/char.chat/fullchain.pem;
    ssl_certificate_key /etc/ssl/char.chat/privkey.pem;

    # Chat responses can stream; don't buffer and allow long-lived requests.
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 25m;   # character cards / avatar uploads

    location / {
        proxy_pass http://127.0.0.1:3000;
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
    server_name char.chat;
    return 301 https://$host$request_uri;
}
```

`Host` + `X-Forwarded-Proto` matter: char's auth checks the request origin
against `BETTER_AUTH_TRUSTED_ORIGINS`, and production cookies are `Secure`, so
the app must see the request as `https://char.chat`.

Reload nginx: `nginx -t && systemctl reload nginx`.

## 6. First user = admin

The **first account to register** on `https://char.chat/signup` becomes the char
admin and can manage users at `/admin/users`. Register yourself first — do it
immediately after the stack is public.

> Note: registration happens in the browser. If Turnstile is enabled (it should
> be), signup cannot be scripted with curl — a human (or a real browser session)
> must do this step.

## 7. Smoke test

Concrete pass/fail checks, in order:

```bash
# Both containers up; postgres healthy
docker compose -f docker-compose.prod.yml ps

# App answers locally (200 or a redirect — NOT 502/500)
curl -sI http://127.0.0.1:3000 | head -1

# Auth schema exists (lists user/session/account/verification)
docker compose -f docker-compose.prod.yml exec postgres psql -U char -d char -c '\dt'

# pgvector extension is available (the app CREATE EXTENSIONs it on first use)
docker compose -f docker-compose.prod.yml exec postgres psql -U char -d char \
  -c "SELECT extname FROM pg_extension WHERE extname='vector';"

# Public origin serves over TLS with the right host
curl -sI https://char.chat | head -1

# The edge in front of it: Cloudflare proxying detected, CHAR_TRUST_PROXY_HOPS
# matching that topology, clientIp() resolving the visitor (not the CDN edge),
# and the geo-block exclusions not over-blocking. See operations/cloudflare.md.
npm run verify:edge -- --url https://char.chat --origin <origin-ip>

# Alert chain end-to-end (run after any deploy touching alerts/payment-watch):
# five forged posts at the money webhook → exactly ONE
# "🚨 [production] payment-anomaly: webhook-signature-burst" message in
# #billing-alerts within seconds, whose facts line shows YOUR real IP — proving
# app → Discord delivery AND that clientIp resolves the visitor through the
# edge (dev can only ever show ::1). Safe: forged signatures never touch the
# wallet, and the once-per-hour cooldown means re-runs stay quiet.
for i in 1 2 3 4 5; do curl -s -o /dev/null -X POST https://char.chat/api/billing/webhook/stripe -d x; done
```

Then in a browser: sign up (first account = admin), open `/admin/users`, create a
character, send a chat message (requires connecting a provider key in settings).

## 8. Post-deploy configuration (optional)

- **Admin settings** — the `/admin` tabs expose instance-wide settings (policy prompts,
  model/embedding overrides, context budget). They persist in
  `data/admin-settings.json` inside the `char-data` volume.
- **Public character library** — the logged-out home page shows the
  `published_character` catalog: an admin publishes any of their own characters
  via the library card ⋯ menu → "Publish to Discover". Nothing to configure;
  an empty catalog just means an empty Discover.
- **LLM provider** — each user connects their own provider/API key in the app's
  connection settings (BYOK); nothing to configure server-side.
- **Moderation reachability (community slice 3b) — ⚠ not optional once public
  UGC is deployed.** An `underage`/`nonconsensual` content report emails **every
  `role = 'admin'` account** the moment it is filed, and until the moderation
  queue UI ships (slice 7) that email is the ONLY thing that surfaces a report.
  There is deliberately no separate moderation-alias env var, so **an admin with
  an unread or dead inbox is a hole in the 24 h review SLA**. Before a deploy
  that carries public UGC, confirm: (1) `RESEND_API_KEY` + `EMAIL_FROM` are set
  and mail actually delivers, (2) every admin account's address is real and
  monitored, (3) `CHAR_FAKE_EMAIL_LOG` is UNSET (`npm run check:env` fails the
  deploy if it isn't — it would divert every outbound email, including password
  resets and 2FA codes, into a local file). Procedure for handling a report,
  including NCMEC reporting and the manual removal SQL:
  [`moderation-runbook.md`](moderation-runbook.md).
- **Community rate knobs** — `CHAR_REACT_*`, `CHAR_REPORT_*`,
  `CHAR_PERSONA_COPY_*`, `CHAR_PERSONA_PUBLISH_*`, `CHAR_CHAT_PUBLISH_*`,
  `CHAR_FORK_*`, `CHAR_COMMENT_*`, `CHAR_CHARACTER_PUBLISH_*`, `CHAR_REMIX_*`,
  `CHAR_IMAGE_PUBLISH_*`, `CHAR_FAVORITE_*` in
  `.env.production.example` (all optional; blank uses the in-code defaults, `0`
  disables a window). Slice 6c added NO rate knob — the browse surfaces are pure
  reads with no mutation of their own. Each community action has its own bucket, so raising one
  never spends another's budget. `CHAR_CHARACTER_PUBLISH_*` is the tightest
  (3/min, 30/day) because a character publish runs a MULTIMODAL screen — the
  priciest LLM call the platform pays for per user action; `CHAR_REMIX_*` is the
  loosest of the publish-adjacent set (10/min, 100/day) because a remix runs no
  screen at all and is the creator on-ramp. `CHAR_IMAGE_PUBLISH_*` (6/min,
  60/day, slice 5c) bounds gallery spam rather than a platform cost — publishing
  an image runs no screen either (images are judged at generation), so what the
  limit protects is other people's character pages, which anyone holding the
  character can publish onto.
- **Private (zero-access) chats LAUNCH FLAG — ships OFF.** `CHAR_PRIVATE_CHATS` is
  unset by default; while it is unset nobody can create a private chat or buy
  the Privacy pass. Set `CHAR_PRIVATE_CHATS=on` (compose forwards it: env edit +
  restart, **no rebuild**). Off = no new private chats or purchases, AND
  existing private chats become read-only even for an active pass (the
  entitlement predicate requires the switch) and the renewal sweep pauses, so
  paid days burn with no tool to extend them. Reading, exporting, deleting and
  copying out never depend on it. Turning it off is not a pause button.
  `npm run check:env` WARNS while it is off.
  **Pass renewal sweep:** `CHAR_PRIVACY_PASS_INTERVAL_MS` (compose default
  `3600000` = hourly; blank would parse as `0` = OFF, hence the explicit
  default). `=0` stops every renewal and every grace/lapse email, but passes
  still go to grace and lapse by the clock (state is derived, not swept) —
  `check:env` WARNS on it while `CHAR_PRIVATE_CHATS` is on. Env edit + restart, no rebuild.
  Post-deploy check: `docker logs` shows no sweep errors after one interval, and
  a test pass's `period_end` in `privacy_pass` advances on renewal.
  **Zero-retention check (each environment, before announcing):** run one real
  private turn on a managed model and read `servedHost` on its settle ledger row;
  it must be a strict zero-retention host (only the dev OpenRouter key has been
  proven). `private-chat/non-zdr-host` in GlitchTip means a turn was served outside
  the strict set. See `docs/architecture/private-chats.md` §6.
- **The `/i` gallery LAUNCH FLAG (community slice 6c) — the one browse surface that
  ships OFF.** `CHAR_GALLERY` is unset by default, and while it is unset
  `/i` is a plain 404 and the sidebar entry is hidden. This is a product
  gate, not a safety one: set `CHAR_GALLERY=on` (compose already forwards it, so
  it is an env edit + restart, **no rebuild**) when there is enough published art
  for the page to read as a place. `npm run check:env` WARNS while it is off, so
  a deploy log always says which state you are in. Two things it does NOT gate:
  `/t/[tag]`, which ships live because every tag chip on the platform links there
  (a flag would turn those into dead links); and the sidebar ENTRY, which
  additionally needs 24 live published images — so turning the flag on makes the
  page shareable and indexable without immediately putting it in the nav.
- **The `/s` stories index ships ON — no launch flag.** Its rows are already
  public via the `/c/[id]` shelves, so the index reveals nothing new; only the
  sidebar ENTRY is gated, on 5 live published stories (override with
  `CHAR_STORIES_NAV_MIN`, floor 1 — see `.env.production.example`). Nothing to
  set at deploy time; the nav entry appears on its own as stories accumulate.
- **Character publishing (community slice 5a) needs the `char-screen` catalog
  entry** — the same pin `publish_screen` and `image_screen` already use, so a
  deployment that has been running slice 2b/3a onwards already has it. Without
  it EVERY publish fails closed with 503 `screen_unavailable` (which is the
  correct posture, not a bug). Verify with `npm run check:catalog`. The screen is
  platform-paid COGS, never metered to the user.
- **A `published_character` row must have a version row.** Migration 0032
  backfills the whole legacy catalog at boot, and every publish path appends one
  — but any MANUAL catalog SQL (moderation runbook, an import script) must insert
  the matching `published_character_version` row too, or the character becomes
  invisible to the chat-publish gate and its avatar stops serving. See
  `docs/features/character-publishing.md` §5.
- **Remix provenance (slice 5b) is never re-derivable.** `character_remix` is
  stamped once, at remix time, and is the ONLY record of what a published remix
  came from (the copy's card diverges the moment it is edited). It carries no
  FKs on purpose — it outlives both the source's tombstone and the remixer
  deleting their character — so any manual cleanup that deletes character rows
  must leave it alone. Losing it erases every lineage chain, badge and family
  stat with nothing to rebuild them from.
- **Payments hardening** (do before taking real money, if metered billing is on):
  - **Cap the OpenRouter key** — set a hard monthly spend limit in the OpenRouter
    dashboard. The wallet gates each user; nothing in-app caps char's total bill.
  - **Reasoning-model pricing & reserve** — if any managed model is a reasoning
    model (bills hidden reasoning tokens as completion, often 2–5× the visible
    output), price it for the real token use and set its `reasoningReserveMultiplier`
    — see [Managed model catalog & reasoning costs](#managed-model-catalog--reasoning-costs).
  - **Live Stripe + fraud** — confirm `sk_live_…` + the live `whsec_…`, and enable
    **Stripe Radar**. The complete, always-current webhook-event checklist is
    [`stripe-webhooks.md`](stripe-webhooks.md). The webhook endpoint must subscribe to
    `radar.early_fraud_warning.created` (alongside `checkout.session.completed`,
    `checkout.session.async_payment_succeeded` / `.async_payment_failed` /
    `checkout.session.expired` — the async trio, audit F1: without the first, a
    delayed-method payer is never credited —
    `payment_intent.succeeded` / `payment_intent.payment_failed` — the in-sheet
    Payment Element rail: without the first, an in-sheet payer is never credited —
    `charge.refunded`, `charge.dispute.created`) — the handler auto-refunds the
    flagged charge *before* it becomes a dispute so it never counts against the
    chargeback ratio (see `docs/operations/stripe-survival-plan.md` item 3).
    Chargebacks on already-spent credit leave a negative (debt)
    balance by design; review them in `/admin/billing` → **Risk** (surfaces
    negative-balance users + a chargeback/refund queue; lets you suspend abusers).
    Keep "credits non-refundable once used" in your terms.
  - **Money-anomaly alerts (tracing)** — any event that must never pass silently
    (a wallet crossing/going negative, a settle exceeding its reserve, a clawback
    whose user can't be resolved, a non-USD webhook) calls `alertPaymentAnomaly`,
    which **always** logs `[payment-anomaly] <scope> {…}` (ids + amounts, no secrets)
    to the container — so `docker compose ... logs char | grep payment-anomaly`
    traces *what* happened even with no error backend — **and** pushes to GlitchTip
    (tagged `kind:payment_anomaly`, filterable in the dashboard) when `SENTRY_DSN`
    is set. For a negative wallet specifically the `wallet-went-negative` payload
    carries `userId/kind/source/refId/amountMicro/previousBalanceMicro/newBalanceMicro/crossedZero`
    — the alert *is* the trace. Set `SENTRY_DSN` (§8) to get push (email/Slack)
    delivery; without it these only reach the container logs.
  - **Rate limit** — `CHAT_RATE_PER_MIN`/`CHAT_RATE_PER_DAY` default to 30/2000;
    tune for your traffic.
  - **Reconcile** — the ledger (`wallet_ledger`) is the financial source of truth;
    the `usage_event` log is best-effort, so reconcile money from the ledger only.

### Managed model catalog & reasoning costs

> **Agent: do this only if the deploy offers MANAGED ("Char") branded models** —
> i.e. `OPENROUTER_MANAGED_KEY` is set and "Metered billing" is ON. BYOK-only
> deploys (users bring their own key) need none of this.

The branded model catalog's **source of truth is Postgres** (the `char_catalog`
singleton row) — so an admin edit propagates to **every replica** and all users bill
at the same price (fixes fragility item #17: a disk file + per-process cache diverged
across replicas). The provider **API keys inside it are encrypted at rest** with
`CHAR_SECRETS_KEY`/`BETTER_AUTH_SECRET` (the same key BYOK uses).

`data/char-models.yaml` (inside the `char-data` volume) is now the **SEED** file.
Author it as before:

```bash
cp data/char-models.example.yaml data/char-models.yaml   # then fill in real keys + models
```

At first boot, when the DB catalog is empty, it is **imported once** into Postgres
(credentials encrypted) — automatically by the boot seed, or explicitly:

```bash
npm run catalog:seed            # absent-only: seed the DB from the YAML (no-op if present)
npm run catalog:seed -- --force # RE-IMPORT: overwrite the DB catalog from the YAML
```

After the first seed, **edit via `/admin/models`** (DB-backed; changes
hot-reload across replicas within a few seconds — no restart, no button). The admin
page edits **every model field** (price, name, description, context window, reasoning
flag + reserve multiplier, tokenizer, structured-output, visibility, default
sampling), **adds/removes models**, **adds/replaces/removes failover backends**,
**adds/edits/rotates/removes credential keys**, and sets the dedicated
**memory-extraction model** (the "Memory extraction" dropdown → `extractionModelId`;
"None" reuses the turn model) and the dedicated **rolling-summary model** (the
"Rolling summary" dropdown → `summaryModelId`; "None" — the shipped default —
reuses the turn model). Each edit is re-validated
server-side and rejected inline if invalid — including a **block on disabling a
model currently used as the extractor or the summariser** (it would otherwise
silently fall back to the pricier turn model). Credential **API keys and proxy
passwords are write-only**: they're encrypted at rest, never shown again, and leaving
a key blank on edit keeps the current one (so a rotate is just typing the new key). A
credential still referenced by a backend can't be removed. **Hand-edits to the YAML
after the seed are ignored** unless you
re-import with `--force`. If the DB catalog is empty (pre-seed, or a fresh replica) the
YAML stays a **runtime fallback**, so managed inference never turns off mid-deploy.

Each model's `price` (USD per 1M input/output tokens) is **exactly what users are
charged** — the all-in price; no commission is added on top.

> **💡 Set a dedicated memory-extraction model to cut COGS.** Per-turn memory
> extraction is pure structured JSON work — it doesn't need your premium turn model.
> Point `extractionModelId` (config root, next to `defaultModelId`) at a cheap,
> NSFW-tolerant, JSON-good model (`showToUsers:false`, `structuredOutput:true`) — the
> template ships `char-extract` → `mistralai/mistral-small-24b-instruct-2501`
> (scene-evolve + explicit-NSFW validated; the full tested-model menu is in
> `docs/architecture/memory.md` §6 — notably **do not use `mistralai/mistral-nemo`**,
> which echoes the scene state back unchanged, so presence tracking goes stale).
> **Upgrading an existing deployment** (seeded before 2026-07-17 with nemo): edit the
> `char-extract` backend to `mistralai/mistral-small-24b-instruct-2501` in the admin
> "Char models" page (also set its context window to 32768) — no YAML re-seed, no
> redeploy. **Set it at runtime** from
> the admin "Char models" page ("Memory extraction" dropdown) — no YAML re-seed, no
> redeploy — or in the YAML seed. Managed chats then extract
> on it by default; on a content-filter refusal the extractor **escalates once to the
> user's turn model** (permissive by construction), so a too-strict cheap model degrades
> cost, not correctness. Unset → extraction reuses the turn model (prior behavior). No
> new env var. See Concern 3 in `docs/archive/memory/memory-extraction-improvements.md`.
>
> **The rolling summary has the SAME knob (audit S1), and it ships OFF.**
> `summaryModelId` (config root, beside `extractionModelId`) points the summariser
> at a dedicated model instead of the chat's own turn model — a char-deep chat
> currently pays $3.9/M-input to compress its own transcript every few turns. Unset
> (the shipped default) → the summary runs on the turn model, exactly as before.
> Set from the admin "Char models" page ("Rolling summary" dropdown) or the YAML
> seed. A content-filter refusal on the pinned model **escalates once to the turn
> model**, and only the committed call is billed. Do NOT pin one until you can
> measure summary quality — an unfaithful summary silently degrades every later
> turn of that chat (the eval lands with audit session 10b).
>
> Two related memory-extraction operator knobs are also **admin-settable at runtime**
> in **Settings → Character memory** (admin-only fields, stored instance-wide in
> `app_settings`, overriding every user): **Combined memory pass** (`memoryCombinedPass`,
> the one-call summary+extraction A/B — default OFF) and the **auto-extraction failure
> breaker** (`extractionFailureBreaker`, default 3 — after N consecutive extractor
> failures a chat's background memory updates pause until a success or a message edit).
> No env var, no redeploy.

> **⚠ Reasoning models cost MORE than their visible reply — price and reserve for it.**
> A reasoning model (e.g. DeepSeek-R1, OpenAI o-series, QwQ, `aion-labs/aion-2.0`)
> emits hidden reasoning tokens that the provider **bills as completion tokens —
> often 2–5× the visible output**. When you add one to the catalog:
>
> 1. **Price it for the real token usage**, not the visible reply length — the
>    provider bills you (COGS) for the reasoning tokens too, so an output price set
>    for "normal" models will erode or invert your margin.
> 2. **Set `reasoning: true` AND `reasoningReserveMultiplier`** on that model (e.g.
>    `3`). The multiplier widens the pre-flight credit HOLD so it covers the reasoning
>    blow-up — it changes ONLY the temporary hold, **never the amount charged**.
>    Without it the per-turn reserve under-covers and a low-balance user can finish one
>    turn slightly negative before the gate locks. The `reasoning: true` flag is what
>    the **boot gate** watches (below): it refuses to start if a flagged model has no
>    multiplier. Leave both unset for non-reasoning models.
>
> ```yaml
> catalog:
>   - id: char-reasoner
>     price: { inputPerMillion: 1.20, outputPerMillion: 2.40 }   # what the USER pays
>     reasoning: true                                            # reasoning models only — arms the boot gate
>     reasoningReserveMultiplier: 3                               # reasoning models only
>     backends:
>       - { credential: or-primary, model: aion-labs/aion-2.0, priority: 1 }
> ```
>
> Full reference: `docs/architecture/billing-reserve-and-reasoning.md`. And **always set a hard
> monthly spend limit on the OpenRouter key** — the wallet caps each user, nothing
> caps your total bill.

**Validate the catalog before going live** — this catches a forgotten multiplier
for you:

```bash
OPENROUTER_MANAGED_KEY=sk-or-… npm run check:catalog   # or: node scripts/check-catalog.mjs <path>
```

It reads `data/char-models.yaml`, queries OpenRouter's model metadata, and **fails
with exit 1** on any of four problems (problem 4 is split — see it for which half
blocks and which only warns):

1. **Reasoning reserve** — a model *detected or flagged* (`reasoning: true`) is missing
   `reasoningReserveMultiplier`. It also **warns** when a backend looks like a reasoning
   model but `reasoning: true` is unset — set the flag so the boot gate (below) covers it.
2. **Structured output** — a model flagged `structuredOutput: true` whose OpenRouter
   backend supports neither `structured_outputs` nor `response_format` (a mis-flag
   hard-errors memory extraction every turn; see §8).
3. **Context window (§11.18)** — a declared `contextWindow` **larger** than a backend can
   actually accept (`context_length`). `resolveContextWindow()` *trusts* the declared
   window, so an over-declared value makes the composer build a prompt the provider
   rejects (502 + a wasted wallet hold) — the pre-§11.3 failure. The effective ceiling of
   a multi-backend model is the **minimum** `context_length` across its backends (a
   failover turn must still fit the smallest). The offending model, the declared window,
   and each backend's real limit are printed. A model that declares **no** `contextWindow`
   only warns (it falls back to `maxContextTokens`). The admin editor shows the same as a
   non-blocking warning next to the field; **this deploy check is the enforcement.**
4. **Negative margin (audit F2)** — a branded `price` **below** a backend's cost on
   either leg (per-1M input or output): every turn that backend serves loses money.
   **Only a violation of a cost WE DECLARED (`backends[].cost`) exits 1**
   (margin-integrity-plan.md P4). A violation found only against OpenRouter's
   **LIVE** published pricing prints a loud `⚠️ MARGIN:` line (and a GitHub
   `::warning::` annotation in CI) and **exits 0** — a vendor's pricing page must
   not be able to block a deploy or turn `main` red with no commit, which is
   exactly what happened 2026-08-14. Live-pricing enforcement is the **daily
   in-app sweep's** job (`margin-watch.ts` → `catalog-margin-risk`), which is
   where `price-drift.md` §4 says the real protection lives. A backend with
   neither cost source only warns. Runtime backstop: the `negative-margin`
   payment anomaly (`wallet.ts` `applyLedger`) fires on the first losing debit.
   The same non-blocking channel reports **thin** margin — a positive ratio below
   `MARGIN_WARN` (`src/lib/billing/margin-policy.ts`, currently 1.5×), tunable
   per run with `--warn-below=<x>` (`0` turns the band off). Honest about what
   that buys: the 2026-08-14 jump was +138% and cleared the band in one step, so
   the band catches price **creep**, not jumps.

With the key it's authoritative; without it (or if the API is unreachable) reasoning falls
back to a static name list, and the structured-output/context-window checks warn instead of
failing (unverifiable backend). Exits 0 cleanly when there's no catalog (BYOK-only).
**Run it after any catalog edit and treat a non-zero exit as a blocker.** It also
runs automatically as step 3/8 of `./scripts/deploy.sh` (see §3).

> **Backstop:** the app **refuses to boot** if a catalog model flagged
> `reasoning: true` is missing `reasoningReserveMultiplier` — the same fail-fast as a
> bad migration. The gate keys off the explicit **`reasoning` flag**, not a name regex
> (so a rename is covered iff you flag it, and a bad pattern can't refuse startup); the
> authoritative `check:catalog` above is what catches an *unflagged* reasoning model
> before deploy. Emergency escape hatch (boots anyway, logs the problem):
> `CHAR_ALLOW_UNRESERVED_REASONING=1`.

### Model context-window detection (budget allocator)

> **Agent: nothing here is required for a working deploy** — every input is optional
> with safe defaults. This is informational unless context recall/overflow needs tuning.

The per-turn budget allocator sizes the prompt to the **current** model's real
context length `C`. It resolves `C` in order: branded catalog → **live OpenRouter
`/models`** (keyless, cached globally) → bundled snapshot `data/model-context-windows.json`
+ family aliasing → per-user manual override → operator `maxContextTokens` (8192).

> **The branded catalog `contextWindow` is TRUSTED and load-bearing (§11.18).** For a
> managed model it ranks first — above the live/snapshot detection — so the whole
> budget/clamp/overflow chain composes to exactly that number. Declaring it **above** a
> backend's real limit reproduces the pre-§11.3 failure (compose too large → provider
> 502 → user sees "provider having trouble" + a wasted wallet hold). It is **not**
> auto-clamped at runtime (that would silently override a deliberate private-backend
> choice and hide the misconfig); instead `npm run check:catalog` fails the deploy on it,
> and the admin editor warns. Set it to the backend's real `context_length` (the min
> across backends for a failover model). Leaving it unset falls back to detection above.

- `CHAR_MODEL_CAPS_TTL_SECONDS` (default `900`, min `60`) controls how often the
  live catalog is re-fetched. Optional — blank uses the default.
- `data/model-context-windows.json` is **committed and bundled** (offline/keyless
  fallback). Refresh it when models change with `npm run models:refresh` and commit
  the result; it's never written at runtime. Stale only means a brand-new model
  falls back to the 8192 default until refreshed.
- BYOK users on undetectable providers can set a manual **context window override**
  on `/settings/connection` (per-user, capped at 2M; `0` = auto, a detected window always
  wins). A prompt that exceeds the provider's real window returns a friendly
  `context_overflow` to the user; the raw provider error is logged for admins via
  `report-error` (see §8). No deploy config needed.

### Card-import moderation policy

> **Agent: nothing here is required for a working deploy** — the default ships in
> the image. This is only for a T&S owner editing the hard-block category list.

The categories a character-card import is hard-blocked over (CSAM etc.) are
file-backed config, not TypeScript (see `docs/architecture/prompts.md`). The
**default ships bundled in the image at `config/moderation-policy.yaml`** and is
always present, so a fresh deploy has a valid policy out of the box.

- The loader **fails closed / loud**: a missing, malformed, or **empty** policy
  throws and **blocks imports** rather than silently moderating against nothing.
  `npm run check:env` verifies the resolved policy loads with ≥1 category, so a
  broken file is caught at deploy time.
- **To edit categories without a code deploy:** copy the file onto the mounted
  `data/` volume, set `CHAR_MODERATION_POLICY` to that path (e.g.
  `data/moderation-policy.yaml`), edit it there, and restart the app container.
  Leave `CHAR_MODERATION_POLICY` blank to use the bundled default.
- Editing the bundled `config/moderation-policy.yaml` is a config (YAML) change,
  not a logic change, but still requires a redeploy — use the volume override for
  zero-redeploy edits.

### Generated-image storage (Cloudflare R2)

> **Agent: required only once image generation ships to users** (community slice
> 2b). With the vars blank the app runs normally — nothing generates or serves
> images. Do NOT wire this speculatively; do wire it before enabling generation.

Generated image bytes live in **Cloudflare R2**, not Postgres (community
architecture §3.3). Postgres (`generated_image`, migration 0025) stays the source
of truth and the recovery index; R2 holds dumb blobs keyed by content hash.
Character avatars live in this bucket too (`<sha256>.avatar`, §0
"Avatars → the blob store"); persona avatars stay in Postgres `bytea`.

Setup:

1. **Create a bucket** in the Cloudflare dashboard → R2. Keep it **PRIVATE** —
   do NOT enable the public `r2.dev` URL or a public custom domain. `/img/[hash]`
   is the only reader and the only authorization point; a publicly readable bucket
   would serve every private image around it. `check:env` hard-fails an endpoint
   pointing at `r2.dev` for exactly this reason.
2. **Create an API token** scoped to *Object Read & Write* on that bucket, and set
   all four vars (a partial set is an error — the app then has no usable store):

   ```
   CHAR_R2_ENDPOINT=https://<accountid>.r2.cloudflarestorage.com
   CHAR_R2_BUCKET=<bucket>
   CHAR_R2_ACCESS_KEY_ID=…
   CHAR_R2_SECRET_ACCESS_KEY=…
   ```

   Prove it before deploying: `npm run check:r2 -- .env.production.enc` puts a
   probe object, reads it back byte-for-byte and deletes it with exactly these
   four values (deploy.sh step 2 runs it on every deploy). Under
   `CHAR_ENV=production` it also refuses a bucket or access key shared with
   staging. **What it cannot see:** whether the bucket's public `r2.dev` URL is
   on — no S3 credential can read that setting. Check by hand once: bucket →
   Settings → *Public Development URL* must say **Disabled**, and *Custom
   Domains* must be empty.

3. **Edge cache purge (recommended).** A takedown must not survive in the CDN
   cache — the removal cascade purges `/img/<hash>` by URL. Create a second API
   token with **Zone → Cache Purge** on this zone and set `CLOUDFLARE_ZONE_ID` +
   `CLOUDFLARE_PURGE_TOKEN`. Unset = no purge is sent and the route's bounded
   24 h TTL is the only backstop (the app reports the gap in production).
4. **Enable Cloudflare CSAM Scanning** on the zone: dashboard → account + zone →
   **Caching → Configuration** → *CSAM Scanning Tool* → **Configure**, and give it
   a notification address (matches are emailed once a day with the file paths;
   Cloudflare also blocks the matched content where it can). Managing blocks later
   needs the Admin, Super Admin or Trust & Safety role — Security Center →
   *Blocked Content*.

   ⚠ **It only sees what Cloudflare CACHES.** The tool compares "content served
   for your website through the Cloudflare cache" against the NCMEC hash lists, so
   it scans nothing while `/img/[hash]` responds `Cache-Control: private` (every
   image in slice 2a). It starts covering real traffic when slice 5 serves
   published images `public, max-age=86400`. Turn it on whenever — it is free and
   changes nothing else — but do NOT count it as coverage for private generated
   images. The in-app `image_screen` gate (fail-closed, at generation) is what
   actually decides whether bytes are ever delivered; this is the edge backstop
   on already-public bytes. User UPLOADS are covered in-app by the CSAM upload
   screen (`CHAR_CSAM_SCREEN`, below) before they are ever stored.
   **There is no dev/local equivalent** — it is bound to a proxied Cloudflare
   zone, so a dev server that never passes through the edge cannot be scanned.

5. **Slice 2b — enable generation itself.** The model roster + provider key live
   in the `image_catalog` Postgres doc, seeded once at boot from
   `data/image-models.yaml` (`CHAR_IMAGE_MODELS_CONFIG`). To go live:
   - Copy the tracked template — `cp data/image-models.example.yaml
     data/image-models.yaml` — which carries the full 18-model roster with the
     key redacted. The live file is gitignored, so this copy is the ONLY way the
     roster reaches a fresh host.
   - Put the **Novita API key** into the YAML's `credentials.novita` and push it
     with `npm run image-catalog:seed -- --force` (the doc encrypts it at rest;
     after the first seed the DB is authoritative and a local YAML edit does
     nothing without `--force`). On staging/prod `deploy.sh` runs that `--force`
     re-import from `data/image-models.<env>.enc.yaml` on every deploy (since
     2026-10-17, same as the char catalog), so the enc file in git is the roster.
   - **Runpod rows (since 2026-09-01 — the live roster).** The seven
     `provider: runpod` rows render on our ComfyUI serverless endpoint
     (`docs/roadmap/engineering/runpod-image-generation.md`). They need
     `credentials.runpod` (a Runpod API key, `rpa_…`, from
     console.runpod.io/user/settings) and each row's `backend.endpointId` (the
     endpoint id, `runpodctl serverless list`). `check:catalog` refuses a
     malformed key/endpoint id; `scripts/runpod-preflight.mjs` (deploy step 3/8)
     GETs the endpoint's `/health` and blocks on a revoked key or a deleted
     endpoint. The endpoint's network volume (`char-vol`) holds the checkpoints
     at `models/…` — a new checkpoint is a file on the volume + a catalog row,
     no image rebuild. Post-deploy: one real paid render per runpod row (the
     preflight proves reachability, not that the worker's ComfyUI can load the
     files). The Novita rows stay in the catalog `enabled: false` as dormant
     failover.
   - **The six moderation settings are MANDATORY in every env file** — there
     are no defaults (`src/lib/moderation-config.ts`, owner rule 2026-09-19):
     `CHAR_PUBLISH_SCREEN`, `CHAR_IMAGE_SCREEN`, `CHAR_CARD_SCREEN`,
     `CHAR_CSAM_SCREEN`, `CHAR_MODERATION_POLICY` and
     `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS`. A
     missing or unrecognised value fails in three places, earliest first:
     `check:env` (deploy.sh step 2/8) → `docker compose up` (the keys use `:?`,
     so it aborts naming the key) → the app's boot gate (refuses to start).
     Edit with `npm run env:edit -- .env.production.enc`. Booleans take
     `on/1/true/yes` or `off/0/false/no`.
     - `CHAR_CARD_SCREEN` was renamed from `CHAR_IMPORT_MODERATION`; a leftover
       old key **refuses the boot** instead of being silently ignored.
     - `check:env` additionally **exits 1** when the publish or card screen is
       off in a production env file, and when the image screen is off there.
     - With `CHAR_IMAGE_SCREEN=off` nothing is classified, so every image is
       stored `explicit=true` (unknown is treated as NSFW, never as safe) and
       public gallery/OG art blurs by default; the apparent-minor block — the
       only verdict that blocks a render — is not running.
     - With `CHAR_PUBLISH_SCREEN=off` every persona, character and chat publish
       goes public unscreened and unflagged, and the chat publish size budget
       lifts with it (it only ever bounded screen cost).
     - **`CHAR_CSAM_SCREEN`** (L19) hash-checks every user-UPLOADED image
       after the re-encode (`src/lib/images/csam-screen.ts`). While on it
       needs `CHAR_CSAM_PROVIDER=photodna` + `PHOTODNA_SUBSCRIPTION_KEY`
       (`PHOTODNA_MATCH_URL` optional; blank = the documented Match endpoint):
       `check:env` errors on a blank key, a key that is not one run of
       letters/digits (paste artifact), a non-https URL, and on
       `CHAR_CSAM_PROVIDER=fake` under `CHAR_ENV=staging|production`; the boot
       gate refuses an armed screen with no usable provider. Off is fatal in a
       production env file and a warning elsewhere. On a match the bytes go to
       the sealed `upload_quarantine` table (never served; kept through account
       deletion for the 18 U.S.C. § 2258A one-year preservation), a
       `content_report` with reason `csam_hash_match` is filed and every admin
       is emailed; the uploader sees a generic refusal. A PhotoDNA outage
       refuses uploads with a 503 until it recovers.
       **`CHAR_QUARANTINE_KEY`** (required while the screen is on) seals a
       match's original file and our re-encode in `upload_quarantine`, so
       backups carry only ciphertext: 32 random bytes, base64
       (`openssl rand -base64 32`). `check:env` errors on a malformed value and
       on the public CI test key in staging/production; the boot gate refuses an
       armed screen without it. Both encrypted env files got their own key on
       2026-10-08. **Never rotate or lose it** — rows sealed under it become
       unreadable evidence; the SOPS file in git is its off-server backup.
       Evidence comes out only through `npm run quarantine:export` (see
       moderation-runbook.md §3).
       **State on 2026-10-08:** staging is `off` (no credential yet; `fake` is
       refused there), production is `on`/`photodna` with a BLANK key, so
       `check:env` and `npm run check:photodna` block a prod deploy until the
       owner adds the key (operator-backlog.md → CSAM upload screen). The
       adapter is built and tested against the fake provider only — NOT yet
       live-fired.
     - A screen that is deliberately off logs a `⚠` line at boot and raises a
       `moderation.screen-disabled` breadcrumb in GlitchTip — the only trail
       there is, since an unscreened row stores `screen_verdict='allow'` like
       any other.
   - Make sure the **`char-screen`** vision model exists (enabled) in the
     *char* catalog — the `image_screen` gate runs on it, and while it is
     missing every generation refunds and delivers nothing. (Only matters when
     `CHAR_IMAGE_SCREEN=on`; with the screen off the model is never resolved.)
     A DB that was seeded before 2b doesn't have it: add it via the admin
     Char-models page or `npm run catalog:seed -- --force` — and put it in the
     env's encrypted catalog too, since every deploy re-imports that file over
     admin edits (2026-10-12). Repinning the
     screen to another model later is an `/admin/prompts` edit, no deploy.
   - **After deploying a change to the `image_screen` PROMPT**, check the live
     template at `/admin/prompts`. `syncPrompts` propagates the registry seed
     only for tasks with no held admin edit — an instance whose screen prompt
     was ever edited there keeps its own version, so the current
     "refuse is apparent-minor only, everything else flags" wording has to be
     applied by hand. The code enforces the block either way (the `minor` field
     is forced by provider structured output), but a stale template will reason
     about it badly.
   - Knobs (all optional, compose-forwarded): `CHAR_IMAGE_RATE_PER_MIN` (20) /
     `CHAR_IMAGE_RATE_PER_DAY` (200), `CHAR_IMAGE_REFUSAL_STRIKES` (5 — refused
     renders per user per day before generation pauses for the account; audit
     CH-M2), `CHAR_IMAGE_MODELS_RELOAD_TTL_MS` (5000), and the kill switch
     `CHAR_IMAGE_GENERATION=off` (blank = on).

6. **Prompt playground test key.** `CHAR_PROMPT_TEST_API_KEY` is the DEDICATED
   credential the `/admin/prompts` playground runs on — playground calls never
   touch the catalog production key. Unset means the playground is disabled AND
   new prompt versions cannot pass the activation gate (a version needs one
   passing test of its exact template+model before it goes live; rollbacks and
   already-live versions are exempt), so prompt tuning is effectively frozen —
   `check:env` WARNs. The key must be valid for the provider the tested model's
   backend routes through (today: OpenRouter). No static preflight can verify
   it (which provider it must fit is per-model), so the documented
   **post-deploy check** is: open `/admin/prompts/<any task>` → Edit → run one
   playground test and see a result card (a bad key surfaces the provider's
   401 loudly; spend lands as "prompt-test cost" on `/admin/analytics`).
   The flow playground (`/admin/prompts/flows`) runs on the same key; note its
   optional image render spends the REAL image-catalog credential (no test-key
   seam exists for the image provider) — the render toggle shows the per-image
   cost and that spend is also marked as prompt-test cost.

Notes:

- Nothing to back up separately — see `docs/operations/backups.md`; R2 durability
  plus the `generated_image` index is the recovery story.
- **Local dev needs none of this**: with the four vars blank the store falls back
  to `data/blobs/<hash>` on disk. That fallback **throws under
  `NODE_ENV=production`**, so it can never silently become the production path.
- **`CHAR_FAKE_IMAGE` is the image twin of `CHAR_FAKE_INFERENCE`** (test seam,
  fakes only the Novita HTTP calls): NODE_ENV-contained, default-off, and
  `check:env` fails a prod env file that carries it.

### Error monitoring (GlitchTip)

> **REQUIRED since 2026-08-22 (owner call).** `SENTRY_DSN` is boot-required in
> EVERY environment: `src/lib/observability-gate.ts` refuses to start unless the
> DSN is set, well-formed (dash-less key), **and** the backend answers a live
> ingest probe — unreachable included. `npm run check:env` errors on a blank or
> malformed DSN, and the GlitchTip preflight (`npm run check:glitchtip`, run by
> `deploy.sh` step 2/8) blocks the deploy unless a canary event is accepted,
> actually **stored** (async worker proven alive via `GLITCHTIP_API_TOKEN`), and
> the project has ≥1 alert rule. The ONLY escape hatch is the explicit
> `CHAR_ALLOW_NO_OBSERVABILITY=1` (CI runners set it; an operator may set it in
> a genuine emergency — every report then silently no-ops).
>
> **Post-deploy check (the one leg code can't verify):** the preflight's canary
> event must have produced a notification e-mail — if it didn't, fix the
> GlitchTip e-mail settings / alert-rule recipients; events were stored but
> nobody is being told.
>
> **Mid-run detection:** the app also runs an hourly **observability heartbeat**
> (`src/lib/observability-heartbeat.ts`, `CHAR_OBS_HEARTBEAT_INTERVAL_MS`, 0 =
> off): a canary through the real SDK path, store-verified via
> `GLITCHTIP_API_TOKEN` (forwarded to the container). A miss — backend died
> after boot, worker/redis down, token revoked — screams via container log +
> the Discord billing webhook, the channels that don't depend on the broken
> backend. Without the token it degrades to send-only. Optional extra for the
> app-fully-down case: point a GlitchTip **uptime monitor** at the public
> `/api/health` (GlitchTip → Uptime → Add monitor).

GlitchTip is a Sentry-API-compatible error tracker, so the app's
`@sentry/nextjs` SDK reports to it unchanged. Every error payload is scrubbed
(`src/lib/sentry-scrub.ts`, reusing the same `redactSecrets` guard that keeps
secrets out of client responses) and stays on **your** infra — nothing goes to a
third-party cloud.

It ships as an overlay file (`docker-compose.glitchtip.yml`); the app stack and
the GlitchTip stack are deployed together on the same host.

1. **Set the overlay secrets** in `.env.production` (generate with `openssl rand -hex 24`):

   ```bash
   GLITCHTIP_POSTGRES_PASSWORD=...      # URL-safe (no / + = @ :)
   GLITCHTIP_SECRET_KEY=...
   GLITCHTIP_DOMAIN=https://glitchtip.char.chat   # the public dashboard origin
   GLITCHTIP_OPEN_REGISTRATION=true               # TEMPORARY — for first signup only
   # GLITCHTIP_HOST_PORT=8001   # only if 8000 is already taken on this host
   ```

2. **Bring up the overlay** alongside the app (both `-f` files):

   ```bash
   docker compose --env-file .env.production \
     -f docker-compose.prod.yml -f docker-compose.glitchtip.yml up -d
   ```

   The `glitchtip-migrate` one-off creates the schema; `glitchtip-web` listens on
   `127.0.0.1:${GLITCHTIP_HOST_PORT:-8000}` — the port is configurable
   (`GLITCHTIP_HOST_PORT` in `.env.production`) for hosts where 8000 is already
   in use by another service; it defaults to 8000.

3. **Proxy the dashboard** — add a host nginx server block for
   `glitchtip.char.chat` → `http://127.0.0.1:${GLITCHTIP_HOST_PORT:-8000}` (same
   TLS/proxy pattern as the app in §5; substitute the actual port you set).

4. **Create the admin account + project** — open `https://glitchtip.char.chat`, sign
   up (works because open registration is on), then **create an Organization → create a
   Project** (platform: *Next.js*). Copy the **DSN** it shows you — it looks like
   `https://<key>@glitchtip.char.chat/<project-id>`.

5. **Close registration** — set `GLITCHTIP_OPEN_REGISTRATION=false` and re-up the
   overlay so your error dashboard isn't open to the world.

6. **Wire the two DSNs** into `.env.production`. Same key + project id; only the host
   differs:

   ```bash
   # server-side (runtime): rewrite the DSN to the INTERNAL origin so reports
   # never leave the private docker network
   SENTRY_DSN=http://<key>@glitchtip-web:8080/<project-id>
   # browser (build-time, inlined): the PUBLIC origin the browser can reach.
   # Leave blank to capture server errors only (no client SDK, smaller bundle).
   NEXT_PUBLIC_SENTRY_DSN=https://<key>@glitchtip.char.chat/<project-id>
   ```

   > **DSN gotcha:** use the DSN **exactly** as the dashboard shows it — its key is a
   > 32-char hex string (e.g. `4116db96238642319b748a31f499607c`), **not** a dashed UUID.
   > The SDK silently rejects a malformed/dashed DSN ("Invalid Dsn" → transport disabled)
   > while `flush()` still returns `true`, so a bad DSN *looks* fine but sends nothing.
   > When you rewrite the host for `SENTRY_DSN`, change only the host — keep the hex key
   > and project id identical. `npm run check:env` (run by `deploy.sh`) **hard-fails the
   > deploy** if the DSN key contains dashes/non-alphanumerics — the one mistake that
   > otherwise ships a silently-disabled reporter.

   Run `npm run check:env` — it validates the DSN shape, **errors out (aborting the
   deploy) on a dashed key**, and warns if only the client DSN is set. Then rebuild
   (the client DSN is baked at build time):

   ```bash
   docker compose --env-file .env.production \
     -f docker-compose.prod.yml -f docker-compose.glitchtip.yml up -d --build
   ```

7. **Verify** — trigger any server error (e.g. run a Connection test with a bad API
   key, which routes through `logUpstreamError`) and confirm an issue appears in the
   GlitchTip project. `docker compose ... logs glitchtip-web` shows ingest activity.

**Upstream events carry TAGS, and that is what makes them actionable.**
`logUpstreamError(scope, status, raw, context)` promotes the context scalars to
GlitchTip tags, so you can filter/alert on the thing that broke rather than reading a
stream of identical "upstream failed" messages. The ones worth building searches on:

| Scope | Tags | What a spike means |
|---|---|---|
| `llm-task/generate` | `task`, `model`, `promptId`, `attempt`, `code`, `timeout_ms`, `elapsed_ms` | One attempt failed. A `code=timeout` cluster on one `model` = that pin is too slow for its task — repin it in `/admin/prompts`. |
| `llm-task/exhausted` | same, plus `chain`, `duration_ms`, `run_id` | A user got **nothing**. This is the alert-worthy one; a recovered fallback never emits it. |
| `images.generate` | `stage`, `model`, `code`, `duration_ms` | `stage` separates the image provider from R2 storage, the safety screen, and the DB write. |

The durable half lives in Postgres, not here: a failed task run records
`failure_code` + `failure_detail` on its `llm_task_run` row (surfaced per prompt version
in **Admin → Analytics → Prompts**, and per run in **Admin → Prompts → Recent runs**),
and a failed image generation records an `image_generation_failed` analytics event.
GlitchTip can be down or off without losing the record.

### Derived trace platform (self-hosted Langfuse)

> **Agent: skip this entire section unless you were explicitly asked to enable the
> trace platform.** Nothing here is required for a working deploy. With
> `CHAR_PROMPT_PLATFORM` blank/`fake` (the default) the app makes **zero** Langfuse
> calls — leave it off and skip this.

Optional, **fully self-hosted**, and **off by default**. It mirrors prompt-management
LLM task-run traces to a Langfuse dashboard for observability/eval. Postgres stays the
**system of record**; Langfuse is a **derived, rebuildable** copy — if it's down the app
is unaffected (`writeTrace`/`deleteTraces` are best-effort and never throw into a task or
an account deletion). The one hard rule: **trace bodies are intimate 18+ content, so the
whole stack MUST be yours — never `*.langfuse.com`.** `npm run check:env` hard-fails the
deploy on a cloud host or an exposed `NEXT_PUBLIC_LANGFUSE_*` key.

**The stack is six stateful services** (`docker-compose.langfuse.yml`, a SEPARATE
compose project from the app):

| Service | Role | Exposure |
| --- | --- | --- |
| `langfuse-web` | Console + ingest/query API the app talks to | `127.0.0.1:${LANGFUSE_WEB_PORT:-3100}` — host nginx / VPN fronts it |
| `langfuse-worker` | Async ingestion + trace-deletion queue | internal only |
| `postgres` | Langfuse control plane (own DB, own volume) | internal only |
| `clickhouse` | Trace store (the bulk of the data) | loopback only |
| `redis` | Cache + BullMQ queue (`maxmemory-policy=noeviction`) | loopback only |
| `minio` | Raw event/media **blobs** (S3-compatible) | loopback only |

All six images are **pinned to `tag@sha256:digest`** (validated against Langfuse
**v3.221.1**); `renovate.json` bumps the pins via PR — never hand-drift them.

**Resource sizing.** Realistic floor **8 GB RAM** to boot (Phase 0 confirmed a 6 GB box
OOM-kills Langfuse's Postgres); **16 GB / 4 vCPU** for production comfort. ClickHouse
alone wants **4–8 GB** and runs background merges; Redis is small (100–500 MB) but uses
`noeviction`, so the queue **errors rather than evicts** — monitor its depth
(`docker compose -p char-langfuse logs -f langfuse-worker`) and MinIO disk growth.

1. **Write an overlay env file** — its OWN file, NOT `.env.production` (no var
   collisions; the app never reads it). Every `${VAR:-default}` in the compose is a
   **dev-only** fallback — write a complete `.env.langfuse.production` with real values
   so no weak default (e.g. `miniosecret`) survives into prod:

   ```bash
   # .env.langfuse.production  (gitignored — .env*.local pattern won't catch this name;
   #  keep it out of git yourself)
   NEXTAUTH_URL=https://langfuse.char.chat    # MUST match the origin/port you serve
   LANGFUSE_WEB_PORT=3100                      # host loopback port nginx proxies to
   NEXTAUTH_SECRET=...                         # openssl rand -base64 32
   SALT=...                                    # openssl rand -base64 32
   ENCRYPTION_KEY=...                          # openssl rand -hex 32 (64 hex — LF's own secrets)
   POSTGRES_PASSWORD=...                       # openssl rand -hex 24 — Langfuse's PG, not the app's
   DATABASE_URL=postgresql://postgres:<that-password>@postgres:5432/postgres
   CLICKHOUSE_PASSWORD=...                     # random
   REDIS_AUTH=...                              # random
   MINIO_ROOT_USER=...                         # random
   MINIO_ROOT_PASSWORD=...                     # random
   TELEMETRY_ENABLED=false
   # First-boot bootstrap of the org/project/key pair (see .env.langfuse.local.example):
   LANGFUSE_INIT_ORG_ID=char ; LANGFUSE_INIT_PROJECT_ID=char   # + INIT_* keys/user
   ```

   (`.env.langfuse.production` is gitignored explicitly — the repo's `.env*.local`
   pattern would not have caught this name.) **`npm run check:env` validates this file**
   when `CHAR_PROMPT_PLATFORM=langfuse`: it **hard-fails** the deploy if any secret above
   is still its dev default (`miniosecret`, an all-zeros `ENCRYPTION_KEY`, …) or if
   `DATABASE_URL` still carries `:postgres@` after you changed `POSTGRES_PASSWORD`. Keep
   this file beside `.env.production` on the deploy host so the check can see it.

2. **Bring up the stack** — its own project (`-p char-langfuse`), TWO `-f` files (the base
   compose + the prod overlay that lets the app reach it internally — see step 4). The app
   stack (project `char`) must already be up, because the overlay joins its network. It
   **self-migrates**: the web/worker containers run the Postgres + ClickHouse migrations on
   boot, gated by the compose healthchecks (`depends_on: condition: service_healthy`), so
   the data services are ready before migrations run — no manual migrate step:

   ```bash
   docker compose -p char-langfuse --env-file .env.langfuse.production \
     -f docker-compose.langfuse.yml -f docker-compose.langfuse.prod.yml up -d
   docker compose -p char-langfuse ps          # all six healthy before proceeding
   ```

   > Use **both** `-f` files on every `char-langfuse` command (up / `ps` / `logs` / down),
   > exactly like the GlitchTip overlay — otherwise Compose treats the prod-overlay
   > differences as drift. (This is a separate project from the app, so it does NOT change
   > the app's own single-`-f` deploy commands.)

3. **Put the console behind your perimeter** — it exposes raw trace bodies, so treat its
   login as admin-equivalent. Proxy `langfuse.char.chat` → `127.0.0.1:${LANGFUSE_WEB_PORT}`
   over TLS (same pattern as §5) and gate it (VPN / SSO / IP-allowlist), or don't expose
   it publicly at all. Create an org → project → **Settings → API Keys** → a key pair.

4. **Wire the app** in `.env.production` (server-only — no `NEXT_PUBLIC_`):

   ```bash
   LANGFUSE_HOST=http://langfuse-web:3000   # internal docker DNS — resolvable because the
                                            # step-2 prod overlay joined langfuse-web to
                                            # the app's char_internal network. No egress.
   LANGFUSE_PUBLIC_KEY=pk-lf-...            # from the console, step 3
   LANGFUSE_SECRET_KEY=sk-lf-...
   CHAR_PROMPT_PLATFORM=langfuse            # THE SWITCH — leave blank/fake until here
   ```

   `http://langfuse-web:3000` works verbatim once the prod overlay is applied (step 2) —
   no host origin, no public DNS. Then run `npm run check:env` (aborts the deploy on a
   cloud host or a missing key), and rebuild the app so the flag takes effect:

   ```bash
   npm run check:env && ./scripts/deploy.sh
   ```

   Verify reachability before trusting it (from inside the app container):

   ```bash
   docker exec char-app wget -qO- http://langfuse-web:3000/api/public/health && echo REACHABLE
   ```

5. **Verify** — trigger an enhance-description task and confirm the trace appears in the
   Langfuse project (filter by User). Adapter failures report to GlitchTip under
   `prompt.langfuse.*` scopes; the keys are scrubbed (`sentry-scrub.ts`), never logged.

**Backups are a THREE-store job** — see §10.

## 9. Updates

```bash
git pull
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
```

Rebuilding is required after code changes. The `NEXT_PUBLIC_*` flags
(e.g. email-verification UI, Turnstile site key, PostHog key) are baked at build
time, so changing them needs a rebuild, not just a restart.

Schema changes: any new Drizzle migration in `migrations/` runs when the rebuilt
app boots (idempotent, advisory-locked) — but **boot now fails fast**, so a
migration that errors keeps the new container down rather than serving a broken
schema. **Safest upgrade order: run the `npm run db:migrate` one-off (section 4)
*before* starting the new app**, and gate on `npm run db:migrate:status` (exits
non-zero if anything is still pending). Re-run the Better Auth migrate one-off
only if a release note calls out an **auth**-schema change. To revert a bad
migration, `npm run db:rollback -- --yes`. Full reference + rollback details:
[db-migrations.md](db-migrations.md).

> **If error monitoring (§8) is enabled**, this stack was brought up with *two* `-f`
> files, so updates must use both too — otherwise Compose treats the GlitchTip
> containers as orphans:
> ```bash
> docker compose --env-file .env.production \
>   -f docker-compose.prod.yml -f docker-compose.glitchtip.yml up -d --build
> ```
> Never pass `--remove-orphans` with only `-f docker-compose.prod.yml` while GlitchTip is
> running — it will delete the monitoring containers. If monitoring is **not** enabled,
> use the single-file command above as-is.

## 10. Backups

Almost all state is in **Postgres** now: auth, billing/usage, chats, personas,
lorebooks, vector memory, the character store, and persona avatars
(`persona.avatar_blob`). **Character avatars are NOT in the `pg_dump`**: they are
R2 objects beside the generated images, covered only by R2's durability — the
bucket is in no backup (`docs/operations/backups.md` §3). The char data volume
holds only encrypted BYOK secrets, admin settings, and the `char-models.yaml` seed.
(`docs/operations/backups.md` + `scripts/backup.sh`/`restore.sh` cover the dev/local
flow; in prod the data dirs live in named volumes, so back them up like this:)

```bash
mkdir -p ~/char-backups && cd ~/char-backups

# 1. Postgres (custom format — restorable with pg_restore). Includes persona
#    avatars; character avatars + generated images are in R2, not here.
docker exec char-postgres pg_dump -U char -d char -Fc > char-db-$(date +%F).dump

# 2. char data volume (BYOK secrets + admin settings + catalog seed). Small; any
#    old avatar tree left on it is unread, so exclude it.
docker run --rm -v char_char-data:/data -v "$PWD":/out alpine \
  tar czf /out/char-data-$(date +%F).tar.gz \
    --exclude='./char-store/avatars' --exclude='./users' -C /data .
```

Run it from cron and ship the archives off-box. To restore: stop the stack,
restore the volume with the inverse `tar xzf`, `pg_restore` the dump into a fresh
DB (persona avatars come back with it; character avatars were never off R2), then `up -d`.

> **If the Langfuse trace platform (§8) is enabled, back up THREE more stores.** Its
> trace bodies are a **second intimate-content corpus** (18+), so treat these exactly
> like the main DB — **encrypt the archives at rest** and ship them off-box.
>
> Langfuse is a **derived** copy, so a **cold volume snapshot** is the simplest thing an
> operator can run reliably (no ClickHouse backup-disk to configure, no per-store auth to
> get right) and it's automatically consistent across all three stores. Briefly stop the
> stack — **the app is unaffected** (trace writes are best-effort) — tar the three data
> volumes, restart. The volume names are the verified `char-langfuse` project names:
>
> ```bash
> docker compose -p char-langfuse -f docker-compose.langfuse.yml \
>   -f docker-compose.langfuse.prod.yml stop
> for v in postgres clickhouse minio; do
>   docker run --rm -v char-langfuse_langfuse_${v}_data:/data -v "$PWD":/out alpine \
>     tar czf /out/lf-${v}-$(date +%F).tar.gz -C /data .
> done
> docker compose -p char-langfuse --env-file .env.langfuse.production \
>   -f docker-compose.langfuse.yml -f docker-compose.langfuse.prod.yml up -d
> # Encrypt before shipping off-box (never leave these plaintext), e.g.:
> #   for f in lf-*-$(date +%F).tar.gz; do age -r <recipient-key> "$f" > "$f.age" && rm "$f"; done
> ```
>
> **Restore:** stop the stack, `tar xzf` each archive back into a fresh volume of the same
> name, then `up -d`. Restore all three from the **same** snapshot for consistency; if the
> set is ever lost, it's only the derived copy — the app rebuilds fine from its own DB.

## 11. Common operations

```bash
# Stop (data kept)
docker compose -f docker-compose.prod.yml down
# Stop AND wipe ALL data (destructive)
docker compose -f docker-compose.prod.yml down -v
# Tail one service
docker compose -f docker-compose.prod.yml logs -f char
```
