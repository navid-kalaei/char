# Chat import & export (SillyTavern)

How a user brings their SillyTavern chat history into Char, and takes it back out
again in a form real SillyTavern re-imports. The point is **no lock-in**: the door
swings both ways, and neither direction mangles the data.

- **Import**: drop loose `.jsonl` ST chat exports on `/import` → "Chats" tab. A
  review screen shows exactly what would be imported and against which character.
  **Nothing is written until the user confirms.**
- **Export**: "Download chat" in the chat ⋯ menu emits SillyTavern-compatible JSONL.
- **Build memory from this history**: an opt-in, *queued* backfill for an imported
  chat (Memory drawer).

Out of scope (deliberately): folder/zip upload, `.png` cards in this flow (that's
`/import` → "Character"), group chats, plain-text ST exports, and ST `extra.*`
payloads (images, reasoning traces, model metadata).

---

## 1. The ST wire format — as it actually is

Verified against a real SillyTavern container, not the docs. `src/lib/chat-import/st-jsonl.ts`.

Line 1 is a metadata header, identified by the presence of `chat_metadata`. **Some
exports omit it entirely**, so line 1 may equally be a message — both are handled.
Every later non-blank line is one message.

```jsonc
{"chat_metadata":{"integrity":"…","note_prompt":"…"},"user_name":"unused","character_name":"unused"}
{"name":"Akiko","is_user":false,"is_system":false,"send_date":"2026-05-29T11:37:59.288Z","mes":"…","extra":{},"swipes":["…"],"swipe_id":0}
```

Three things the format's reputation gets wrong, all confirmed on real files:

1. **`send_date` is an ISO-8601 string** in current ST. Older exports wrote epoch ms;
   others wrote `"May 5, 2024 1:23pm"` — and **`Date.parse` returns `NaN` for that
   one** (the meridiem is glued to the minutes). All three shapes are parsed and
   nothing is ever allowed to become `NaN`.
2. **`user_name` / `character_name` in the header are usually the literal string
   `"unused"`.** ST does not reliably populate them. So the header is a *weak* source
   for the character name; the first non-user speaker's `name` is the real one.
3. **A group-chat export carries no `is_group` flag and no group id.** Its header is
   indistinguishable from a solo chat's. The only signal in the file is who speaks.

### Mapping contract

| SillyTavern | Char | Notes |
|---|---|---|
| `is_user` | `role: "user" \| "character"` | |
| `is_system` | `hidden` | ST's "excluded from the prompt" is exactly Char's `hidden` |
| `mes` | `content` | already holds the active swipe |
| `swipes[]` + `swipe_id` | `swipes` + `swipe_id` | invariant **repaired** — see below |
| `send_date` | `at` | tolerant (3 shapes); never `NaN` |
| `chat_metadata.note_prompt` | `authorsNote` | |
| source filename | `title` | hard-sanitized (path separators, control chars, bidi overrides) |
| `extra.*` | **dropped** | images/reasoning/model info — the review screen *says so* |

**The swipe invariant.** Char requires `content === swipes[swipe_id]`
(`src/lib/chat/chats.ts`). Real ST files honour it (verified: 617/617 swiped messages in
the sample), but a hand-edited or truncated file need not — and a broken invariant
corrupts every downstream reader silently. So **`mes` is truth**: an out-of-range
`swipe_id` is clamped, and `swipes[swipe_id]` is rewritten to `mes`.

ST writes a 1-length `swipes` array for every ordinary reply. That carries no
alternates, so it is dropped rather than stored as a `message_swipe` row per message.
Only a genuine alternate set (≥2) is kept.

### Group-chat detection

Char has no group-chat model, so these are **skipped with a stated reason**, never
flattened into a lie. But "≥2 distinct non-user speakers" alone would *also* fire on a
solo chat whose character was **renamed** mid-conversation — a normal thing to do —
and wrongly refuse to import it. So:

- **3+ distinct speakers** → group, full stop.
- **Exactly 2** → group only if they **interleave**. A rename produces contiguous
  blocks (`A A A B B`); a two-character room hands the mic back and forth (`A B A`).

---

## 2. Import flow — the server is the only source of truth

Two steps, `POST /api/chats/import/analyze` then `POST /api/chats/import/commit`
(both `withUser`).

**Analyze** parses the files and returns the review model. It **writes nothing**.

**Commit** re-sends the same bytes plus, per file, the chosen character. It
**re-parses and re-validates from scratch** and trusts nothing from the analysis. The
client contributes exactly two things:

1. **the bytes** — re-hashed and matched against the reviewed digest, so the file that
   lands is the file that was reviewed (a swap is rejected, not imported);
