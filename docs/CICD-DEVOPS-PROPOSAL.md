# CI/CD & DevOps design proposal

Status: **CONFIRMED & IMPLEMENTED (laptop side)** (2026-07-26). All §11
decisions were confirmed by the owner (5: staging on the same host; 6: CI
hardening bundled; 8: folder tidy skipped). Build-order steps 0–5, the CI
hardening, off-host backups (§13.3, restic → B2), failure notifications
(§13.6, Discord webhook), and the disk alarm (§13.5) are implemented. One
deviation from §7.2: no `seed-langfuse.mjs` — the compose-native
`LANGFUSE_INIT_*` vars already make Langfuse org/project/keys reproducible
from env, so a REST seed script would duplicate a platform feature. What
remains is the one-time host-side setup (runner install, age key on host,
staging nginx/DNS/cert, B2 bucket, cron lines, repo secret) — runbook in
`docs/operations/deployment.md` §0b.

This document restates the requirements gathered from the owner, describes the
current state, and proposes a complete CI/CD + DevOps process that satisfies
each requirement with the fewest new moving parts. Read top to bottom; §11
lists the concrete decisions to confirm and §12 the build order.

---

## 1. Requirements

As stated by the owner (numbering kept for cross-reference):

| # | Requirement |
|---|-------------|
| R1 | Staging must deploy automatically on push to a designated branch (`dev` or `staging` — agent to decide). |
| R2 | The pipeline must be **traceable**: what is deployed where, from which commit, when, by whom. |
| R3 | Other services exist with their own compose files (e.g. the local Langfuse stack) and must fit the process. |
| R4 | Breaking changes sometimes break the migration phase; **backup (and a restore path) must be taken care of before migration**, not remembered manually. |
| R5 | Health checks and project state matter; the dependency set will grow (e.g. Prometheus / Grafana later). The design must leave room without building it now. |
| R6 | Some migrations need **one-off custom scripts** (e.g. moving data between tables), not just schema DDL. |
| R7 | Services own their own data (e.g. Langfuse prompts/config); it must be possible to set that data per environment reproducibly. |
| R8 | There are many YAML + env configurations; they must not sprawl or drift. |
| R9 | Secrets must remain safe. |
| R10 | Not everything goes through a pull request — some commits land **directly on `main`**; triggers must account for that. |
| R11 | Staging and production differ in **domain and configuration**. |
| R12 | The CI/CD itself must be **testable and debuggable on the local machine** — it must be possible to verify the pipeline will work *before* pushing code or triggering it. |
| R13 | The prod/staging configuration files themselves must be **maintained safely**: never losable, change-tracked ("when did this value change?"), editable by the developer on both the laptop and the server — but by nobody else. |

Additional constraints from the project itself:

- Solo developer, single deploy host, `docker compose` production stack,
  gated `scripts/deploy.sh` *(already exists)*.
- CI on GitHub Actions: `ci.yml` (static / unit / database jobs) and
  `nightly.yml` (server-boot billing e2e + security gates) *(already exist)*.
- `deploy.sh` already accepts an env file argument (`./scripts/deploy.sh
  .env.staging`) — the staging seam exists in the script today.
- Strict per-user isolation and 18+/2FA gate invariants make the **security
  suites** (`test:route-guard`, `test:2fa`, `test:onboarding`) first-class
  pipeline citizens.
- The fake-inference seam (`CHAR_FAKE_INFERENCE`) deliberately requires a
  non-production server, so e2e billing runs against `next dev`, never a prod
  build. This is a containment feature, not a gap to "fix".

---

## 2. Design summary (one paragraph)

Feature branches → PR → CI → `main`. A long-lived **`staging` branch** is the
staging deploy trigger: pushing or merging to it deploys to staging
automatically via a **self-hosted GitHub Actions runner on the deploy host**
running the existing `deploy.sh .env.staging`. Production deploys stay
**manual** (same script, `.env.production`), so direct-to-`main` pushes (R10)
can never auto-ship to prod. Every deploy is stamped with the git SHA (image
tag + `/api/health`), recorded as a GitHub "environment" deployment (R2).
`deploy.sh` gains an **unconditional pre-migration backup** (R4). Each
auxiliary service (Langfuse now, monitoring later) is its **own compose stack
on a shared Docker network** with its own lifecycle and backup scope (R3, R5,
R7). All per-environment divergence lives in exactly one `.env.<env>` file —
compose files and code are environment-agnostic (R8, R11). Real secrets never
leave the host or laptop unencrypted; GitHub only ever holds test-mode keys
(R9); the env files themselves are **SOPS/age-encrypted and committed to
git**, so they are versioned and unlosable (R13). One-off data
migrations are in-repo migrations (SQL or idempotent boot-backfill), rehearsed
on staging against a restored prod backup (R6).

