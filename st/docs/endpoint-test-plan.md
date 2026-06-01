# Endpoint Test Plan — Hurl coverage for all 267 routes (46 files)

> **Purpose:** orchestrator-facing plan. Drives generation + execution of `tests/hurl/*.hurl`.
> **Do not** write or run tests from this document — it is the map the orchestrator consumes.
> Source of truth for routes: [docs/endpoints.md](endpoints.md). Skill: [docs/test-endpoints-skill.md](test-endpoints-skill.md).

## 0. Resolved environment (verified from source, this checkout)

| Fact | Value | Source |
| --- | --- | --- |
| `$base` | `http://localhost:9779` | `config.yaml:40` → `port: 9779` |
| CSRF | **ON** → **Posture B** (`disableCsrfProtection: false`) | `config.yaml:180` |
| Whitelist | `whitelistMode: true` (localhost normally OK) | `config.yaml:60` |
| Key exposure | `allowKeysExposure: false` | `config.yaml:273` |
| Auth | session cookie + `x-csrf-token` on every mutating request | `src/server-main.js` |
| Login limiter | `consume(ip)` before credential check; reset on success only; 5/60s/IP | `src/endpoints/users-public.js` |

**Chosen CSRF posture: B (CSRF left on).** The orchestrator captures one token + session into the
shared jar before dispatch, passes `--variable csrf=<token>` to every subagent, and each mutating
request sends `x-csrf-token: {{csrf}}`. (Posture A — restart server with `--disableCsrf` — is the
faster alternative but requires a server restart; only switch to it if the operator agrees.)

**Test class legend**

- **LOCAL** — filesystem/db only. Real PASS/FAIL expected.
- **NEEDS-KEY** — external provider/network. Assert route exists (not 404) + input validation (4xx
  on empty body). Accept 400/401/402/5xx-from-provider as `NEEDS-KEY`, not FAIL.
- **DESTRUCTIVE** — delete/purge/reset/disable/demote. Only ever against self-created
  `zz_test_*` fixtures, run **last** in its own file. Banned ops asserted route-exists only.

---

## 1. Coverage map

Every group from `docs/endpoints.md`, tagged with test class. `S` = lives in a sequential cluster
(§3); `P` = independent parallel unit (§2).

### Auth & accounts

| File | Group / routes | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| users-public.js | `/api/users/me`, `/list` | LOCAL | S | Read-only; safe. |
| users-public.js | `/api/users/login` | — | — | **Done once by orchestrator.** Subagents never call it. |
| users-public.js | `/api/users/logout` | LOCAL | — | **Cannot test on the shared jar** — would destroy the session for all parallel subagents. Assert route-exists only (4xx on bogus/no-session) or skip. |
| users-public.js | `/recover-step1`, `/recover-step2` | DESTRUCTIVE | S | Password-recovery flow. Only against a self-created `zz_test_user`; assert route-exists / validation on bad code. Never against `default-user`. |
| users-private.js | `/get` | LOCAL | S | Read-only; safe. |
| users-private.js | `/change-name`, `/change-avatar` | LOCAL | S | Mutates the **session user**. Only run if the suite runs as a throwaway `zz_test_user`; otherwise route-exists/validation only. Restore original value in-file. |
| users-private.js | `/change-password` | DESTRUCTIVE | — | **Cannot test on the shared session** — changing the password invalidates the jar mid-run. Assert route-exists/validation only. |
| users-private.js | `/reset-settings`, `/reset-step1`, `/reset-step2` | DESTRUCTIVE | — | **BANNED against shared data.** Route-exists only (4xx on bogus arg). Never actually reset. |
| users-admin.js | `/create`, `/enable`, `/disable`, `/promote`, `/demote`, `/delete`, `/backup` | DESTRUCTIVE | S | Admin-only. Exercised **only** against a `zz_test_user_<run_id>` this file creates and deletes. `disable`/`demote`/`delete` allowed **only** on that fixture. Never on shared users. |
| users-admin.js | `/slugify` | LOCAL | S | Pure string op; safe. |

### Cards, chats, groups (filesystem, dependency-keyed)