2. **a `characterRef` per file** — the character's humane short id (§10 A2 —
   the one id currency that reaches a client), re-resolved against the *session
   user* via `resolveLineageRef`, which matches `short_id` AND `user_id` and so
   finds nothing for a character they don't own. A forged ref is a "character
   not found", byte-identical to a ref that never existed, never a write into
   someone else's account. The resolver is the ownership gate, not a lookup
   that a separate check then guards.

The pinned `cardId` is resolved server-side from the lineage. The client never names a
snapshot.

### Character resolution

A lone `.jsonl` carries no card, and a chat row cannot exist without a `lineage_id` +
a pinned `cardId` the user owns. The header's `character_name` (usually `"unused"`) is
tried first, then the first non-user speaker's `name`, matched case-insensitively
against the user's own characters. **Exactly one** match preselects; zero or several
leave the row **unresolved** and unimportable until the user picks. If they own no
characters at all, the screen explains why and links to the card-import tab.

### Storage

`createImportedChat` (`src/lib/chat/chats.ts`) writes the whole chat in **one**
advisory-locked transaction: the metadata row, then batched multi-row inserts for
`chat_message` (dense `seq` from 0) and `message_swipe`. It deliberately does **not**
loop `appendMessage` (one advisory lock + one stats refresh *per message*).

**No opener is seeded.** The file's first line already *is* the greeting; running
`seedOpener` would prepend a duplicate `first_mes`.

**Idempotency** is `chat.source_hash` (SHA-256 of the file bytes) with a partial
`UNIQUE (user_id, source_hash)`. Re-dropping the same file is reported as "already
imported", not duplicated. Note `deleteChat` is a **soft** delete (the row survives),
so a duplicate whose chat was deleted would otherwise be blocked forever — the commit
transaction releases the dead row's hash so the user can get their chat back.

`source_hash IS NOT NULL` also *means* "this chat was imported", which is what the
memory-backfill affordance keys off (§4).

---

## 3. Export — a different document from the admin export

`GET /api/chats/[chatRef]/export` (`withUser`), serializer
`src/lib/chat-import/st-export.ts`. The path segment is the chat's humane ref;
the route resolves it userId-scoped before any read, and the export document's
own `id` field is that same ref — a downloadable artifact must not carry an
internal uuid that resolves nowhere.

`readChatById(userId, chatId)` filters on `chat.user_id = userId` **in the query**. A
chat belonging to someone else doesn't come back as "forbidden" — it comes back
`null`, which is a 404. Cross-user reads are impossible *by construction* at the data
layer, not by a check in the handler that a future edit could forget.

This is **not** the admin export (`src/lib/chat/chat-export.ts`). That one carries usage
rollups, per-message `generations`, model names, token counts and the acting admin's
identity. **None of that is in the user-facing export** — different audience, different
document. (An automated test greps the output for those fields.)

### What ST actually requires (read from its own import handler)

```js
if (format === 'jsonl') {
    const jsonData = JSON.parse(lines[0]);
    if (!(jsonData.user_name !== undefined ||
          jsonData.name !== undefined ||
          jsonData.chat_metadata !== undefined)) → reject
    … otherwise the file is stored VERBATIM …
}
```

So line 1 must be JSON carrying at least one of those three keys. We emit ST's own
canonical header shape, then one message per line exactly as ST persists them.

**We must NOT emit `chat_metadata.integrity`.** ST's `trySaveChat()` runs an integrity
check whenever the chat carries that slug and **throws** when it doesn't match the
file it's saving over — so inventing one would hand the user a chat that ST imports
fine and then refuses to save.

Round-trip is verified end-to-end against a real ST container: a 133-message chat with
13 hidden messages and 8 swipe sets exports, imports into ST, and loads back with
every role, order, hidden flag and swipe intact.

---

## 4. Memory — pointers, and why the backfill is queued

An imported chat lands with its **metered** memory pointers at the END of the history:

| pointer | on import | why |
|---|---|---|
| `extractedThrough` | `= N` | metered LLM calls → opt-in only |
| `summarisedThrough` | `= N` | metered LLM call → opt-in only |
| `vectorIndexedThrough` | `0`, backfilled by the worker | vector memory is a **local, free** embedding (`src/lib/memory/embedder.ts`) — a chat that cannot recall its own history is a broken import, and there's no billing reason to withhold it |

so that the user's first reply doesn't silently drag a thousand messages through the
summariser and extractor and bill them for a chat they only just brought over.

> **The trap.** `maybeSummarise` bails at `keepFrom <= summarisedThrough` and only ever
> summarises *forward*. So with the metered pointers at the end, the imported span is
> never summarised and never extracted — once it falls out of the verbatim window it is
> simply **gone** from the model's context. That's the deliberate trade (no surprise
> bill), and it's why the "Build memory from this history" affordance exists and says
> so plainly in the drawer.