---

## 3. Branching, triggers, and environments

### 3.1 Branch model

| Branch | Role | CI | Deploy |
|--------|------|----|--------|
| feature branches | day-to-day work | full CI on PR | never |
| `main` | trunk; always releasable | full CI on every push (PR merge **or** direct push — R10) | **manual** to production |
| `staging` | "deploy this to staging now" | CI-lite (see §3.3) then auto-deploy | **automatic** to staging (R1) |

**Decision: the branch is named `staging`, not `dev`** — it names the
*environment it feeds*, not a workflow stage, and leaves room for a `dev`
branch later if a second developer ever makes one useful.

`staging` is not a merge station on the way to `main`. It is a *pointer*: you
push to it (usually `git push origin main:staging` or
`git push origin my-feature:staging`) whenever you want that code running on
the staging host. It may lag, jump around, or be force-pushed freely.

### 3.2 Why production stays manual (R10)

Because commits sometimes land directly on `main`, any auto-deploy-from-`main`
rule would ship every stray push to production. Instead:

- **Staging = automatic** (cheap, isolated, test-mode keys — being wrong is fine).
- **Production = a deliberate act**: either run `./scripts/deploy.sh` on the
  host, or trigger the `deploy-prod` workflow via `workflow_dispatch` (§3.4).
  Both paths run the same script; the workflow adds traceability (§5).

### 3.3 Workflows and their triggers

| Workflow | Trigger | What it runs |
|----------|---------|--------------|
| `ci.yml` *(exists)* | `pull_request`, `push: main` | static (tsc, lint, drizzle-kit check, route-guard, catalog template) ∥ unit ∥ database (full migration bootstrap + DB suites) |
| `nightly.yml` *(exists)* | cron 07:00 UTC, `workflow_dispatch` | server-boot billing e2e, security gates (2FA + onboarding), high-count property invariants |
| **`deploy-staging.yml`** *(new)* | `push: staging` | CI-lite gate (`tsc` + `lint` + `test:route-guard` on a GitHub runner), then on the **self-hosted runner**: `./scripts/deploy.sh .env.staging` |
| **`deploy-prod.yml`** *(new)* | `workflow_dispatch` only | on the self-hosted runner: `./scripts/deploy.sh .env.production` |

Notes:

