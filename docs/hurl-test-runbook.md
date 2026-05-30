# How to Run the Hurl Endpoint Tests

## Prerequisites

- SillyTavern server running on port 9779 (`node server.js --port 9779 --dataRoot data`)
- [Hurl](https://hurl.dev) installed (`brew install hurl` — tested with v7.1.0)
- A test user created (see §1 below)

---

## 1. One-time setup — create the test user

```bash
cd st

# Capture CSRF token and cookie
CSRF=$(curl -sf -c /tmp/st_test.cookies http://localhost:9779/csrf-token \
  | grep -o '"token":"[^"]*"' | cut -d'"' -f4)

# Create the admin test user
curl -s -b /tmp/st_test.cookies -c /tmp/st_test.cookies \
  -X POST -H "Content-Type: application/json" -H "x-csrf-token: $CSRF" \
  -d '{"handle":"zz-test-user","password":"Test1234!","name":"ZZ Test User","admin":true}' \
  "http://localhost:9779/api/users/create"

# Log in and persist session into the cookie jar
curl -s -b /tmp/st_test.cookies -c /tmp/st_test.cookies \
  -X POST -H "Content-Type: application/json" -H "x-csrf-token: $CSRF" \
  -d '{"handle":"zz-test-user","password":"Test1234!"}' \
  "http://localhost:9779/api/users/login"
```

Credentials are also recorded in `tests/hurl/.test-credentials`.

---

## 2. Running the tests

### Get a fresh CSRF token before each run

The CSRF token is tied to the session. Capture it once per run:

```bash
CSRF=$(curl -sf -b /tmp/st_test.cookies http://localhost:9779/csrf-token \
  | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
```

### Run all non-inference tests (wave 1 + wave 2)

```bash
cd st

hurl --test --jobs 1 \
  --cookie /tmp/st_test.cookies \
  --variable base=http://localhost:9779 \
  --variable csrf=$CSRF \
  tests/hurl/characters_and_chats.hurl \
  tests/hurl/groups_and_groupchats.hurl \
  tests/hurl/secrets.hurl \
  tests/hurl/data_maid.hurl \
  tests/hurl/vector.hurl \
  tests/hurl/tokenizers.hurl \
  tests/hurl/users.hurl \
  tests/hurl/worldinfo.hurl \
  tests/hurl/presets.hurl \
  tests/hurl/settings.hurl \
  tests/hurl/images_backgrounds_avatars.hurl \
  tests/hurl/files_assets_backups.hurl \
  tests/hurl/extensions.hurl \
  tests/hurl/image_metadata.hurl \
  tests/hurl/themes.hurl
```

> **Why `--jobs 1`?** Running jobs in parallel triggers a server crash: `kobold.js` has an
> uncaught exception that escapes its `try/catch` and kills the process when hit concurrently.
> Sequential execution is safe.

### Run the NEEDS-KEY external provider route checks

```bash
hurl --test --jobs 1 \
  --cookie /tmp/st_test.cookies \
  --variable base=http://localhost:9779 \
  --variable csrf=$CSRF \
  tests/hurl/needs_key.hurl
```

> This takes ~46 seconds — each of the 49 requests waits for a network timeout from external
> provider endpoints that are not configured. This is expected.

### Run the live OpenRouter inference test

Requires the OpenRouter API key from `.env`:

```bash
OR_KEY=$(grep OPENROUTER_API_KEY .env | cut -d= -f2 | tr -d '\r\n')

hurl --test --jobs 1 \
  --cookie /tmp/st_test.cookies \
  --variable base=http://localhost:9779 \
  --variable csrf=$CSRF \
  --variable or_key=$OR_KEY \
  tests/hurl/openrouter_generate.hurl
```

This test:
1. Writes the `api_key_openrouter` secret via the API
2. Calls `POST /api/backends/chat-completions/status` → fetches live `/models` from OpenRouter
3. Sends 5 real chat generation requests to `openai/gpt-4o-mini` via OpenRouter and asserts on the response shape (`choices`, `finish_reason`, `usage.*`)
4. Deletes the secret on exit

---

## 3. Test file index

| File | Type | Requests | What it covers |
|---|---|---|---|
| `characters_and_chats.hurl` | Wave 1 (dependent) | 30 | Character CRUD, chat save/get/rename/export, sprites, stats |
| `groups_and_groupchats.hurl` | Wave 1 (dependent) | 15 | Group CRUD, group chat lifecycle |
| `secrets.hurl` | Wave 1 (dependent) | 15 | Secret write/rotate/rename/delete |
| `data_maid.hurl` | Wave 1 (dependent) | 8 | Data-maid token chain + finalize |
| `vector.hurl` | Wave 1 (dependent) | 13 | Vector insert/query/delete/purge |
| `tokenizers.hurl` | Wave 2 (independent) | 30 | Encode/decode/count across all tokenizer types |
| `users.hurl` | Wave 2 (independent) | 9 | me, list, get, slugify, change-name |
| `worldinfo.hurl` | Wave 2 (independent) | 8 | Lorebook CRUD |
| `presets.hurl` | Wave 2 (independent) | 10 | Generation preset save/restore/delete |
| `settings.hurl` | Wave 2 (independent) | 11 | Settings, snapshots, quick-replies, moving-ui |
| `images_backgrounds_avatars.hurl` | Wave 2 (independent) | 11 | Image folders/list, backgrounds all, avatar list |
| `files_assets_backups.hurl` | Wave 2 (independent) | 14 | File upload/verify/delete, assets, chat backups |
| `extensions.hurl` | Wave 2 (independent) | 8 | Extension discover + negative cases |
| `image_metadata.hurl` | Wave 2 (independent) | 14 | Image metadata folder CRUD + assign/unassign |
| `themes.hurl` | Wave 2 (independent) | 6 | Theme save/delete, content import negatives |
| `needs_key.hurl` | NEEDS-KEY | 49 | Route-existence check for all external provider endpoints |
| `openrouter_generate.hurl` | Live inference | 10 | Real LLM calls via OpenRouter |
| **Total** | | **261** | |

---

## 4. Known bugs discovered during testing

| Severity | Endpoint | Issue |
|---|---|---|
| 🔴 Critical | `POST /api/backends/kobold/status` | Uncaught exception crashes the Node process — `kobold.js:146` calls `.indexOf` on `undefined` `request.body.main_api`, escapes `try/catch`, hits `process.on('uncaughtException')` → server exits |
| 🟡 Medium | `POST /api/characters/create` | Missing `ch_name` returns 500 instead of 400 (no input guard before `sanitize-filename`) |
| 🟡 Medium | `POST /api/presets/delete` | Missing `name` returns 500 instead of 400 (same cause) |

---

## 5. Cleanup

Delete the test user and cookie jar when done:

```bash
CSRF=$(curl -sf -b /tmp/st_test.cookies http://localhost:9779/csrf-token \
  | grep -o '"token":"[^"]*"' | cut -d'"' -f4)

curl -s -b /tmp/st_test.cookies \
  -X POST -H "Content-Type: application/json" -H "x-csrf-token: $CSRF" \
  -d '{"handle":"zz-test-user"}' \
  "http://localhost:9779/api/users/delete"

rm -f /tmp/st_test.cookies
```