**"Build memory from this history"** (`src/lib/memory/memory-backfill.ts`) quotes a cost,
takes an explicit confirm, rewinds the metered pointers to 0, and **queues** the work.

> Its trigger condition is **not** `extractedThrough < messageCount`. An imported chat's
> pointer sits at the end *on purpose*, so that check hides the button on precisely the
> chats it exists for. The honest signal is "this chat was imported (`source_hash`) and
> its memory has never been built".

### The queue (`chat_memory_job`, `src/lib/memory/memory-jobs.ts`)

No memory work runs inline in a request. A worker
(`startMemoryBackfillLoop`, `src/instrumentation-node.ts`, mirroring the reconcile
sweep) drains the queue:

- **Bounded slices, not one long run.** Each lease does a capped amount of work
  (one `runManualExtraction` pass — itself capped at 8 chunks — or one 200-message
  vector batch) and re-queues itself. A 20k-message import drains as a long tail of
  cheap ticks instead of one process-hogging burst.
- **The pointers are the cursor.** Progress lives in the chat row, not the job, so a
  job that dies mid-slice resumes where the pointer got to. Retries are free and can
  never double-work or double-bill (`commitExtraction` CASes the pointer; the wallet
  dedups on `(source, ref_id)`).
- **Leased with `FOR UPDATE SKIP LOCKED`**, so every replica can drain concurrently.
  A partial unique index on `(chat_id, kind) WHERE status IN ('queued','running')`
  makes enqueue idempotent — a double-click cannot queue (or bill) the work twice.