- The staging deploy does **not** wait for the full database CI job — staging
  *is* the integration test for deploys; a broken migration on staging is the
  system working as intended (it's what staging is for). The CI-lite gate only
  stops obviously-broken pushes (type errors, unguarded routes).
- `nightly.yml` additionally gains a `pull_request` trigger **filtered to
  auth-surface paths** (`src/lib/auth/**`, `src/proxy.ts`,
  `src/app/**/layout.tsx`, onboarding routes), running only its security-gate
  steps. Rationale: today a 2FA/gate regression is caught up to 24 h after
  landing; for this project that latency is wrong. The path list mirrors the
  gate surface already enumerated in `CLAUDE.md`.
- Recommended small hardening from the earlier review (independent of the new
  requirements, bundled here): `timeout-minutes` on every job; move the
  `database` job's hand-maintained suite list from `ci.yml` into one
  `test:ci:db` script in `package.json` (single-source rule); add a Docker
  production-build job to CI (catches `NEXT_PUBLIC_*` ARG-wiring breakage
  before any deploy); cache the embedding model for `test:vectors`.

### 3.4 The self-hosted runner (keystone decision)

A GitHub Actions **self-hosted runner installed on the deploy host**, labelled
e.g. `deploy-host`. Deploy workflows run *on that machine*, so:

- No SSH keys or host credentials stored in GitHub (R9).
- The workflow simply executes the local, already-gated `deploy.sh` — the
  script stays the single deploy path whether invoked by hand or by CI.
- Every deploy becomes a visible workflow run: commit, actor, timestamp, full
  log (R2).

Runner hygiene: install as a systemd service under a dedicated user; that user
needs docker-group access and read access to the env files; restrict the
runner to this repository; deploy workflows declare
`environment: staging` / `environment: production` so GitHub's Environments UI
shows per-environment deployment history.

*(Fallback if a self-hosted runner is unacceptable: an SSH-based deploy step
with a locked-down key — `command="/opt/char/scripts/deploy.sh …"` in
`authorized_keys`. Strictly worse on R9; only if the runner can't be run.)*

---

## 4. Environments & configuration (R8, R11)

**The one rule: compose files and code are environment-agnostic. Every
per-environment difference lives in exactly one file: `.env.<env>`.**

- `deploy.sh` already parameterizes on the env file — that seam is kept as-is.
- `.env.production.example` remains the **single contract** for what variables
  exist. `.env.staging` and `.env.production` are both instances of it.
  `check:env` (already run by `deploy.sh` step 1) validates whichever file is
  being deployed.
- Everything in R11 is *just a variable*: base URL / domain, cookie domain,
  Stripe live-vs-test keys, Discord OAuth app (one app per environment),
  Turnstile keys, Langfuse host.
- **Never fork a compose file per environment.** A forked staging compose
  drifts and then staging tests nothing. If staging must structurally diverge
  (it shouldn't on one host), use a compose `--profile`, not a second file.
- New: a `CHAR_ENV=staging|production` variable, plus a **safety assertion in
  `check-env.mjs`**: when `CHAR_ENV=staging`, refuse live-mode Stripe keys
  (`sk_live_*`) and require the staging domain. A paste mistake becomes a
  failed pre-flight instead of a live-money incident.
- Staging on the same host runs under a different compose **project name**
  (`-p char-staging`), different published ports, different Postgres
  database/volume, and its own data directory — full isolation from prod on
  one machine.

Config inventory: the set of YAML/env files stops sprawling because each file
has exactly one owner-concern — `docker-compose.prod.yml` (app stack, shared),
`docker-compose.langfuse.yml` (Langfuse stack, shared),
`.env.<env>` (all divergence), `.env.production.example` (the contract).
Anything new must name which of these it is.

### 4.1 Configuration philosophy: three tiers, by change cadence

The general principle real projects converge on — and the frame for every
config decision in this document — is that configuration splits by **how often
it changes**, and each tier has a different correct home:

| Tier | What | Home | Applied | "What's on prod?" answered by |
|------|------|------|---------|-------------------------------|
| 1. Topology | compose files, workflows, Dockerfile | git, plaintext | at deploy | `git log` |
| 2. Environment wiring | domains, keys, secrets — `.env.<env>` | git, **SOPS-encrypted** (§8) | at boot | git history + `check:env` + `config:diff` |
| 3. Runtime tunables | flags, knobs, model lists, settings | **Postgres + admin UI** | immediately (hot) | the admin page |

- Tier 1 is deliberately *not* hot-reloadable: restart-to-apply is a known,
  tested state transition (immutable-infrastructure principle). Its
  maintainability comes from the §9 "YAML is glue" rule — the files stay small
  and boring.
- Tier 2 gains a keys-only **`config:diff`** script (prints which variable
  *names* differ between `.env.staging` and `.env.production`, never values)
  so cross-env drift is a command, not archaeology.
- Tier 3 already exists in this codebase — instance settings via `/admin` and
  the `char_catalog` table (which was *migrated out of YAML* for exactly this
  reason, gaining cross-replica hot propagation). **Promotion rule: a config
  value that changes twice without an accompanying code change moves from
  tier 2 to tier 3.** No external config service (Consul, LaunchDarkly, etc.)
  — the existing settings/catalog machinery is the tier-3 home.

---

## 5. Traceability (R2)

Three layers, all cheap:

1. **Image = commit + environment.** `deploy.sh` tags the built image
   `char-app:<env>-<git-sha>`, and tags the previously-running image
   `char-app:<env>-previous` before building. Rollback = `compose up` pinned to
   `previous` (or any earlier SHA still present). The `<env>` half is not
   decoration: staging and prod share one docker daemon on the host, and
   `NEXT_PUBLIC_*` is baked into the client bundle at build time, so a bare
   `:<sha>` tag lets whichever environment built last overwrite the other's
   image — and a `--no-build` rollback then serves the wrong environment's
   Turnstile site key and Sentry DSN. Tag pruning is env-scoped for the same
   reason (an unscoped "keep newest 5" let staging evict prod's rollback history).
2. **The app knows its version.** The git SHA is passed as a build arg and
   exposed by `/api/health` (alongside the existing health signal). "What is
   staging running?" is one `curl`.
3. **GitHub Environments.** Deploy workflows declare their environment, so
   github.com shows a per-environment deployment timeline: SHA, actor, time,
   log. Manual on-host deploys are still traceable via layers 1–2 (and the
   deploy log line `deployed <sha> at <time>` that `deploy.sh` will append to a
   local `deploys.log`).

---

## 6. Data: backups, migrations, breaking changes (R4, R6)

### 6.1 Backup is part of the deploy, not a memory (R4)

`deploy.sh` gains a step **before** the migrate service runs:

```
==> 2.5/4  Backup (pre-migration)
    ./scripts/backup.sh --tag pre-deploy-<git-sha>   # timestamped + SHA-stamped
    prune to last N (default 10) pre-deploy backups
```

Properties:

- **Unconditional.** It is structurally impossible to run a migration
  without a fresh backup. No flag to skip it (a `--no-backup` escape hatch is
  deliberately *not* provided; if backup fails, the deploy aborts — that is
  the correct behavior when the safety net is broken).
- The backup is stamped with the SHA being deployed, so "which backup matches
  the state before deploy X" is never archaeology.
- **The restore path is the rollback story**: `restore.sh` (scratch-verified
  first, per the existing backup docs) + `compose up` on `char-app:previous`.
  Documented as a numbered runbook in `docs/operations/deployment.md`.

### 6.2 Breaking-change rehearsal

The staging flow from §3 is the rehearsal mechanism: for a scary migration,
restore the latest prod backup into staging's database, push the branch to
`staging`, and watch the migrate service run against **prod-shaped data** —
the one failure class per-PR CI (which migrates from *empty*) cannot see.
Then deploy prod.

### 6.3 One-off data-move scripts (R6)

**Rule: a "run once manually" script is not allowed to exist.** It gets run on
one environment and forgotten on the other, or run twice. In preference order:

1. **Plain SQL inside a normal Drizzle migration.** Moving data between tables
   is DML; migrations already run exactly once, in order, on every
   environment, inside the gated deploy. (Precedent: the avatar backfill in
   migration 0014.)
2. **Idempotent boot-backfill** when application code is genuinely needed
   (hashing, external calls, JSON transformation): guarded by a marker/flag
   check so re-running is a no-op. (Precedent: the `published_character`
   backfill at boot, migration 0019.)
3. Only if it truly cannot be automatic (multi-hour, needs babysitting): a
   script in `scripts/one-off/` that (a) records completion in a
   `one_off_migrations` marker table and refuses to re-run, and (b) is listed
   in the deploy runbook for the release that needs it. This is the escape
   hatch, expected to stay almost empty.

All three ride the same rehearsal path (§6.2).

---

## 7. Multi-stack services & observability (R3, R5, R7)

### 7.1 The stack pattern (R3)

**One compose stack per concern, joined by a shared external Docker network,
each with its own lifecycle:**

| Stack | Compose file | Lifecycle |
|-------|-------------|-----------|
| app (char + postgres + migrate) | `docker-compose.prod.yml` *(exists)* | `deploy.sh` per §3 |
| Langfuse (web, worker, ClickHouse, MinIO, Redis, its Postgres) | `docker-compose.langfuse.yml` *(exists)* | its own runbook (`docs/operations/langfuse-local-dev.md`); upgraded independently, **never** as a side effect of an app deploy |
| monitoring (Prometheus, Grafana) | `docker-compose.monitoring.yml` *(future — see §7.3)* | independent |

- Stacks communicate over a shared `external: true` network; each stack's
  compose file joins it. No stack reaches into another's containers.
- A thin **`scripts/stack.sh`** (or Makefile) is the registry of stacks:
  `stack.sh up|down|logs|backup <stack> <env>`. Its only job is that the
  growing set of stacks stays *enumerable* — one place answers "what runs on
  this host?"

### 7.2 Service-owned data (R7)

Two categories, two treatments:

- **Runtime data** (Langfuse traces, its ClickHouse/MinIO/Postgres stores):
  joins the **backup scope** of its own stack — `stack.sh backup langfuse`
  wraps the existing 3-store Langfuse backup. Each stack owns its backup
  script; the pre-deploy backup of §6.1 covers only the app stack (an app
  deploy doesn't touch Langfuse's stores).
- **Configuration data** (Langfuse org/project/API keys, prompt definitions,
  anything you'd need to reproduce on a fresh environment): must be
  **seedable from the repo via API**, never click-configured. The existing
  REST client in `src/lib/prompts/platform.ts` is the natural base for a
  `scripts/seed-langfuse.mjs` (idempotent: create-if-missing). Rule of thumb:
  click-configured state is state you will lose; seed-scripted state is code.
  (Note the app's own prompt store — `llm_prompt` in the app database — is
  already covered by app backups; this bullet is about the *external*
  service's side.)

### 7.3 Observability growth (R5)

Deliberately **not built now** (YAGNI), but the seams are left ready:

- The app healthcheck (already gating deploys in `deploy.sh` step 4) stays the
  canonical liveness signal; `/api/health` grows the version stamp (§5).
- When Prometheus/Grafana become real: they arrive as
  `docker-compose.monitoring.yml` on the shared network, scraping
  `/api/health` (or a `/metrics` endpoint added then) plus node/container
  exporters — **zero changes to the deploy pipeline**, because the stack
  pattern (§7.1) already accommodates any new stack.
- Until then, error observability remains Sentry/GlitchTip via
  `report-error.ts` *(exists)*.

---

## 8. Secrets & env-file custody (R9, R13)

### 8.1 The R13 problem

Gitignored env files are a **single unversioned copy on one machine**: no
history ("when did this value change?"), no diff, no recovery if the host
dies, and cross-env comparison by memory. The compose/workflow YAML never had
this problem (it's git-tracked); the pain is specifically the secret-bearing
`.env.production` / `.env.staging`.

### 8.2 The scheme: SOPS + age — encrypted env files, committed to git

[SOPS](https://github.com/getsops/sops) encrypts a file's **values** while
leaving variable **names** plaintext; [age](https://age-encryption.org) is the
key format it pairs with. The repo gains:

```
.sops.yaml                 # committed: which public key encrypts which files
.env.production.enc        # committed: names visible, values ENC[AES256_GCM,...]
.env.staging.enc           # committed
```

What this buys, mapped to R13:

- **Never losable** — every clone/push/repo-backup carries the config. Host
  dies → `git clone` + one key restores production config exactly.
- **Tracked** — git history *is* the config history; because names stay
  plaintext, `git diff` shows *which* variables changed (values stay opaque).
  Each change is a commit with a date and message.
- **Safe** — values are AES-256-GCM encrypted (authenticated — tampering is
  detected); a leaked repo exposes nothing.

Workflow: **edit** with `sops .env.production.enc` (decrypts into `$EDITOR`,
re-encrypts on save; commit like any file). **Deploy**: `deploy.sh` decrypts
transiently (`sops -d` to a temp file or `sops exec-env`), runs `check:env`
and compose against it, removes it — plaintext never persists on disk.

### 8.3 How the encryption + access model works

There is **no passphrase**; access is **possession of a private key file**.

- `age-keygen` (run once per project) produces a **public key** (`age1...`,
  not secret, committed in `.sops.yaml` as the recipient) and a **private
  key** (one `AGE-SECRET-KEY-1...` line, kept in
  `~/.config/sops/age/keys.txt`).
- Encrypting a file: SOPS generates a fresh random AES-256 **data key**,
  encrypts every value with it, then encrypts the data key to each recipient
  public key and stores those wrapped copies in the file's own metadata block.
  The file carries its own lockbox.
- Decrypting/editing: SOPS reads the private keys in `keys.txt`, matches one
  against the file's recipients, unwraps the data key. Key present → it just
  works; key absent → impossible. Hence exactly the R13 access model:
  - **developer's laptop** (has the key) → can edit;
  - **deploy host** (same key, placed once at provisioning) → `deploy.sh`
    decrypts; the self-hosted runner therefore needs nothing from GitHub;
  - **anyone else cloning the repo, and GitHub's own runners** → ciphertext
    only.
- Laptop-theft protection comes from full-disk encryption (FileVault)
  underneath the key file; optionally the key file itself can be
  passphrase-wrapped (`age -p`) or held in the Secure Enclave
  (`age-plugin-se`, Touch ID per edit) — but the server still needs a plain
  file key as a second recipient, so the pragmatic default is: plain key file
  on both machines, disk encryption underneath.

### 8.4 Per-project keys

**One keypair per project.** `~/.config/sops/age/keys.txt` is just a list —
one private-key line per project; SOPS automatically picks the matching key
from the file's metadata, no selection needed. Each repo's `.sops.yaml` binds
that project to its own public key. Result: the laptop opens everything;
**each server holds only its own project's key** and can decrypt nothing else
— a compromised host or leaked key exposes one project, not all. (Stricter
per-directory key files via `SOPS_AGE_KEY_FILE` + direnv is possible but is
organization, not security.)

### 8.5 Key custody & disaster recovery

The entire secret surface collapses to one ~60-char private key per project.
Each lives in exactly three places: the laptop's `keys.txt`, the deploy
host's `keys.txt`, and **the password manager as its own entry** (e.g. "age
key — char"), which is the disaster-recovery copy. Losing all three = losing
the encrypted files' contents; the password-manager copy is what makes that
practically impossible.

Multi-developer extension (future): each person generates their own keypair;
add their public key to `.sops.yaml`; `sops updatekeys .env.*.enc` re-wraps
the data key for the new recipient. Revocation = remove their public key +
`updatekeys` + **rotate the underlying secrets at the providers** (they've
seen the old values — removal stops future reads, not past knowledge).

### 8.6 Placement table

| Where | What lives there | What must NEVER live there |
|-------|-----------------|---------------------------|
| Repo | `.env.production.enc`, `.env.staging.enc` (SOPS-encrypted), `.sops.yaml`, `.env.production.example` (the plaintext *contract*: names + placeholders) | any plaintext real value; any private key |
| Laptop + deploy host | `~/.config/sops/age/keys.txt` (the private key), transient decrypted env during edit/deploy only | — |
| Password manager | the age private key per project (recovery copy) | — |
| GitHub Actions secrets | **test-mode keys only** (Stripe test keys for nightly — already the case) | any live credential, any SSH deploy key, **the age key** |

### 8.7 Caveats (honest)

- **Git history is forever.** A secret rotated out of the file remains
  decryptable in old commits by any holder of the age key. Acceptable while
  only you hold the key — but it means a *compromised* secret must be rotated
  at the provider (Stripe, Discord, …), same as today; re-encrypting the file
  alone fixes nothing.
- Workflow logs must not print decrypted env contents; `deploy.sh` already
  only echoes check results — keep it that way.
- **Backups contain secrets and all user data** — they stay on the host (or
  are encrypted before any off-host copy). The backup pruning in §6.1 bounds
  how much history a host compromise exposes.
- Larger-team alternatives (Vault, Doppler, Infisical, 1Password CLI) add a
  UI, per-person access control, and audit logs — worth it when *multiple
  people* need scoped secret access; for one person and one host they add a
  service dependency without adding anything SOPS+git doesn't provide.

---

## 9. Local testability of the pipeline itself (R12)

**The enabling principle: YAML is glue, scripts are logic.** A workflow step
may only ever call an npm script or a script in `scripts/` — never contain
inline logic (no multi-line `run:` blocks doing real work). Everything the
pipeline does is then a command you can run and debug locally; the workflow
file adds only the trigger and the machine. Several §3 items already serve
this rule (`test:ci:db` single-sourcing, `deploy.sh` as the only deploy path).

The layers, from most- to least-often used:

1. **`npm run ci:local`** *(new)* — runs the same gates as `ci.yml`, locally:
   `tsc --noEmit`, `lint`, `drizzle-kit check`, `test:route-guard`, catalog
   template check, `npm test`, and (with Colima up) the database job against a
   **throwaway `pgvector/pgvector:pg18` container** on a spare port — the same
   image CI's service container uses, so a green local run is a faithful
   predictor. Run it before any push that matters; it answers "will CI pass?"
   without pushing.
2. **Deploy dress rehearsal on the laptop.** Because the deploy workflows do
   nothing but invoke `deploy.sh <env-file>`, testing the script locally *is*
   testing the deploy pipeline. `./scripts/deploy.sh .env.local-staging` under
   Colima — with a distinct compose project name, ports, and volumes — runs
   the entire real sequence (check:env → check:catalog → backup → build →
   migrate → health gate) end to end on your machine. This is also how the
   §6.1 backup step and §6.2 migration rehearsal get debugged before staging
   ever sees them.
3. **`actionlint`** *(new dev dependency of the repo, and a step in
   `ci:local`)* — static validation of the workflow YAML itself: expression
   typos, wrong event/field names, shellcheck on `run:` blocks. Catches the
   large majority of workflow-file bugs in milliseconds, pre-push.
4. **`act` (nektos/act)** — actually executes workflow jobs in local Docker
   containers, for debugging YAML-level behavior (job wiring, `if:`
   conditions, matrix/trigger logic) when actionlint isn't enough. Caveats,
   honestly: service containers and self-hosted-runner jobs don't map 1:1, so
   use it for the GitHub-hosted CI jobs, not the deploy jobs (which layer 2
   covers better anyway); on Apple Silicon run with
   `--container-architecture linux/amd64`. Positioned as an occasional
   debugging aid, not the daily loop.
5. **`workflow_dispatch` on every workflow** — the escape valve for the last
   mile: any workflow can be triggered manually on any branch, so first-time
   verification of a new workflow never requires pushing to `main` or
   `staging`.

What genuinely cannot be tested locally (kept deliberately tiny): the
self-hosted runner installation itself, GitHub's environment/secret bindings,
and the real host's env files. That residue is verified once, on staging —
which is exactly what staging is for.

---

## 10. Requirement → design mapping

| R# | Answered by |
|----|-------------|
| R1 | `staging` branch → `deploy-staging.yml` on the self-hosted runner (§3.1, §3.3) |
| R2 | SHA-tagged images + `/api/health` version + GitHub Environments + `deploys.log` (§5) |
| R3 | stack-per-concern on a shared network + `stack.sh` registry (§7.1) |
| R4 | unconditional pre-migration backup in `deploy.sh`, restore = documented rollback (§6.1) |
| R5 | healthcheck stays the gate; monitoring arrives later as its own stack, pipeline unchanged (§7.3) |
| R6 | data migrations are migrations: SQL → boot-backfill → marker-tracked one-off, all rehearsed on staging (§6.3) |
| R7 | per-stack backup scope + idempotent API seed scripts for service config (§7.2) |
| R8 | env-file-only divergence; compose files env-agnostic; every config file has one named concern (§4) |
| R9 | host-only real secrets; GitHub holds test keys only; encrypted-or-local backups (§8) |
| R10 | full CI on every `main` push (already true); prod deploy never automatic (§3.2) |
| R11 | domain/keys/OAuth per env are variables in `.env.<env>`; `CHAR_ENV` safety assertion in check-env (§4) |
| R12 | YAML-is-glue rule + `ci:local` + local deploy rehearsal + actionlint/act + `workflow_dispatch` everywhere (§9) |
| R13 | SOPS+age: env files encrypted in git — versioned, unlosable, possession-based edit access on laptop + server only (§8.2–8.5) |

---

## 11. Decisions to confirm

1. **Staging branch is named `staging`** (not `dev`), used as a deploy
   pointer, force-push allowed. — OK?
2. **Self-hosted runner on the deploy host** as the deploy mechanism (vs. the
   SSH fallback). — OK?
3. **Prod deploys stay manual** (`workflow_dispatch` or on-host script) — no
   auto-deploy from `main`. — OK?
4. **No `--no-backup` escape hatch** in `deploy.sh`: backup failure aborts the
   deploy. — OK?
5. Staging runs **on the same host** as prod (separate compose project, ports,
   volumes) — or do you have/want a second machine?
6. Bundle the §3.3 CI hardening items (timeouts, `test:ci:db`
   single-sourcing, Docker build job, auth-path PR trigger for security
   gates) into this work — or defer them?
7. **Adopt SOPS + age for env-file custody** (§8): encrypted
   `.env.production.enc` / `.env.staging.enc` committed to the repo, one age
   keypair for this project (laptop + host + password manager), `deploy.sh`
   decrypts transiently. — OK?
8. **`scripts/` folder grouping** (§14.3): do the optional one-shot tidy into
   `ops/ db/ checks/ tests/ one-off/` alongside build-order step 5 — or keep
   the directory flat?

## 12. Build order (once confirmed)

0. Local test harness first (R12): `ci:local` script + actionlint + a
   `.env.local-staging` for the deploy rehearsal — so every later step is
   verified on the laptop before it ever runs on GitHub or the host.
1. SOPS + age bootstrap (R13): keypair, `.sops.yaml`, encrypt + commit the
   env files, `deploy.sh` transparent decryption, key into the password
   manager + host; plus the keys-only `config:diff` script (§4.1).
2. Self-hosted runner + `deploy-staging.yml` + `deploy-prod.yml` + `.env.staging.enc` (+ `CHAR_ENV` guard in check-env) — unlocks R1, R2, R9, R10, R11.
3. `deploy.sh`: pre-migration backup + SHA/`previous` image tags + `deploys.log` + step-numbering fix — R4, rest of R2.
4. `/api/health` version stamp + docs update (`deployment.md` §0 runbook: staging flow, rollback runbook).
5. `scripts/stack.sh` + Langfuse backup wiring + `seed-langfuse.mjs` — R3, R7.
6. CI hardening bundle (if confirmed in decision 6).
7. Nothing for R5 now — first monitoring stack lands whenever you actually want Grafana.

---

## 13. Additional considerations (flagged before confirmation)

Things the sections above don't cover but that will bite if unplanned:

1. **Staging needs real HTTPS plumbing, not just an env file.** A staging
   domain (e.g. `staging.char.chat`: DNS record + TLS cert + whatever fronts
   prod today — reverse proxy config is currently *not described in this
   doc* and must be inventoried), a **separate Discord OAuth app** with the
   staging redirect URI, and a **Stripe test-mode webhook endpoint**
   registered for the staging URL. None of this is code; all of it is
   one-time setup the §12 build order should absorb into step 2. ⚠️ Open
   question: what terminates TLS in prod today (Caddy/nginx/Cloudflare)? The
   answer determines how staging gets its cert.
2. **Restoring prod data into staging (§6.2) copies real user data.** From
   that moment staging is a second system holding PII + chat content and must
   be secured *like prod* (same host helps; but staging's port must not be
   casually exposed, and staging admin accounts are real-data admin
   accounts). Alternative for routine rehearsal: a scrub step in the restore
   (null out emails/secrets) — worth building only if staging ever opens to
   anyone but you.
3. **Off-host backups are still missing — the biggest remaining single point
   of failure.** SOPS solves *config* loss; user data does not survive the
   host dying. One encrypted offsite copy (restic or rclone to B2/S3, age- or
   repo-key-encrypted, cron on the host, prune policy) closes it. Cheap,
   should be its own small build-order item; until it exists, "backup" means
   "backup unless the disk itself dies."
4. **Self-hosted runner security rule: nothing PR-triggered may ever run on
   it.** A workflow that runs on `pull_request` executes the *PR's* code; on
   a self-hosted runner that code runs on the machine holding prod secrets
   and the age key. The split in §3.3 already respects this (only
   `deploy-*.yml`, triggered by `push: staging` / `workflow_dispatch`, use
   the runner) — this line makes it a stated invariant: **CI jobs run on
   GitHub-hosted runners, deploy jobs on the self-hosted one, never mixed.**
   Keep the repo private; if it ever goes public, revisit the runner
   entirely.
5. **Disk hygiene on the host.** SHA-tagged images (§5), pre-deploy backups
   (§6.1), staging + prod + Langfuse volumes, and npm/build caches all
   accumulate on one machine. `deploy.sh` should end with a bounded prune
   (keep last N SHA images; backups already pruned to N; periodic
   `docker system prune` guidance in the runbook) — and the host needs a disk
   alarm even before Grafana exists (a trivial cron + the §7.3 healthcheck is
   enough).
6. **Failure notification.** An auto-deploy that fails silently is worse than
   a manual one. GitHub emails on workflow failure by default — confirm
   that's noisy enough for you, or add a one-step Discord-webhook notify on
   `failure()` to `deploy-staging.yml` and `nightly.yml`. Related expectation
   to state plainly: a compose deploy has **seconds of downtime** while the
   app container recreates; zero-downtime deploys are deliberately out of
   scope (YAGNI at this traffic).

---

## 14. The `scripts/` directory: what stays, what (optionally) changes

Assessment of the perceived "too many .sh files" problem — measured, it
isn't one: `scripts/` holds ~115 files, of which only **three** are shell
(`backup.sh`, `restore.sh`, `deploy.sh`); the rest are TypeScript (~74) and
`.mjs` (~37) — overwhelmingly the `test:*` suites plus db/check tooling.

### 14.1 The three shell scripts stay shell — deliberately

They are host-bootstrap glue around `docker compose` / `pg_dump`, and they
must work on a **fresh or half-broken host before `npm ci` has run**. A Node
rewrite would make the disaster-recovery path depend on `node_modules`
existing — which is precisely when it won't. Rule going forward: **shell only
for the thin host-boundary layer** (the three above, plus the future
`stack.sh`); anything with real logic is TS/mjs.

### 14.2 The current stack IS the modern stack — no replacement

For a TypeScript project, the contemporary standard shape is exactly what
exists here:

- **`package.json` scripts = the single command registry.** Nobody browses
  `scripts/`; the `test:*` / `check:*` / `db:*` list is the index. This is
  also the single-source rule (§3.3's `test:ci:db`) doing its job.
- **TS/`.mjs` for script logic**, run via tsx/node — not bash.
- **Minimal sh at the host boundary** (§14.1).

Explicitly rejected (with reasons, so this isn't relitigated later):

- **`just` / Taskfile / Make as a task runner** — would duplicate the
  package.json registry; a second command index is exactly the two-lists
  drift this project's fragility rules ban.
- **Rewriting the .sh trio in Node** (zx/execa) — breaks the
  no-node_modules recovery property. (zx/execa remain fine as libraries
  *inside* an `.mjs` that grows gnarly subprocess logic — a per-file choice,
  not a migration.)

### 14.3 Optional one-shot tidy: folder grouping

The only real (mild) issue is flat-directory discoverability. If desired, a
single mechanical pass groups by concern:

```
scripts/ops/       backup.sh, restore.sh, deploy.sh, stack.sh   (host boundary)
scripts/db/        db-setup.mjs, db-rollback*.mjs, migrate-status…
scripts/checks/    check-env.mjs, check-catalog.mjs, config-diff…
scripts/tests/     all *-tests.ts / *-e2e.mjs suites + workers
scripts/one-off/   marker-tracked one-offs (§6.3) — expected near-empty
```

Cost: renames + updating every reference in `package.json`, `ci.yml`,
`nightly.yml`, and docs — one sweep, purely mechanical. Benefit: a readable
`ls`, nothing more. **Verdict: optional; if done, do it alongside build-order
step 5** (which already creates `stack.sh` and `one-off/`), so the reference
sweep happens once.