| File | Group | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| characters.js | all/get/create/edit/edit-avatar/edit-attribute/merge-attributes/rename/duplicate/delete/import/export/chats | LOCAL + DESTRUCTIVE | **S** | Cluster root. `delete` cascades chat folder. Keyed by `avatar_url`. |
| chats.js | save/get/rename/delete/import/export/search/recent | LOCAL + DESTRUCTIVE | **S** | Path = `chats/<avatar_url − .png>/<file>.jsonl`; needs the character first. |
| chats.js | group/save/get/info/delete/import | LOCAL + DESTRUCTIVE | **S** | Needs a group first → groups cluster. |
| groups.js | all/create/edit/delete | LOCAL + DESTRUCTIVE | **S** | Cluster root for group chats. |
| stats.js | get/update/recreate | LOCAL | **S** | Stats object is per-user but `recreate` rescans chats → keep with characters cluster so fixtures exist. `update` overwrites shared stats — snapshot & restore in-file, or run as throwaway user. |
| sprites.js | get/upload/upload-zip/delete | LOCAL + DESTRUCTIVE | **S** | Keyed by character name → characters cluster. |

### Config & content (independent LOCAL)

| File | Group | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| worldinfo.js | list/get/edit/delete/import | LOCAL + DESTRUCTIVE | P | Self-created `zz_test_worldinfo_<run_id>`. |
| presets.js | save/delete/restore | LOCAL + DESTRUCTIVE | P | `restore` resets a *built-in* preset name → use a `zz_test_*` preset for save/delete; assert route-exists for restore with a bogus name. |
| themes.js | save/delete | LOCAL + DESTRUCTIVE | P | Self-created. |
| quick-replies.js | save/delete | LOCAL + DESTRUCTIVE | P | Self-created. |
| moving-ui.js | save | LOCAL | P | Single save; restore prior layout in-file if possible. |
| settings.js | get/save/get-snapshots/make-snapshot/load-snapshot/restore-snapshot | LOCAL + DESTRUCTIVE | P | `save`/`restore-snapshot` **overwrite shared `settings.json`** — must `get` first, `make-snapshot`, then only `restore-snapshot` back to that snapshot. Safer as throwaway user. `restore-snapshot` to a foreign snapshot is BANNED. |
| backgrounds.js | all/folders/upload/rename/delete | LOCAL + DESTRUCTIVE | P | Self-created upload then rename/delete it. |
| avatars.js | get/upload/delete | LOCAL + DESTRUCTIVE | P | Self-created persona avatar. |
| images.js | upload/delete/folders/list/:folder? | LOCAL + DESTRUCTIVE | P | Self-created. Test `/list/:folder?` both with and without folder. |
| image-metadata.js | (root)/all/cleanup/folders {get,create,update,delete,assign,unassign,set-thumbnails} | LOCAL + DESTRUCTIVE | P | Self-contained: create folder → assign → update → set-thumbnails → unassign → delete. `cleanup` only removes entries whose files are gone (safe). |
| files.js | upload/delete/verify/sanitize-filename | LOCAL + DESTRUCTIVE | P | Self-created; `sanitize-filename`/`verify` are pure/read. |
| assets.js | get/download/character/delete | LOCAL + NEEDS-KEY | P | `get` LOCAL. `download` fetches a remote URL → NEEDS-KEY/network (route-exists + validation). `character`/`delete` against self-downloaded only. |
| backups.js | chat/get, chat/download, chat/delete | LOCAL + DESTRUCTIVE | P | `delete` only a backup this file/user created; never touch pre-existing backups. Prefer route-exists for `delete` if no self-created backup. |
| extensions.js | discover/version/branches/install/update/switch/move/delete | LOCAL + NEEDS-KEY | P | `discover` GET LOCAL. `install`/`update`/`branches`/`switch`/`move`/`delete` are git/network ops → route-exists + validation only (don't clone real repos; `delete` only a self-installed one). |
| content-manager.js | importURL/importUUID | NEEDS-KEY | P | External fetch (Chub/Janitor). Route-exists + 4xx on empty/invalid. |

### Secrets / maid / vectors (sequential token/key chains)

| File | Group | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| secrets.js | write/read/find/rotate/rename/delete/view/settings | LOCAL + DESTRUCTIVE | **S** | Chain on a `zz_test_secret_<run_id>` key. `view`/`find` require `allowKeysExposure` (**false here**) → expect **403**, assert route-exists. `settings` read-only. |
| data-maid.js | report/view/delete/finalize | LOCAL + DESTRUCTIVE | **S** | Token threads report→view→delete→finalize. `delete` only items from this run's report. |
| vectors.js | insert/query/query-multi/list/delete/purge/purge-all | LOCAL + DESTRUCTIVE | **S** | Chain on a `zz_test_vec_<run_id>` collection. `purge` own collection only. **`purge-all` BANNED** → route-exists only (4xx on bogus arg). |

### Tokenizers (independent LOCAL)

| File | Group | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| tokenizers.js | 16 local tokenizer pairs `{encode,decode}` (claude, command-a, command-r, deepseek, gemma, gpt2, jamba, llama, llama3, mistral, nemo, nerdstash, nerdstash_v2, openai, qwen2, yi) + `openai/count` | LOCAL | P | Round-trip encode→decode per tokenizer; assert ids array + text. Some load model files lazily (first call slower). |
| tokenizers.js | `remote/kobold/count`, `remote/textgenerationwebui/encode` | NEEDS-KEY | P | Need a remote backend URL → route-exists + validation. Keep in a separate `tokenizers_remote.hurl` so they don't fail the local file. |

### Local ML pipelines (Transformers.js — LOCAL but heavy)

| File | Group | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| speech.js | recognize/synthesize | LOCAL | P | Local ASR/TTS; **first call downloads a model** → may be slow or 5xx if offline. Mark `NEEDS-KEY`(model-unavailable) if download fails; still assert not-404. |
| classify.js | classify, classify/labels | LOCAL | P | Local classifier; same model-download caveat. `labels` is cheap. |
| caption.js | caption | LOCAL | P | Local captioning pipeline; model-download caveat. |

### External providers (NEEDS-KEY)

| File | Group | Class | Mode | Notes |
| --- | --- | --- | --- | --- |
| backends/text-completions.js | status/generate/props | NEEDS-KEY | P | Need backend URL/key. Route-exists + 4xx on empty body. |
| backends/chat-completions.js | status/generate/bias/process | NEEDS-KEY | P | `bias`/`process` may be partly local (logit-bias build / prompt formatting) — try real assert, fall back to NEEDS-KEY. |
| backends/kobold.js | status/generate/embed/transcribe-audio | NEEDS-KEY | P | Need a Kobold endpoint. |
| openai.js | 22 routes (caption/generate-image/-video/-voice, transcribe variants, provider model lists) | NEEDS-KEY | P | All require an OpenAI-compatible key. Route-exists + validation per route. |
| anthropic.js | caption-image | NEEDS-KEY | P | |
| google.js | caption/generate-image/-video/-voice/native-tts/list-voices/list-native-voices | NEEDS-KEY | P | |
| novelai.js | status/generate/generate-image/generate-voice | NEEDS-KEY | P | |
| openrouter.js | credits/models{embedding,image,multimodal,providers}/image/generate | NEEDS-KEY | P | |
| nanogpt.js | credits/models/providers | NEEDS-KEY | P | |
| azure.js | list/generate | NEEDS-KEY | P | |
| volcengine.js | generate-voice | NEEDS-KEY | P | |
| minimax.js | generate-voice | NEEDS-KEY | P | |
| horde.js | status/user-info/text-workers/text-models/sd-models/sd-samplers/generate-text/generate-image/caption-image/task-status/cancel-task | NEEDS-KEY | P | Some Horde reads work anonymously (`status`, `*-models`) — try real assert; `generate-*`/`cancel-task` NEEDS-KEY. |
| stable-diffusion.js | ping/models/get-model/set-model/samplers/schedulers/upscalers/sd-next/upscalers/vaes/generate | NEEDS-KEY | P | Need an A1111/SD.Next URL. `set-model`/`generate` route-exists + validation only. |
| translate.js | google/bing/deepl/deeplx/libre/lingva/yandex/onering | NEEDS-KEY | P | google/bing/libre/lingva/onering may work keyless (network) — try real; deepl/yandex/deeplx NEEDS-KEY. |
| search.js | serpapi/serper/searxng/tavily/zai/koboldcpp/visit/transcript | NEEDS-KEY | P | All need a key or remote instance. `visit`/`transcript` are fetches → route-exists + validation. |

### Cannot be meaningfully tested (and why)

| Route(s) | Reason |
| --- | --- |
| `users/logout` | Destroys the shared session for every running subagent. Route-exists only. |
| `users/change-password` | Invalidates the shared jar mid-run. Route-exists only. |
| `users/reset-settings`, `reset-step1`, `reset-step2` | Wipe shared settings. BANNED → route-exists only. |
| `vector/purge-all` | Drops every collection across all sources. BANNED → route-exists only. |
| `extensions/install`/`update`/`switch`/`move` | Require real git repos + network mutation of the install tree. Route-exists + validation only. |
| `sd/set-model`, `*/generate-*`, `horde/generate-*` | Mutate or bill external services. NEEDS-KEY route-exists + validation. |
| `content/importURL`/`importUUID` | Pull from third-party sites; non-deterministic. Route-exists + validation. |
| `backups/chat/delete`, `secrets/view`/`find` | Delete pre-existing backups / blocked by `allowKeysExposure:false`. Self-created-only or expect 403. |

---

## 2. Parallelizable units (independent `.hurl` files)

Each is its own file, no cross-dependencies. Run concurrently within a wave. Waves sized ~6–8.

**Wave 1 — light LOCAL (fast, no model loads)**
`worldinfo.hurl` · `presets.hurl` · `themes.hurl` · `quick-replies.hurl` · `moving-ui.hurl` ·
`backgrounds.hurl` · `avatars.hurl` · `images.hurl`

**Wave 2 — LOCAL, self-contained**
`image-metadata.hurl` · `files.hurl` · `tokenizers.hurl` · `backups.hurl` · `assets.hurl` ·
`settings.hurl` · `classify.hurl` · `caption.hurl`

**Wave 3 — sequential clusters (each file internally ordered; files independent of each other)**
`characters_and_chats.hurl` · `groups_and_groupchats.hurl` · `secrets.hurl` · `data-maid.hurl` ·
`vector.hurl` · `users_lifecycle.hurl` · `speech.hurl` · `tokenizers_remote.hurl`

**Wave 4 — NEEDS-KEY providers (A)**
`backends_text-completions.hurl` · `backends_chat-completions.hurl` · `backends_kobold.hurl` ·
`openai.hurl` · `anthropic.hurl` · `google.hurl`

**Wave 5 — NEEDS-KEY providers (B)**
`novelai.hurl` · `openrouter.hurl` · `nanogpt.hurl` · `azure.hurl` · `volcengine.hurl` ·
`minimax.hurl`

**Wave 6 — NEEDS-KEY / network**
`horde.hurl` · `stable-diffusion.hurl` · `translate.hurl` · `search.hurl` · `content.hurl` ·
`extensions.hurl`

> The wave cap (~6–8) is a courtesy to the dev server, not an auth constraint — auth is already
> established. Final pass may run everything at once:
> `hurl --test --jobs 8 --cookie /tmp/st_test.cookies --variable base=$base --variable csrf=$csrf tests/hurl/*.hurl`.

---

## 3. Sequential / dependency clusters (one ordered file each)

Entries run top-to-bottom inside a single `.hurl`; this is the only safe way to share fixtures.

### 3.1 `characters_and_chats.hurl` — LOCAL + DESTRUCTIVE, sequential
**Required order:**
1. `characters/create` → fixture `zz_test_char_<run_id>` (capture returned `avatar_url`).
2. `characters/all`, `characters/get`, `characters/chats` (read).
3. `characters/edit`, `edit-attribute`, `merge-attributes`, `edit-avatar`, `duplicate`,
   `rename` (mutate the fixture; track the renamed avatar).
4. `chats/save` (key = fixture avatar) → `chats/get`, `chats/rename`, `chats/import`,
   `chats/export`, `chats/search`, `chats/recent`.
5. `sprites/upload`, `sprites/upload-zip`, `sprites/get`, `sprites/delete` (keyed by char name).
6. `stats/get`, `stats/update` (snapshot+restore), `stats/recreate`.
7. **Last:** `chats/delete` (the fixture chat) → `characters/delete` with `delete_chats:true`
   (cascades and removes the whole chat folder — must be the final entry).

**Fixtures created/torn down:** one character `zz_test_char_<run_id>` (+ its duplicate), its chats,
its sprites. All deleted in-file. **Deps:** chats/sprites/stats all depend on the character.

### 3.2 `groups_and_groupchats.hurl` — LOCAL + DESTRUCTIVE, sequential
**Required order:**
1. `groups/create` → `zz_test_group_<run_id>` (capture id).
2. `groups/all`, `groups/edit`.
3. `chats/group/save` → `chats/group/get`, `chats/group/info`, `chats/group/import`.
4. **Last:** `chats/group/delete` → `groups/delete`.

**Fixtures:** one group + its group chat, both deleted in-file. **Deps:** group chat needs the group.

### 3.3 `secrets.hurl` — LOCAL + DESTRUCTIVE, sequential
**Required order:** `secrets/settings` (read flag) → `secrets/write` (`zz_test_secret_<run_id>`) →
`secrets/read` (assert key present) → `secrets/find` & `secrets/view` (**expect 403**, `allowKeysExposure:false`; assert route-exists) →
`secrets/rotate` → `secrets/rename` (→ `zz_test_secret_<run_id>_r`) → **last** `secrets/delete`.
**Fixtures:** one secret key, deleted in-file. **Deps:** each step consumes the prior key state.

### 3.4 `data-maid.hurl` — LOCAL + DESTRUCTIVE, sequential
**Required order:** `data-maid/report` (POST, **capture `token`**) → `data-maid/view` (GET with
`token`+`hash` from the report) → `data-maid/delete` (only items from this report) →
**last** `data-maid/finalize` (invalidate `token`).
**Fixtures:** none created; operates on report token. Only delete items the report itself surfaced;
if the report is empty, assert route-exists/validation and skip delete. **Deps:** token threads all four.

### 3.5 `vector.hurl` — LOCAL + DESTRUCTIVE, sequential
**Required order:** `vector/insert` (collection `zz_test_vec_<run_id>`) → `vector/query` →
`vector/query-multi` → `vector/list` → `vector/delete` (by hash) → **last** `vector/purge`
(own collection only). **`vector/purge-all`** asserted **route-exists only** (4xx on bogus arg) —
never actually invoked. **Fixtures:** one collection, purged in-file. **Deps:** query/list/delete/purge
all need the inserted collection.

### 3.6 `users_lifecycle.hurl` — DESTRUCTIVE, sequential (admin)
**Required order:** `users/me`, `users/list`, `users/get`, `users/slugify` (reads/pure) →
`users/create` (`zz_test_user_<run_id>`) → `users/enable` → `users/disable` → `users/promote` →
`users/demote` → `users/backup` (that user) → **last** `users/delete` (that user).
`recover-step1`/`recover-step2` exercised against the created user (or route-exists on bad code).
**Never** call disable/demote/delete on any non-fixture user. **Logout / change-password /
reset-* are excluded** (see §1 "cannot be meaningfully tested"). **Fixtures:** one throwaway user,
deleted in-file. **Deps:** all admin ops target the created user id.

---

## 4. Safety constraints (hard guardrails)

1. **Never** invoke against shared data: `vector/purge-all`, `users/reset-settings`,
   `users/reset-step1`, `users/reset-step2`, `users/delete`, `users/disable`, `users/demote`,
   `users/logout`, `users/change-password`. For purge/reset semantics, assert **route-exists only**
   (e.g. 4xx on a bogus arg). Do **not** wipe.
2. **A file may delete only what it created** in the same file, named with the `zz_test_<group>_<run_id>`
   prefix. No file mutates a resource it didn't create.
3. **Create → use → delete in order, inside one file.** Parallelism is only *between* files; ordering
   guarantees come only from in-file top-to-bottom execution.
4. **Destructive/cascade endpoints run last** in the file that owns the affected resources
   (`characters/delete` with `delete_chats:true`, `groups/delete`, `vector/purge`, `users/delete`).
5. **Read the handler before any destructive case.** If a delete cascades, co-locate it with the
   resources it touches and run it last.
6. **Unique fixtures only:** generate one `<run_id>` per file; every created resource is
   `zz_test_<group>_<run_id>`. This prevents collision with real data and across parallel files.
7. **Subagents never edit `src/`** — only create files under `tests/hurl/`.

---

## 5. Execution preconditions

1. **Resolve `$base`** from `config.yaml` (already done): `http://localhost:9779`. Never hardcode in
   subagent files — pass `--variable base=$base`.
2. **Server up check:** `curl -sf "$base/csrf-token"`. If it fails, stop and tell the operator to
   start the server (`./start.sh` / `node server.js`) on port 9779. Do not dispatch.
3. **Authenticate exactly once** (main agent, serial) into the shared jar `/tmp/st_test.cookies`,
   **Posture B** (CSRF on):
   ```bash
   port=$(grep -E '^port:' config.yaml | head -1 | awk '{print $2}' | tr -d '"'\''[:space:]')
   base="http://localhost:${port:-9000}"
   csrf=$(curl -sf -c /tmp/st_test.cookies "$base/csrf-token" \
     | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
   curl -sf -b /tmp/st_test.cookies -c /tmp/st_test.cookies -H "x-csrf-token: $csrf" \
     -H 'Content-Type: application/json' \
     -d '{"handle":"default-user","password":"<pw>"}' "$base/api/users/login"
   ```
   Confirm the handle (`data/` subfolders suggest `default-user`) and password with the operator
   before running. Abort if login fails — do not dispatch.
4. **Subagents reuse the jar read-only:** every Hurl run uses
   `hurl --test --cookie /tmp/st_test.cookies --variable base=$base --variable csrf=$csrf …`.
   - No subagent calls `/api/users/login`.
   - No subagent uses `--cookie-jar` (would race-write the shared jar).
   - No subagent file contains a `/csrf-token` or `/login` entry — start at the first real endpoint.
   - The login rate limiter trips on concurrent logins, so centralizing auth is mandatory, not
     optional.
5. **CSRF posture:** **B (on)** — send `x-csrf-token: {{csrf}}` on every mutating request; omit it on
   pure GETs. (Switch to Posture A only if the operator restarts the server with `--disableCsrf`;
   then drop the header and the `csrf` variable.)
6. **Optional isolation upgrade:** create a throwaway `zz_test_user` via `users/create`, re-run the
   handshake as that user, run the whole suite as them, and delete them last. This makes the
   shared-data caveats on `settings/*`, `stats/update`, and `users/change-name` moot.

### Per-unit summary (target | class | parallel/seq | deps | fixtures)

| Unit / cluster | Class | Mode | Depends on | Creates → tears down |
| --- | --- | --- | --- | --- |
| worldinfo, presets, themes, quick-replies, moving-ui, backgrounds, avatars, images | LOCAL | parallel | — | own `zz_test_*`, deleted in-file |
| image-metadata, files, tokenizers, backups, assets, settings, classify, caption | LOCAL (assets partly NEEDS-KEY) | parallel | — | own `zz_test_*`; settings via snapshot restore |
| characters_and_chats | LOCAL+DESTRUCTIVE | sequential | — | char+chats+sprites, cascade-delete last |
| groups_and_groupchats | LOCAL+DESTRUCTIVE | sequential | — | group+group chat, deleted last |
| secrets | LOCAL+DESTRUCTIVE | sequential | — | one secret key, deleted last |
| data-maid | LOCAL+DESTRUCTIVE | sequential | report token | none; deletes only reported items |
| vector | LOCAL+DESTRUCTIVE | sequential | inserted collection | one collection, purged last |
| users_lifecycle | DESTRUCTIVE | sequential | admin rights | one throwaway user, deleted last |
| speech, tokenizers_remote | LOCAL / NEEDS-KEY | parallel | local model / remote backend | none |
| backends_*, openai, anthropic, google, novelai, openrouter, nanogpt, azure, volcengine, minimax, horde, stable-diffusion, translate, search, content, extensions | NEEDS-KEY | parallel | provider keys / network | none (route-exists + validation) |

### Tally

- **267 routes / 46 files** mapped.
- **LOCAL (real PASS/FAIL):** users (read/admin-lifecycle), characters, chats, groups, worldinfo,
  presets, themes, quick-replies, moving-ui, settings, secrets, images, sprites, backgrounds,
  avatars, assets(get), files, tokenizers(local), stats, backups, data-maid, vector, image-metadata,
  speech/classify/caption (local ML), extensions(discover/version) — **~24 groups**.
- **NEEDS-KEY:** backends/*, openai, anthropic, google, novelai, openrouter, nanogpt, azure,
  volcengine, minimax, horde, sd, translate(deepl/yandex/…), search, content, assets(download),
  tokenizers(remote), extensions(install/update/…) — **~20 groups**.
- **DESTRUCTIVE (self-created only / route-exists for banned):** characters/delete (cascade),
  groups/delete, chats/*delete, sprites/delete, secrets/delete, vector/purge, users admin lifecycle,
  data-maid/delete — banned: purge-all, reset-*, users/delete|disable|demote on shared data,
  logout, change-password.

### Clean-up (main agent, after final pass)

`rm -f /tmp/st_test.cookies`; if a `zz_test_user` was created, delete it **last**. Confirm no
`zz_test_*` fixtures remain in `data/`.
