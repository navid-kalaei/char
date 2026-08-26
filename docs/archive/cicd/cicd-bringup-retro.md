# Retro — staging + CI/CD bring-up (2026-08-06 → 08-08)

What actually happened when [`staging-and-cicd-bringup.md`](staging-and-cicd-bringup.md)
was executed, and what it teaches. The forward-looking half — the distilled
sequence for prod or a fresh box — is the
[**replay book**](../../operations/environment-replay-book.md); this doc is why the replay book
looks the way it does.

## The headline numbers

- **Estimated:** "roughly a full day." **Actual: three days** — and the overrun
  was almost entirely *pre-existing debt the bring-up surfaced*, not the
  bring-up itself: a red `main` (4 CI blockers), a nightly workflow that had
  **never once run green** (8 stacked failures, each hidden behind the previous),
  a host with node installed but on no shell's PATH, and a box with zero RAM
  headroom (first real rebuild was OOM-killed → 8G swapfile).
- **32 traps** are now in the trap index. Nearly all fail **silently** — the
  defining property of this whole exercise.
- End state: staging live behind Access, auto-deploy proven green, storage +
  backups execution-verified, cron monitoring installed and heartbeat-proven.

## What went well — keep doing these

1. **The progress log + cold-resume notes** (§0.1). Three days of work across
   many sessions never lost state, because every session updated "where to pick
   up" and — critically — recorded *how each step was verified*, not just that
   it was done. The "trust the machine over this table" check commands caught
   stale-checklist drift twice.
2. **Execution-verification culture.** Every claim that was only *plausible*
   eventually turned out wrong somewhere; every claim that was *executed* held.
   The storage layer went from "configured" to "proven" only via round-trips:
   R2 write→read→byte-compare, restic push→restore→sha256-compare, pg_dump →
   scratch-restore → 66/66 tables. None of those found a bug — but the same
   method applied to the cron lines found two (below) *before* they were
   installed, which is the point.
3. **Deploy gating worked as designed.** `deploy.sh`'s ordered abort chain
   (decrypt → check:env → check:catalog → unconditional backup → build+migrate →
   health gate) meant every failure died loudly *before* touching the running
   stack. The OOM kill, the missing catalog keys, the CHANGE_ME placeholders —
   all caught at the gate, none reached users.
4. **Writing findings into repo docs immediately** (not memory, not chat). The
   §0.1 log was worth more to later sessions than any private memory. Same-day
   doc updates are why the trap index is trustworthy.

## What bit us — the five recurring shapes

Almost every incident is one of these five patterns. Recognizing the shape is
faster than memorizing 32 traps:

1. **Tools that infer behaviour from file names/extensions.**
   `sops exec-env` can't read `*.enc` (extension picks the store format, no
   override flag) — the runbook's own cron lines were broken as written.
   Next.js drops a root-level config key with only a warning. `npm`'s shebang
   makes "node works by absolute path" useless. *Lesson: run the exact line
   that will be scheduled, in the environment that will run it (cron ≠ your
   shell), before writing it anywhere.*
2. **State bugs masquerading as code bugs.** CI's "Character not found" was a
   missing boot-seeded prompt row. The nightly's BYOK 403s were an empty
   managed catalog on a fresh DB. The billing 403s were a CI admin without 2FA
   — the security gate *working*. `${VAR:-}` in compose passes empty string,
   and `numEnv("") = 0` silently disabled prod's ledger-integrity scan for its
   whole life. *Lesson: when a test fails only in CI, diff the DATABASE STATE
   first, the code second.*
3. **One host, two stacks: shared-by-default is the enemy.** Everything not
   explicitly namespaced leaked: image tags needed env-scoping, `$(hostname)`
   disambiguates nothing in alerts, one restic repo would have cross-pruned
   envs, RAM was shared until the OOM kill. The isolation table in bring-up
   §7.3a is the complete map. *Lesson: for every shared resource ask "what
   makes this safe?" — 'nothing yet' is a common answer.*
4. **Per-user `$HOME` split-brain.** Deploys write `BACKUP_DIR` under the
   *deploying user's* home: runner deploys → `/home/runner/char-ops/…`, by-hand
   → `/root/char-ops/…`. A root cron with the default path would have backed up
   an **empty directory and reported success forever.* *Lesson: any path that
   depends on `$HOME` or `$USER` is a config value, not a default.*
5. **Dashboards whose data model doesn't match intuition.** Cloudflare: a
   Bypass policy attached to a multi-destination app opens *every* destination
   (measured); the policy wizard defaults to Allow (which looks right in the
   list and still 302s); Access breaks ACME renewal 90 days later; WAF rules
   are zone-wide by default. *Lesson: dashboard steps get verified with `curl`
   from outside, never by re-reading the dashboard.*

## What can be automated next time (ranked)

1. **`scripts/bootstrap-host.sh`** — §5 as an idempotent script: apt packages,
   sops from the upstream .deb, node symlinks into `/usr/local/bin` (the
   cron-safe fix), `~/char-ops` dirs, age-key presence + decrypt test. ~an hour
   to write, converts the most error-prone manual phase into one command.
2. **Commit `r2check.mjs` into `scripts/`.** It exists only as a single copy at
   `/root/char-ops/` on the host — the one storage-verification tool is itself
   unbacked-up and would not survive the box.
3. **Committed crontab per env** (e.g. `ops/crontab.staging`) + an install
   one-liner, instead of hand-typed `crontab -e`. The working lines already
   exist in §10.2–10.3; freezing them in git ends the "naive line fails" class.
4. **`check-env.mjs` `rk_live_` fix** — the known hole (staging guard matches
   `sk_live_` only; prod-side mirror image). Must land before any live key.
5. **A consolidated `verify:ops`** that runs the whole post-setup proof ladder
   (health, verify:edge, r2 round-trip, restic snapshot count, cron heartbeat
   age) — the replay book's §V as one command.

## What stays manual — accept it

Dashboard clicking with no API worth scripting: Cloudflare (Access apps, WAF
rule, Turnstile, categorization, CSAM tool), Stripe Dashboard (webhook events,
keys), Resend domain verification, Discord app + invite, password-manager
custody, and the geo-block's self-IP verification (deliberately unautomatable —
§3.8 explains why). The replay book marks each with 🖱 and a time estimate; the
total is ~2–3 h of clicking, and pretending otherwise is how estimates said
"one day."
