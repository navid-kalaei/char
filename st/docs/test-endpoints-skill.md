# `/test-endpoints` — Hurl endpoint-testing skill (design + final skill)

This document captures the full design for a Claude Code custom skill that generates and
runs [Hurl](https://hurl.dev) tests for every SillyTavern HTTP endpoint, verifies which are
functional, and validates request/response shapes — in parallel, safely.

It contains:

- [`/test-endpoints` — Hurl endpoint-testing skill (design + final skill)](#test-endpoints--hurl-endpoint-testing-skill-design--final-skill)
  - [1. Why a custom skill](#1-why-a-custom-skill)
  - [2. Parallelization strategy](#2-parallelization-strategy)
  - [3. Server facts verified from source](#3-server-facts-verified-from-source)
  - [4. Dependency analysis](#4-dependency-analysis)
    - [Dependency clusters (one ordered `.hurl` file each)](#dependency-clusters-one-ordered-hurl-file-each)
  - [5. Safety model](#5-safety-model)
    - [Endpoint classification](#endpoint-classification)
  - [6. Final `SKILL.md`](#6-final-skillmd)
  - [How to invoke](#how-to-invoke)

---

## 1. Why a custom skill

In current Claude Code, custom slash commands have merged into **skills**. A file at
`.claude/commands/test-endpoints.md` and a skill at `.claude/skills/test-endpoints/SKILL.md`
both create `/test-endpoints`. The skill form is preferred because it supports supporting
files, frontmatter, and argument substitution.

Comparison with the bundled commands considered:

| Command | What it does | Verdict for this task |
| --- | --- | --- |
| `/loop [interval] [prompt]` | Re-runs a prompt repeatedly on a timer. | **No** — this is a one-shot sweep, not a scheduled poll. |
| `/batch <instruction>` | Decomposes work into 5–30 units, spawns one background subagent **per unit in an isolated git worktree**, each opens a **pull request**. Built for code *changes*. | **Mostly no** — read-only test generation; per-unit PRs + worktrees are heavy, and it can't hold reusable rules (auth flow, output contract). |
| `/goal <condition>` | Keeps Claude working across turns until a condition is met. | **Complementary** — layer on top of the skill for guaranteed completion, not a replacement. |

**Decision:** a project skill (`/test-endpoints`) carries the endpoint list, auth flow, and
output contract that none of the bundled commands can. Optionally pair with `/goal` for
unattended completion.

---

## 2. Parallelization strategy

Endpoint groups are independent units of work, so the skill **dispatches one subagent per
dependency cluster** using the Task tool (multiple Task calls in one turn run concurrently).

- **Authenticate ONCE in the main agent** before dispatching, into a shared cookie jar
  (`/tmp/st_test.cookies`). Subagents reuse that jar read-only (`hurl --cookie <jar>`) and
  **never log in themselves**. This is the critical fix: the login limiter consumes a point
  *before* checking credentials and only resets on success (see §3), so a concurrent burst of
  more than 5 logins from one IP trips a 429 mid-wave. Centralizing auth removes the collision
  entirely and makes concurrency bounded only by server load.
- **Parallelize across independent clusters**, in **waves of ~6–8** — a courtesy cap on the
  dev server, no longer an auth constraint.
- **Serialize within a cluster** by putting dependent endpoints in one `.hurl` file (Hurl runs
  entries top-to-bottom in order).
- Final concurrent execution pass:
  `hurl --test --jobs 8 --cookie /tmp/st_test.cookies --variable base=$base tests/hurl/*.hurl`
  where `$base` is resolved from `config.yaml` (see §3), not hardcoded.

This keeps the speedup for the ~30 independent groups while making the handful of dependency
chains safe by construction.

---

## 3. Server facts verified from source

| Fact | Value | Source |
| --- | --- | --- |
| Server port | read from `config.yaml` key `port:` at runtime (do NOT hardcode; was `9000`) | `config.yaml: port` |
| Auth model | session cookie (`cookie-session`) + CSRF (`csrf-sync`) | `src/server-main.js` |
| CSRF token route | `GET /csrf-token` → `{ "token": "..." }` | `src/server-main.js` (~L192) |
| CSRF header | `x-csrf-token` on every mutating request | `src/server-main.js` (~L177) |
| Login | `POST /api/users/login` with `{handle,password}` + CSRF header; sets `session.handle` | `src/endpoints/users-public.js` (L60) |
| Login does NOT regenerate the session | handler only sets `session.handle`/`session.version`; no `regenerate()` call | `src/endpoints/users-public.js` (L88–L92) |
| Login rate limit | `accountsLoginMaxAttempts` (default **5**) / 60s / IP; `consume(ip)` runs **before** credential check, `delete(ip)` resets only on **success** | `src/endpoints/users-public.js` (L18–L21, L67, L91) |
| Whitelist mode | `whitelistMode: true` — requests must come from a whitelisted IP (localhost normally OK) | `config.yaml` |
| CSRF escape hatch | start server with `--disableCsrf`; then `/csrf-token` returns `{"token":"disabled"}` and no CSRF middleware runs | `src/server-main.js` (L167, L203–L209) |

**Two consequences that shape the whole design:**

- Because login **does not regenerate the session**, a CSRF token captured *before* login
  stays valid afterward — a single handshake works for the entire run.
- Because the limiter **consumes before checking** and **only resets on success**, N>5
  concurrent logins from one IP self-collide into 429s. ⇒ **Authenticate exactly once in the
  main agent**, never per subagent.

**Handshake (run once, in the main agent, before dispatch). First resolve `$base` from
config, then pick one posture:**

```bash
# Resolve the port from config.yaml (top-level `port:` key, fallback 9000). Run from the repo root.
# NOTE: config.yaml also has an indented `port: -1` under another section -- anchor to ^port: to skip it.
port=$(grep -E '^port:' config.yaml | head -1 | awk '{print $2}' | tr -d '"'\''[:space:]')
base="http://localhost:${port:-9000}"
```

*Posture A — recommended: start the test server with `--disableCsrf`.* No token juggling; you
only need the session cookie for `session.handle`:

```bash
curl -sf -c /tmp/st_test.cookies -H 'Content-Type: application/json' \
  -d '{"handle":"<user>","password":"<pw>"}' \
  "$base/api/users/login"
```

*Posture B — CSRF left on:* capture the token and session cookie together, then reuse both:

```bash
csrf=$(curl -sf -c /tmp/st_test.cookies "$base/csrf-token" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -sf -b /tmp/st_test.cookies -c /tmp/st_test.cookies -H "x-csrf-token: $csrf" \
  -H 'Content-Type: application/json' \
  -d '{"handle":"<user>","password":"<pw>"}' \
  "$base/api/users/login"
```

Every subagent then runs Hurl with `--cookie /tmp/st_test.cookies` (read-only, safe to share
across parallel processes), `--variable base=$base`, and for Posture B `--variable csrf=$csrf`.
No subagent ever logs in, so the rate limiter is never a factor.

> The test user handle is usually `default-user` (check `data/` subfolders). Confirm
> credentials before running.

---

## 4. Dependency analysis

Several endpoint groups are **not** independent — one endpoint's resource is a prerequisite
for another, and a teardown in one test can corrupt another running in parallel. Verified
chains:

- **Chats depend on a character.** A chat is stored at
  `chats/<avatar_url without .png>/<file_name>.jsonl`
  (`src/endpoints/chats.js` ~L473–476). Every chat test needs a character to exist first.
- **Character delete cascades.** `POST /api/characters/delete` accepts `delete_chats` and
  removes the character's whole chat folder (`src/endpoints/characters.js` L1414). Deleting
  the character mid-run yanks the directory out from under any chat test.
- **Group chats depend on a group.** `/api/chats/group/*` need a group from `/api/groups`.
- **Token/secret chains.** `/api/data-maid/*` threads a `token` (report → view → delete →
  finalize); `/api/secrets/*` threads a key (write → read → find → rotate → rename → delete).
- **Character-keyed resources.** sprites, assets, stats are keyed by character `avatar_url`.

### Dependency clusters (one ordered `.hurl` file each)

| Cluster file | Contains | Why together |
| --- | --- | --- |
| `characters_and_chats.hurl` | characters + chats + sprites + stats for one fixture char | chat/sprite/stat paths keyed by the character's `avatar_url` |
| `groups_and_groupchats.hurl` | groups + chats/group/* | group chat needs the group to exist |
| `secrets.hurl` | write → read → find → rotate → rename → delete | each step consumes the prior |
| `data-maid.hurl` | report (capture token) → view → delete → finalize | token threads through all four |
| `vector.hurl` | insert → query → list → delete → purge (own collection only) | `purge-all` is BANNED |

Everything genuinely independent (worldinfo, presets, themes, backgrounds, avatars,
tokenizers, translate, search, provider groups, etc.) stays as its own parallel file.

---

## 5. Safety model

1. **Isolation by unique-name fixtures.** Every file creates its own throwaway resources named
   `zz_test_<group>_<run_id>` and deletes only those. No test mutates anything it didn't create.
2. **Create → use → delete, in order, within one file.** Hurl runs entries top-to-bottom, so
   ordering is guaranteed inside a file; parallelism is only *between* files.
3. **Hard destructive guardrails:**
   - **Never** call `purge-all`, `reset-settings`, `reset-step1/2`, `users/delete`,
     `users/disable`, `users/demote` against shared data. For purge/reset semantics, assert
     only that the route exists (e.g. expect a 4xx on a bogus arg) — do not actually wipe.
   - A test may delete a resource **only if the same file created it**.
   - Read the handler before writing a destructive case. If a delete cascades, keep it in the
     **same file** as the resources it affects and run it **last**.
   - Prefer a dedicated throwaway user: if credentials allow, `users/create` a `zz_test_user`,
     run the suite as that user, tear it down at the end. Otherwise fall back to `zz_test_*`
     fixtures.

### Endpoint classification

- **LOCAL** (filesystem/db): users, characters, chats, groups, worldinfo, presets, themes,
  settings, secrets, images, sprites, backgrounds, avatars, assets, files, tokenizers, stats,
  backups, data-maid, vector, image-metadata, extensions → expect real PASS/FAIL.
- **NEEDS-KEY** (external provider): openai, anthropic, google, novelai, openrouter, nanogpt,
  azure, volcengine, minimax, horde, sd, translate (deepl/yandex), search → mark `NEEDS-KEY`
  on auth/credit failures; still assert the route is not 404 and validates input (4xx on empty
  body).
- **DESTRUCTIVE** (delete, purge, reset, disable, demote) → only against self-created
  throwaway data.

---

## 6. Final `SKILL.md`

Save as `.claude/skills/test-endpoints/SKILL.md` in the repo root.

````markdown
---
name: test-endpoints
description: Generate and run Hurl tests for SillyTavern HTTP endpoints in parallel, verifying which are functional and validating request/response shapes. Use when asked to test, smoke-check, or validate the API endpoints.
disable-model-invocation: true
argument-hint: [mount-prefix | handler-file | all]
allowed-tools: Task Read Glob Grep Write Bash(hurl *) Bash(curl *) Bash(node *) Bash(cat *) Bash(ls *) Bash(mkdir *)
---

## Endpoint reference

@docs/endpoints.md

## Server facts (verified from source)

- Base URL: `http://localhost:<port>` where `<port>` is read from `config.yaml` (key `port:`), NOT hardcoded. Resolve it once in preflight (see below) into a `$base` shell variable and reuse it everywhere. Default to `9000` only if the key is missing.
- Auth is **session-cookie based** (`cookie-session`) plus **CSRF** (`csrf-sync`). Every mutating request needs BOTH the session cookie and an `x-csrf-token` header. Hurl carries cookies within a file, and reuses a shared jar across files via `--cookie <jar>`.
- **Login does NOT regenerate the session** (`src/endpoints/users-public.js` L88-L92), so a CSRF token captured before login stays valid after. One handshake covers the whole run.
- The login limiter `consume(ip)`s **before** checking credentials and only `delete(ip)`s on **success** (L67, L91). So >5 concurrent logins from one IP trip 429s. => Authenticate EXACTLY ONCE in this main agent; subagents must NEVER log in.
- `whitelistMode: true` -- requests must come from a whitelisted IP. Localhost (`127.0.0.1`) is normally whitelisted; if requests 403 before auth, tell the user to add their IP to `whitelist:` in `config.yaml`.
- The default handle is usually `default-user` (check `data/` subfolders). Ask the user for credentials if login fails.

## Authenticate once (main agent, serial) -- the shared cookie jar

Do this ONCE, before any dispatch. First resolve `$base` from config, then pick a posture and write the session into `/tmp/st_test.cookies`:

```bash
# Resolve the port from config.yaml (top-level `port:` key, fallback 9000). Run from the repo root.
# NOTE: config.yaml also has an indented `port: -1` under another section -- anchor to ^port: to skip it.
port=$(grep -E '^port:' config.yaml | head -1 | awk '{print $2}' | tr -d '"'\''[:space:]')
base="http://localhost:${port:-9000}"
echo "Using base: $base"
```

- **Posture A (recommended)** -- start the test server with `--disableCsrf`, then just log in:
  ```bash
  curl -sf -c /tmp/st_test.cookies -H 'Content-Type: application/json' \
    -d '{"handle":"<user>","password":"<pw>"}' "$base/api/users/login"
  ```
  Subagents run Hurl with `--cookie /tmp/st_test.cookies` and send no CSRF header.
- **Posture B (CSRF on)** -- capture token + cookie together:
  ```bash
  csrf=$(curl -sf -c /tmp/st_test.cookies "$base/csrf-token" \
    | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
  curl -sf -b /tmp/st_test.cookies -c /tmp/st_test.cookies -H "x-csrf-token: $csrf" \
    -H 'Content-Type: application/json' \
    -d '{"handle":"<user>","password":"<pw>"}' "$base/api/users/login"
  ```
  Subagents run Hurl with `--cookie /tmp/st_test.cookies --variable csrf=$csrf` and send `x-csrf-token: {{csrf}}` on every mutating request.

The jar is read-only-shared (`--cookie`), which is safe across parallel Hurl processes. Never have a subagent use `--cookie-jar` (that would race-write the shared file) and never have a subagent call `/api/users/login`.

## Preflight (main agent, serial -- do NOT parallelize this)

1. Verify the server is up: `curl -sf "$base/csrf-token"` (resolve `$base` from `config.yaml` first, as shown above -- the port is NOT hardcoded). If it fails, stop and tell the user to start the server (`node server.js` / `./start.sh`, ideally with `--disableCsrf` for Posture A) on the configured port.
2. Authenticate once into `/tmp/st_test.cookies` (see above). Abort if login fails -- do not dispatch.
3. Read `docs/endpoints.md` to enumerate the groups in scope for **$ARGUMENTS** (a mount prefix like `/api/characters`, a handler file like `characters.js`, or `all`).
4. Optionally create a dedicated throwaway user `zz_test_user` via `/api/users/create` and run the whole suite as that user (re-run the handshake as that user), tearing it down at the very end. This fully isolates the run from real `default-user` data.

## Dependency clustering (do this when enumerating scope)

Before dispatching, group endpoints into **dependency clusters**. Endpoints that share a fixture or thread a token/handle through each other go in ONE `.hurl` file (Hurl runs entries in order, so create->use->delete is safe). Only dispatch *independent* clusters in parallel.

Known clusters:
- `characters_and_chats.hurl` -- characters + chats + sprites + stats (chat/sprite/stat paths are keyed by the character `avatar_url`; `characters/delete` with `delete_chats:true` removes the chat folder).
- `groups_and_groupchats.hurl` -- groups + chats/group/* (group chat needs the group).
- `secrets.hurl` -- write -> read -> find -> rotate -> rename -> delete.
- `data-maid.hurl` -- report (capture token) -> view -> delete -> finalize.
- `vector.hurl` -- insert -> query -> list -> delete -> purge (own collection only; purge-all BANNED).

When unsure whether B depends on A, read both handlers in `src/endpoints/` and co-locate if B references a resource A creates. Everything genuinely independent (worldinfo, presets, themes, backgrounds, avatars, tokenizers, translate, search, provider groups, etc.) stays its own parallel file.

## Classify each group

- **LOCAL** (filesystem/db only): users, characters, chats, groups, worldinfo, presets, themes, settings, secrets, images, sprites, backgrounds, avatars, assets, files, tokenizers, stats, backups, data-maid, vector, image-metadata, extensions. -> Expect real PASS/FAIL.
- **NEEDS-KEY** (external provider, fails without a secret): openai, anthropic, google, novelai, openrouter, nanogpt, azure, volcengine, minimax, horde, sd, translate (deepl/yandex), search. -> Mark `NEEDS-KEY` on auth/credit failures instead of FAIL; still assert the route exists (not 404) and validates input (4xx on empty body).
- **DESTRUCTIVE** (delete, purge, purge-all, reset, disable, demote): only run against throwaway test data the file itself created. Never touch real user data.

## Dispatch (parallel via Task -- the core of this skill)

Launch **one subagent per cluster** with the Task tool, in **waves of ~6-8 concurrent tasks** (multiple Task calls in a single turn = concurrent). Wait for each wave to finish before starting the next. The wave cap is a courtesy to the dev server, NOT an auth limit (auth is already done).

Give every subagent this brief (substitute the cluster + values; pass the resolved `csrf` value for Posture B):

> Write `tests/hurl/<cluster>.hurl` covering every endpoint in the `<cluster>` per `docs/endpoints.md`.
> - First read the handler(s) in `src/endpoints/<file>.js` to learn the exact required body fields and the success response shape. Do not guess payloads.
> - Generate a unique suffix once per file and name every created resource `zz_test_<cluster>_<run_id>` so it can never collide with real data or another cluster's fixtures.
> - **Do NOT log in.** Authentication is already established in the shared cookie jar `/tmp/st_test.cookies`. Run every command as `hurl --test --cookie /tmp/st_test.cookies --variable base=$base --variable csrf=<csrf-or-disabled> tests/hurl/<cluster>.hurl`, where `$base` is the URL the main agent resolved from `config.yaml` (e.g. `http://localhost:9000`) and passed to you -- never hardcode the port. Do not call `/api/users/login` and do not use `--cookie-jar`.
> - Your file should NOT contain a `/csrf-token` or `/login` entry. Start directly with the first real endpoint. For Posture B, send `x-csrf-token: {{csrf}}` on every mutating request; for Posture A omit it.
> - Self-contained lifecycle IN ORDER within the file: create -> exercise (get/edit/rename/export) -> delete. Never call delete/rename/edit on a resource you did not create earlier in the same file.
> - For each endpoint add: correct method/path, the `x-csrf-token: {{csrf}}` header (Posture B), a minimal VALID JSON body, and an `[Asserts]` block checking `status`, `header "Content-Type"`, and 1-2 key response fields with type assertions (e.g. `jsonpath "$.handle" isString`).
> - Add one NEGATIVE case per endpoint where practical: empty/invalid body -> assert a 4xx.
> - For NEEDS-KEY clusters, accept 400/401/402/500-from-provider as `NEEDS-KEY`, but still assert the route is not 404.
> - For destructive/cascade endpoints, keep them in the SAME file as the resources they affect and run them LAST.
> - Do NOT edit anything under `src/`. Only create files under `tests/hurl/`.
> - Return a markdown table: `endpoint | method | http_status | result (PASS/FAIL/NEEDS-KEY/SKIPPED) | notes`.

## Collect & report (main agent)

1. After all waves finish, optionally run everything together for a final concurrent pass:
   `hurl --test --jobs 8 --cookie /tmp/st_test.cookies --variable base=$base --variable csrf=<csrf-or-disabled> tests/hurl/*.hurl`
2. Merge every subagent's rows into ONE summary table sorted by cluster:
   `Cluster | Endpoint | Method | Status | Result | Notes`
3. End with a tally: total endpoints, PASS, FAIL, NEEDS-KEY, SKIPPED -- and a short list of the genuinely broken (FAIL) routes worth investigating.
4. Clean up: `rm -f /tmp/st_test.cookies` and, if you created `zz_test_user`, remove it last.

## Guardrails (hard rules)

- **Authenticate once in the main agent only.** Subagents never call `/api/users/login` and never use `--cookie-jar` (would race-write the shared jar). Read-only `--cookie` is safe in parallel.
- **Never** call `purge-all`, `reset-settings`, `reset-step1/2`, `users/delete`, `users/disable`, `users/demote` against shared data. For purge/reset semantics, assert only that the route exists (e.g. 4xx on a bogus arg) -- do not actually wipe.
- A test may delete a resource **only if the same file created it** with the `zz_test_*` prefix.
- Read the handler before writing a destructive case; if a delete cascades, keep it in the same file as the resources it affects and run it last.
- If the server isn't running or the handshake fails, stop and report -- don't dispatch and don't fabricate PASS rows.
````

---

## How to invoke

```
/test-endpoints all
/test-endpoints /api/characters
/test-endpoints characters.js
```

Optionally pair with `/goal` for unattended completion:

```
/goal every cluster under tests/hurl/ has a .hurl file and a PASS/FAIL row
/test-endpoints all
```