- **Retry with backoff**, then park as `failed` with a sanitized reason the Memory
  drawer shows. The reason is the extraction pass's **classified** cause
  (`ExtractionPassOutcome` → `messageForCode`), not a generic "couldn't finish" — a
  hard provider error is also reported to GlitchTip (`memory/extraction-hard`, tagged
  with the upstream code) and lands in the `memory_extraction` analytics row as
  `reason: "hard_error"`, so a deterministic failure loop is maintainer-visible, not
  console-only. Failures only the USER can fix — `quota` / `auth` / `no_key` (their
  provider's billing or key) and out-of-funds — are **terminal on the first classified
  attempt** (SliceError carries the code), not five backoff retries against a state
  that won't change.
- **A parked failure RESUMES, it doesn't restart.** The panel's failed card offers
  "Resume build" → `POST …/backfill?resume=1` → `resumeBackfill`, which re-enqueues
  WITHOUT the rollback+rewind: the pointer is the cursor, so it continues from where
  the run stopped and bills only the remainder. A fresh "Build memory" click stays
  full-rebuild semantics (rollback + rewind + new billing epoch). The panel judges
  state by the LATEST backfill job (`readJobsForChat` is ordered) — matching *any*
  failed row kept a long-since-recovered chat showing "Memory build stopped".
- **Chatting during a backfill is fine — and cheap.** The chat route PAUSES its
  per-turn auto-extraction while a `memory_backfill` job is live
  (`hasLiveMemoryJob`): each lease re-reads the chat, so the job itself drains
  messages sent mid-backfill, and cadence resumes on the first turn after it
  completes. Correctness never depended on this (the `commitExtraction` CAS
  arbitrates), but the CAS loser is a real, unbillable provider call — the gate
  exists so the race is never paid for.
- **Duration is observable.** Each extraction call's wall time goes to
  `usage_event.generation_duration_ms` (+ `durationMs` on the `memory_extraction`
  row), and a completed backfill emits one `memory_backfill_done` event with the
  whole-job wall time (enqueue → done) — what the user actually waited.

Tunable with `CHAR_MEMORY_JOB_INTERVAL_MS` (`0` = off).

---

## 5. Security

Untrusted bytes in, user data out. The doctrine is `src/lib/characters/card-sanitizer.ts`'s: cap
everything, validate at the boundary, and rebuild every output object field-by-field.
**Nothing from an uploaded file is executed, evaluated, or written to disk.**

- **Identity** is the session's `userId` (`withUser`), never the body. Every read and
  write is scoped by `userId` **in the data layer**.
- **Caps** — file count, per-file bytes, total bytes, lines, bytes/line, messages,
  swipes/message, content length — all named constants in
  `src/lib/chat-import/limits.ts`, imported by client *and* server. **The client's
  checks are UX only**; the server re-enforces every one, before parse.
- **The platform body ceiling.** Because the app has middleware (`src/proxy.ts`), Next
  buffers the request body, capped by `middlewareClientMaxBodySize` — which **defaults
  to 10 MB and TRUNCATES past it**. A truncated multipart body fails to parse, so we
  fail closed rather than importing half a file; but a cap we advertise and cannot
  honour is a lie, so the app's caps are sized to fit under it and the config is raised
  to 24 MB. **A drift-guard test fails if `next.config.mjs` and `limits.ts` diverge.**
  (For scale: a whole real ST chats directory — 251 conversations — is 15.4 MB, and the
  largest single chat 4.3 MB.)
- **Per-line `JSON.parse` in try/catch + zod `safeParse`.** A malformed line is skipped,
  **counted, and reported** — never silently dropped, never fatal to the file. A file
  with zero valid messages is an error row, not an empty chat.
- **Prototype pollution.** `JSON.parse` uses a reviver that drops `__proto__` /
  `constructor` / `prototype`; zod objects strip unknown keys (no `.passthrough()`);
  no parsed object is ever spread into an app object.
- **XSS.** ST message bodies legitimately contain raw HTML and ST renders it, so
  imported content *is* attacker-authorable markup. `MessageContent` runs `rehype-raw`
  (raw HTML is parsed) and then `rehype-sanitize` — **the plugin order is the whole
  defence**, and it's asserted in `src/components/message-content.test.tsx` plus a live
  DOM check. `<script>`/`<iframe>` are stripped, `on*` handlers cannot survive, and
  `javascript:` is blocked by the protocol allowlist.
  *Known residuals (not holes, but stated plainly):* `className` is allowed on `*` (CSS
  spoofing, not script execution), and an `<img src>` to an attacker URL renders — a
  tracking-pixel/IP leak that is already true of model output today.
- **Rate limits** on both endpoints, **per-user AND per-IP**, via the one shared limiter
  (`src/lib/rate-limit.ts`; the `bucket` column is what stops an import from eating a
  user's message allowance). 429 + `Retry-After`, both derived from
  `src/lib/billing/timing.ts` so the header can't advertise a window we don't enforce.
- **Client IP.** Production nginx sets `X-Forwarded-For: $proxy_add_x_forwarded_for`,
  which **appends** the real peer to any client-supplied chain. So the trustworthy entry
  is the **rightmost** — the near-universal `xff.split(",")[0]` would read the
  *attacker's* string and make per-IP limits trivially bypassable. See
  `src/lib/client-ip.ts` and `CHAR_TRUST_PROXY_HOPS`. The IP is hashed before storage.
- **Download response**: `Content-Disposition: attachment` with a filename derived
  through `slugForFilename`'s `[a-z0-9_-]` allowlist (a chat title is
  attacker-controlled, so a raw title would be header injection), plus
  `X-Content-Type-Options: nosniff`, `application/x-ndjson`, `Cache-Control: no-store`.
- **Drive-by download.** The session cookie is `SameSite=Lax`, so a cross-site *top-level
  navigation* would carry it. An attacker still cannot **read** the response (opaque
  cross-origin, no CORS), so this was never exfiltration — but the export route refuses
  a request whose `Sec-Fetch-Site` is `cross-site`, so even the silent download fails.
- Errors are reported via `src/lib/report-error.ts` and sanitized with
  `publicErrorMessage` — **a raw parse error or file content never reaches the client**.

## Tests

- `npm run test:chat-import` — parser matrix (no header, corrupt/truncated lines, BOM/CRLF,
  `__proto__`, all three `send_date` shapes, out-of-range `swipe_id`, swipes disagreeing
  with `mes`, unicode/RTL, 10k messages, caps), group detection (incl. the renamed-character
  false positive), the storage contract, idempotency + soft-delete re-import, cross-user
  isolation, the swap guard, the queue, and the body-ceiling drift guard.
- `npm run test:chat-import:e2e` — the real HTTP stack: 401s, IDOR both ways, 413/415/400,
  a legitimately large (5 MB) import, export headers, no admin fields in the export,
  `Sec-Fetch-Site`, and 429 + `Retry-After` on a burst.
- `npx vitest run src/components/message-content.test.tsx` — the XSS DOM assertions.
- `npm run test:chat-import:live` — **spends real money** (a few tenths of a cent), so it is
  never part of `npm test`. Needs `OPENROUTER_MANAGED_KEY`. It proves the three things the
  offline suites structurally cannot: that an imported history actually **composes into a
  prompt** (the model answers a question only the imported messages contain, and the
  `is_system` message does *not* leak), that the managed **priced quote** is a real figure
  off the branded catalog price, and that the **worker** does real extraction with a real
  wallet debit and lands entities in the store.

  > It earned its keep immediately: it is what surfaced the extractor's output-cap floor
  > (see `memory.md` Concern 5) — the backfill deadlocked on an entity-dense history, and
  > no offline test could have seen it, because the fake-extraction seam never truncates.
