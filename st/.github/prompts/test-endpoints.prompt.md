---
description: "Generate and run Hurl tests for SillyTavern HTTP endpoints, verifying which are functional and validating request/response shapes. Use to test, smoke-check, or validate the API."
name: "Test Endpoints"
argument-hint: "mount-prefix | handler-file | all (e.g. tokenizers.js, /api/characters, all)"
agent: "agent"
tools: [codebase, search, editFiles, runCommands]
---

# Test SillyTavern endpoints with Hurl

Generate and **run** [Hurl](https://hurl.dev) tests for the endpoints in scope, report which
are functional (PASS / FAIL / NEEDS-KEY), and validate request/response shapes.

**Scope to test:** `${input:scope:Which endpoints? A handler file (tokenizers.js), a mount prefix (/api/characters), or "all"}`

**The authoritative execution plan is [docs/endpoint-test-plan.md](../../docs/endpoint-test-plan.md)** —
read it first and follow it verbatim: its coverage map (LOCAL / NEEDS-KEY / DESTRUCTIVE tags),
parallel waves, and sequential clusters are the source of truth. Do NOT re-cluster or re-classify.
Its resolved facts win where they differ from the notes below: `$base` is `http://localhost:9779`,
**CSRF is ON (Posture B)**, and `allowKeysExposure:false` (so `secrets/view` / `secrets/find` are
expected to 403). Full design rationale and safety model live in
[docs/test-endpoints-skill.md](../../docs/test-endpoints-skill.md); the endpoint catalogue is
[docs/endpoints.md](../../docs/endpoints.md).

## Server facts (verified from source)

- Port is read from `config.yaml` (top-level `port:` key) — never hardcode it. Resolve once:
  ```bash
  port=$(grep -E '^port:' config.yaml | head -1 | awk '{print $2}' | tr -d '"'\''[:space:]')
  base="http://localhost:${port:-9000}"
  ```
  (config.yaml also has an indented `port: -1` under another section — anchoring to `^port:` skips it.)
- Auth is session-cookie (`cookie-session`) + CSRF (`csrf-sync`). Every mutating request needs
  the session cookie **and** an `x-csrf-token` header.
- Login does NOT regenerate the session, so a CSRF token captured before login stays valid.
- The login limiter consumes a point **before** checking credentials and only resets on
  success — so >5 logins from one IP trip 429s. **Authenticate exactly once**, never per file.
- `whitelistMode: true` — localhost is normally whitelisted.
- Default handle is usually `default-user` (check `data/`); first run often has no password.

## Steps

### 1. Preflight (serial)

1. Resolve `$base` from `config.yaml` (above). Verify the server is up:
   `curl -sf "$base/csrf-token"`. If it fails, stop and tell the user to start it
   (`node server.js`, ideally with `--disableCsrf` for the simplest auth).
2. Authenticate **once** into a shared cookie jar `/tmp/st_test.cookies`. Pick a posture:
   - **Posture A (recommended)** — server started with `--disableCsrf`:
     ```bash
     curl -sf -c /tmp/st_test.cookies -H 'Content-Type: application/json' \
       -d '{"handle":"<user>","password":"<pw>"}' "$base/api/users/login"
     ```
     Later Hurl runs send no CSRF header.
   - **Posture B (CSRF on)** — capture token + cookie together:
     ```bash
     csrf=$(curl -sf -c /tmp/st_test.cookies "$base/csrf-token" \
       | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
     curl -sf -b /tmp/st_test.cookies -c /tmp/st_test.cookies -H "x-csrf-token: $csrf" \
       -H 'Content-Type: application/json' \
       -d '{"handle":"<user>","password":"<pw>"}' "$base/api/users/login"
     ```
     Later Hurl runs add `--variable csrf=$csrf` and send `x-csrf-token: {{csrf}}` on mutations.
   Abort if login fails — do not fabricate results.
3. Enumerate the endpoints in scope from [docs/endpoints.md](../../docs/endpoints.md).

### 2. Cluster by dependency

Use the clusters and waves defined in [docs/endpoint-test-plan.md](../../docs/endpoint-test-plan.md)
§2 (parallel units) and §3 (sequential clusters) exactly. Endpoints that share a fixture or thread
a token/handle through each other go in **one** ordered `.hurl` file (Hurl runs entries
top-to-bottom, so create→use→delete is safe). Only independent clusters may run in parallel. The
plan's sequential clusters are `characters_and_chats`, `groups_and_groupchats`, `secrets`,
`data-maid`, `vector`, and `users_lifecycle`. When unsure whether B depends on A, read both
handlers in `src/endpoints/` and co-locate if B uses a resource A creates.

### 3. Classify each group

- **LOCAL** (filesystem/db): expect real PASS/FAIL.
- **NEEDS-KEY** (external provider — openai, anthropic, horde, sd, translate, search, …): mark
  `NEEDS-KEY` on auth/credit failures, but still assert the route is not 404 and validates input.
- **DESTRUCTIVE** (delete/purge/reset/disable/demote): only against self-created throwaway data.

### 4. Write + run each cluster

For independent clusters you may dispatch parallel subagents (one per cluster); otherwise do
them sequentially. For each cluster:

- Read the handler(s) in `src/endpoints/<file>.js` for exact required body fields and the
  success response shape. **Do not guess payloads.**
- Generate a unique suffix once per file; name every created resource
  `zz_test_<cluster>_<run_id>` so it can never collide with real data.
- Write `tests/hurl/<cluster>.hurl`. Do NOT include `/csrf-token` or `/login` entries — auth is
  already in the shared jar. Lifecycle in order: create → exercise → delete (delete only what
  this file created).
- For each endpoint: correct method/path, `x-csrf-token: {{csrf}}` (Posture B), a minimal VALID
  JSON body, and `[Asserts]` checking `status`, `Content-Type`, and 1–2 response fields with
  type assertions. Add one NEGATIVE case (empty/invalid body → 4xx) where practical.
- Run it:
  ```bash
  hurl --test --cookie /tmp/st_test.cookies --variable base=$base \
    --variable csrf=<csrf-or-disabled> tests/hurl/<cluster>.hurl
  ```
- Only create files under `tests/hurl/`. Never edit anything under `src/`.

### 5. Report

1. Optional final concurrent pass:
   `hurl --test --jobs 8 --cookie /tmp/st_test.cookies --variable base=$base --variable csrf=<csrf-or-disabled> tests/hurl/*.hurl`
2. Merge results into one table: `Cluster | Endpoint | Method | Status | Result | Notes`.
3. Tally: total, PASS, FAIL, NEEDS-KEY, SKIPPED — plus a short list of genuinely broken routes.
4. Clean up: `rm -f /tmp/st_test.cookies` (and remove `zz_test_*` data / users last).

## Guardrails (hard rules)

- Authenticate **once**; never log in per file; never use `--cookie-jar` (race-writes the shared jar).
- **Never** call `purge-all`, `reset-settings`, `reset-step1/2`, `users/delete`, `users/disable`,
  `users/demote` against shared data. For those, assert only that the route exists (4xx on a
  bogus arg) — do not actually wipe.
- A test may delete a resource only if the same file created it with the `zz_test_*` prefix.
- If a delete cascades, keep it in the same file as the resources it affects and run it last.
- If the server isn't running or the handshake fails, stop and report — don't fabricate PASS rows.
