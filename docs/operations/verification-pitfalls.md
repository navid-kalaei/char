# Verification pitfalls — how to actually prove something works here

Every entry below is a trap that **produced a confident wrong answer** during real
work on this repo, not a hypothetical. They share one shape: *a check that looked
like it passed, or a fact that looked established, while the opposite was true.*

Read this before saying "verified". Add to it whenever a check fools you.

---

## 1. `ci:local` is a predictor, not CI. `act` runs the real thing.

`npm run ci:local` re-implements CI's steps in `scripts/ci-local.mjs`. It is fast
and catches most breakage — but:

| | `ci:local` | `act` |
|---|---|---|
| Runs the workflow YAML | ❌ reimplements the steps | ✅ executes the real files |
| Platform | your macOS/arm64 | Linux container (amd64, like CI) |
| **`docker-build` job** | ❌ **skipped entirely** | ✅ covered |
| Service containers | its own `docker run` | ✅ the workflow's `services:` block |

So `ci:local` cannot catch a broken `services:` block, a bad job-level `env:`, a
step-ordering mistake, or **anything platform-specific** — which is exactly the
class a timing-sensitive test lives in.

**Rule:** `ci:local` before every push. `act` when you changed a workflow, or when
a test passes locally and fails in CI. Neither replaces a real CI run for
`docker-build`.

### `act` on this machine (Colima, Apple Silicon)

Two flags are mandatory; without them you get errors that look like act is broken:

```bash
export DOCKER_HOST="unix://$HOME/.colima/default/docker.sock"   # Colima isn't at the default path
act -j unit-tests -W .github/workflows/ci.yml --container-daemon-socket -
```

- Without `DOCKER_HOST`: *"failed to connect to the docker API at
  unix:///var/run/docker.sock"*.
- Without `--container-daemon-socket -`: *"error while creating mount source path
  … operation not supported"* — act tries to MOUNT the socket into the job
  container and Colima's VM can't bind a macOS path. The dash disables that mount;
  fine for any job that doesn't need docker-in-docker (**not** `docker-build`).

> ### ⚠ An act "Job failed" is NOT evidence your change broke something
> On Apple Silicon act runs `linux/amd64` under emulation, and vitest workers
> crash there under resource pressure:
> ```
> Error: Worker exited unexpectedly
> ❌ Failure - Main Unit tests (vitest)
> ```
> That is infrastructure, not your test. It was briefly mistaken for a
> reproduction of a real CI failure — an A/B where the "before" run failed for a
> reason unrelated to the code being tested, which is worse than no experiment at
> all because it looks like proof.
>
> **Always open the log and find the failing ASSERTION by name** before drawing
> any conclusion from an act run. If you only need Linux (not amd64 specifically),
> add `--container-architecture linux/arm64` to run native and avoid the crash.

---

## 2. A pipe DESTROYS the exit code. `| tail` turns a failure into "exit 0".

This produced three false "the build succeeded" readings in a single session:

```bash
npx next build 2>&1 | tail -25      # exit status is TAIL's, always 0
```

The build had died with `Export encountered an error on /sitemap.xml/route`, and
the harness dutifully reported success.

**Rule:** never judge a piped command by its exit status. Either read the output
and look for the real verdict line, or use `set -o pipefail`, or capture to a file
and grep it. When a background job reports "exit 0", **that is not evidence**;
open the log.

---

## 3. "Passes locally, fails in CI" is usually DATABASE STATE, not code.

`test:character-edit` failed in CI on two `clone-to-edit` cases and passed
perfectly on a dev machine — 36/36. The cause was not the code and not the
platform:

Slice 5a routed publishing through the §10.1 screen, whose first act is
`getActivePrompt("publish_screen")`, which **fails closed** when no active row
exists. Prompt rows are seeded at **boot** (`instrumentation.ts` →
`seedPromptsIfAbsent`). A test script never boots the app — so:

- a dev database that has ever run `next dev` **already has the row** → passes
- CI's freshly-bootstrapped database has none → publish returns 503 → the test's
  next line throws a misleading `Error: Character not found`

**Rule:** when CI disagrees with your machine, reproduce on a **fresh** database
before touching code:

```bash
docker exec char-postgres psql -U char -d postgres -c 'CREATE DATABASE char_ci_repro;'
DATABASE_URL=postgresql://char:…@127.0.0.1:55432/char_ci_repro npm run db:setup
DATABASE_URL=…/char_ci_repro NODE_ENV=test npm run test:<suite>
```

**Corollary:** any suite that exercises an LLM task must call
`seedPromptsIfAbsent()` in setup — `task-exec`, `task-outcome`, `prompt-admin`
and `character-edit` all do.

**Second corollary:** a `catch {}` that converts a rich error into a generic
result code (`screen_unavailable` → "temporarily unavailable") makes this class of
failure much harder to read. The 503 said nothing about a missing prompt row.

---

## 4. `numEnv("")` is **0**, not the fallback — and compose passes empty strings.

