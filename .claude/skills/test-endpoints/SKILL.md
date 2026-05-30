---
name: test-endpoints
description: Generate and run Hurl tests for SillyTavern HTTP endpoints in parallel, verifying which are functional and validating request/response shapes. Use when asked to test, smoke-check, or validate the API endpoints.
disable-model-invocation: true
argument-hint: [mount-prefix | handler-file | all]
allowed-tools: Task Read Glob Grep Write Bash(hurl *) Bash(curl *) Bash(node *) Bash(cat *) Bash(ls *) Bash(mkdir *)
---

## Endpoint reference

@docs/endpoints.md

## Execution plan (AUTHORITATIVE — follow this, do not re-derive)

@docs/endpoint-test-plan.md

The plan above is the source of truth for this repo. Use its coverage map (LOCAL / NEEDS-KEY /
DESTRUCTIVE tags), its parallel waves, and its sequential clusters verbatim — do NOT re-cluster or
re-classify. Its resolved facts override the generic notes below where they differ: `$base` is
`http://localhost:9779`, **CSRF is ON (Posture B)**, and `allowKeysExposure:false` (so `secrets/view`
and `secrets/find` are expected to 403). Honor every guardrail in the plan's safety section.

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

1. Resolve `$base` from `config.yaml` as shown above (port is NOT hardcoded). Verify the server is up: `curl -sf "$base/csrf-token"`. If it fails, stop and tell the user to start the server (`node server.js` / `./start.sh`, ideally with `--disableCsrf` for Posture A) on the configured port.
2. Authenticate once into `/tmp/st_test.cookies` (see above). Abort if login fails -- do not dispatch.
3. **Auto-write API keys** — run this block immediately after authenticating. It loads `.env` from the repo root (if present) before reading any variable, so no shell export is ever needed. It silently skips any key that isn't set:
   ```bash
   # Load .env from repo root (values already exported vars take precedence)
   if [[ -f .env ]]; then
     while IFS='=' read -r k v; do
       [[ "$k" =~ ^#|^[[:space:]]*$ ]] && continue
       k="${k%%[[:space:]]*}"; v="${v%%[[:space:]]*}"
       [[ -z "${(P)k}" ]] && export "$k=$v"
     done < .env
   fi

   # Helper: write a secret only if the env var is non-empty
   _write_secret() {
     local key="$1" val="$2"
     [[ -z "$val" ]] && return
     curl -sf -b /tmp/st_test.cookies -c /tmp/st_test.cookies \
       -H "x-csrf-token: $csrf" -H 'Content-Type: application/json' \
       -d "{\"key\":\"$key\",\"value\":\"$val\"}" \
       "$base/api/secrets/write" > /dev/null \
       && echo "  wrote secret: $key" || echo "  WARN: failed to write secret: $key"
   }

   _write_secret api_key_openrouter   "$OPENROUTER_API_KEY"
   _write_secret api_key_openai       "$OPENAI_API_KEY"
   _write_secret api_key_claude       "$ANTHROPIC_API_KEY"
   _write_secret api_key_makersuite   "$GOOGLE_API_KEY"
   _write_secret api_key_mistralai    "$MISTRAL_API_KEY"
   _write_secret api_key_cohere       "$COHERE_API_KEY"
   _write_secret api_key_groq         "$GROQ_API_KEY"
   _write_secret api_key_novel        "$NOVELAI_API_KEY"
   _write_secret deepl                "$DEEPL_API_KEY"

   # Resolve model variables (used as Hurl --variable flags for NEEDS-KEY clusters)
   openrouter_model="${OPENROUTER_MODEL:-openai/gpt-4o-mini}"
   echo "OpenRouter model: $openrouter_model"
   ```
   After this block, any NEEDS-KEY cluster whose env var was set will get real PASS/FAIL results instead of soft-skipped NEEDS-KEY rows.
4. Read `docs/endpoints.md` to enumerate the groups in scope for **$ARGUMENTS** (a mount prefix like `/api/characters`, a handler file like `characters.js`, or `all`).
5. Optionally create a dedicated throwaway user `zz_test_user` via `/api/users/create` and run the whole suite as that user (re-run the handshake as that user), tearing it down at the very end. This fully isolates the run from real `default-user` data.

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

Give every subagent this brief (substitute the cluster + values; pass the resolved `csrf` and model values):