`Number("")` is `0`, which is finite, so `numEnv` returns it. This is
**deliberate and tested** (`env-flags.test.ts:112` documents it and warns future
readers not to "fix" it). Meanwhile `docker-compose.prod.yml` writes
`${VAR:-}` for a blank var, which sets the variable to `""`.

Result: a var documented as *"Blank/unset = ON at the 24h default"* is
**silently OFF in production**, because `intervalMs <= 0` returns early. That is
exactly what happened to `CHAR_INTEGRITY_INTERVAL_MS` — the daily wallet
ledger-integrity scan never ran.

**Rule:** in compose, an interval/limit whose blank value means *"use the code
default"* MUST carry an explicit default mirroring the code constant
(`${CHAR_INTEGRITY_INTERVAL_MS:-86400000}`), the way `CHAR_RETENTION_INTERVAL_MS`
does. Blank is only correct when blank genuinely means **off**
(`CHAR_RECONCILE_INTERVAL_MS`).

**Verify with docker's own interpolation, not by reading YAML:**

```bash
docker compose --env-file <plain.env> -f docker-compose.prod.yml config | grep INTERVAL_MS
```

---

## 5. "Installed" ≠ "on `PATH`" ≠ "on cron's `PATH`".

`node` was installed on the prod host (two nvm builds, both runnable by absolute
path) yet `command -v node` failed in **every** shell — non-interactive, login,
and with a TTY — because nvm was sourced by no init file. `npm` failed even by
absolute path, since its shebang is `#!/usr/bin/env node`.

An audit that greps for "is it installed" gets this wrong in both directions.

**Rule:** verify a tool in **the context that will use it**:

```bash
ssh host 'node --version'                      # non-interactive — what deploy.sh gets
ssh host 'env -i /bin/sh -lc "node --version"' # bare env — what CRON and systemd get
```

Fix by symlinking into `/usr/local/bin`, never by sourcing nvm in `~/.bashrc`:
the latter fixes interactive shells and leaves cron silently broken.

---

## 6. `BatchMode=yes` silently SKIPS a passphrase-protected SSH key.

The server returns `Permission denied (publickey,password)` — identical to "wrong
key" or "wrong username". Hours can go into guessing usernames when the key was
right all along and simply never offered.

**Rule:** before concluding a key is wrong, check it's loaded and usable:

```bash
ssh-add -l                                     # is it in the agent at all?
ssh-keygen -y -P "" -f ~/.ssh/<key> >/dev/null 2>&1 || echo "PASSPHRASE-PROTECTED"
```

Related: rapid key/user guessing trips the server's rate limiter, after which
every attempt fails *differently* (connection closed, not "permission denied") —
so results gathered during the ban are meaningless. Space attempts out.

---

## 7. Verify a cert with the tool that will USE it.

`openssl pkey -noout -modulus` produced **empty output** for a perfectly valid
key, whose MD5 (`d41d8cd98f00…`, the hash of the empty string) then "proved" a
cert/key MISMATCH that did not exist.

**Rule:** compare moduli with `openssl rsa -noout -modulus`, and treat the
consumer as authoritative:

```bash
nginx -t -c /tmp/ssltest.conf     # a throwaway config using the real cert+key pair
```

If nginx loads the pair, the pair is good — no amount of openssl plumbing beats
the actual consumer.

---

## 8. Know which checks CANNOT be run yet, and say so.

Some things are only observable in a browser or only after deploy:

| Check | Earliest real verification |
|---|---|
| Turnstile **site key ↔ hostname** binding | a browser rendering the widget (`siteverify` validates the SECRET, never the site key's domain list) |
| The WAF geo-block | a request from a blocked jurisdiction (temporarily match your own IP, then REMOVE the clause) |
| CSAM scanning coverage | never fully — it only sees CACHED bytes |

**Rule:** don't let "I confirmed it in the dashboard" stand in for a check. Say
which verification is deferred and to when, then actually do it — for Turnstile
that is the §9.6 functional pass, where the browser console shows error `110200`
(domain not allowed) if the hostname is wrong.

---

## 9. Zone-wide settings change things you weren't looking at.

Cloudflare's SSL mode is **per zone**, not per hostname. Switching to
**Full (strict)** before `staging.char.chat` had a matching origin certificate
would have thrown 526 on staging, because the origin was still presenting
prod's Let's Encrypt cert (SANs: `char.chat`, `www.char.chat` only).

**Rule:** for any zone-wide or account-wide toggle, enumerate **every** hostname
it covers and check each one first. Order: install the cert → wire the server
block → *then* flip the mode.

---

## 10. Measure the system; don't grep the doc.

Two claims in this repo's own runbook were wrong in opposite directions: it said
to `apt install` a node that was already present, and it described `§5` as a
verification step for a box that had almost nothing installed. Both survived
review because nobody had run the commands **on the box**.

**Rule:** a runbook statement about live infrastructure is a hypothesis until
measured. When someone asks "are you sure?", re-verify with a **different method**
than the one that produced the original answer — a second run of the same flawed
check just reproduces the same wrong answer with more confidence.