> Write `tests/hurl/<cluster>.hurl` covering every endpoint in the `<cluster>` per `docs/endpoints.md`.
> - First read the handler(s) in `src/endpoints/<file>.js` to learn the exact required body fields and the success response shape. Do not guess payloads.
> - Generate a unique suffix once per file and name every created resource `zz_test_<cluster>_<run_id>` so it can never collide with real data or another cluster's fixtures.
> - **Do NOT log in.** Authentication is already established in the shared cookie jar `/tmp/st_test.cookies`. Run every command as `hurl --test --cookie /tmp/st_test.cookies --variable base=<base> --variable csrf=<csrf-or-disabled> --variable openrouter_model=<openrouter_model> tests/hurl/<cluster>.hurl`, where `<base>` and `<openrouter_model>` are the values the main agent resolved in preflight and passed to you -- never hardcode them. Do not call `/api/users/login` and do not use `--cookie-jar`.
> - For NEEDS-KEY clusters that call OpenRouter, use `{{openrouter_model}}` as the model field in request bodies.
> - Your file should NOT contain a `/csrf-token` or `/login` entry. Start directly with the first real endpoint. For Posture B, send `x-csrf-token: {{csrf}}` on every mutating request; for Posture A omit it.
> - Self-contained lifecycle IN ORDER within the file: create -> exercise (get/edit/rename/export) -> delete. Never call delete/rename/edit on a resource you did not create earlier in the same file.
> - For each endpoint add: correct method/path, the `x-csrf-token: {{csrf}}` header (Posture B), a minimal VALID JSON body, and an `[Asserts]` block checking `status`, `header "Content-Type"`, and 1-2 key response fields with type assertions (e.g. `jsonpath "$.handle" isString`).
> - Add one NEGATIVE case per endpoint where practical: empty/invalid body -> assert a 4xx.
> - For NEEDS-KEY clusters, accept 400/401/402/500-from-provider as `NEEDS-KEY`, but still assert the route is not 404.
> - For destructive/cascade endpoints, keep them in the SAME file as the resources they affect and run them LAST.
> - Do NOT edit anything under `src/`. Only create files under `tests/hurl/`.
> - Return TWO sections:
>   1. **Results table**: `| endpoint | method | http_status | result (PASS/FAIL/NEEDS-KEY/SKIPPED) | notes |`
>   2. **Learnings** (omit the section entirely if there is nothing to say): a bullet list of anything non-obvious discovered while reading handlers or running tests — unexpected required fields, undocumented response fields, quirky validation rules, surprising status codes, edge cases, wrong assumptions corrected. Be specific: include the endpoint path and what was learned. Do NOT restate things already documented in `docs/endpoints.md` or in the skill itself.

## Collect & report (main agent)

1. After all waves finish, optionally run everything together for a final concurrent pass:
   `hurl --test --jobs 8 --cookie /tmp/st_test.cookies --variable base=$base --variable csrf=<csrf-or-disabled> --variable openrouter_model=$openrouter_model tests/hurl/*.hurl`
2. Merge every subagent's rows into ONE summary table sorted by cluster:
   `Cluster | Endpoint | Method | Status | Result | Notes`
3. End with a tally: total endpoints, PASS, FAIL, NEEDS-KEY, SKIPPED -- and a short list of the genuinely broken (FAIL) routes worth investigating.
4. **Update `docs/endpoints.md`** — mark every tested endpoint in place:
   - Read the current `docs/endpoints.md`.
   - For each markdown table that does NOT already have a `| Result |` column, add it as the last column (append `| Result |` to the header row and `| --- |` to the separator row, and ` |` to every data row).
   - For each endpoint that appeared in the results, find its row by matching the HTTP method and path, then set its Result cell to the appropriate badge:
     - ✅ for PASS
     - ❌ for FAIL
     - 🔑 for NEEDS-KEY
     - ⏭ for SKIPPED
   - Write the updated file back. Do not touch anything other than the Result column cells and the column header/separator.
5. **Append learnings to `docs/test-learnings.md`** — collect every bullet from every subagent's Learnings section (skip subagents that returned none). Append a new dated block to `docs/test-learnings.md` (create the file if it doesn't exist):
   ```markdown
   ## <ISO date> — <scope from $ARGUMENTS>

   - <cluster>: <learning bullet>
   - ...
   ```
   Do not duplicate a learning that is already present verbatim in the file.
6. Clean up: `rm -f /tmp/st_test.cookies` and, if you created `zz_test_user`, remove it last.

## Guardrails (hard rules)

- **Authenticate once in the main agent only.** Subagents never call `/api/users/login` and never use `--cookie-jar` (would race-write the shared jar). Read-only `--cookie` is safe in parallel.
- **Never** call `purge-all`, `reset-settings`, `reset-step1/2`, `users/delete`, `users/disable`, `users/demote` against shared data. For purge/reset semantics, assert only that the route exists (e.g. 4xx on a bogus arg) -- do not actually wipe.
- A test may delete a resource **only if the same file created it** with the `zz_test_*` prefix.
- Read the handler before writing a destructive case; if a delete cascades, keep it in the same file as the resources it affects and run it last.
- If the server isn't running or the handshake fails, stop and report -- don't dispatch and don't fabricate PASS rows.
