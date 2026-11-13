# Private (zero-access) chats — architecture

> **Status:** built (slices 1–4), 2026-11-12/13, behind `CHAR_PRIVATE_CHATS` (ships OFF).
> This is the as-built reference. The research and decision log is
> `docs/roadmap/engineering/private-encrypted-chats.md`; where it and the code disagree, the
> code is right and this file says so. Product behaviour of the paid pass is in
> `docs/features/privacy-pass.md`. Read this before touching any code that stores, sends,
> derives or displays chat text.

## 1. The promise, and what it does not cover

**The promise (the sentence the privacy page may say):** a private chat's text is stored
encrypted with a key only the user holds; Char cannot read it, recover it, or hand it over from
storage — database, dump, backup, admin viewer.

**What it does NOT cover — say these too, never drop them:**

- **During a reply, plaintext exists in Char's server memory and at the model host.** The
  browser decrypts the history and sends it to `POST /api/chats/[id]/messages`; the server
  composes the prompt from the request, calls the model, streams the reply back, and writes
  none of it. No cryptography can change this for a hosted model. Trust here is the shipped
  code, the leak suite, and the host's zero-retention terms.
- **Metadata stays visible:** which character, when created/last used, message count, each
  message's time and role, ciphertext length, model, token counts, cost, IP.
- **The web-app trust limit.** Char serves the JavaScript that does the encrypting. Hostile
  script in the origin while the chat is unlocked can read it (§3.4, §12).
- **BYOK turns get no zero-retention guarantee.** The user's own provider is the user's
  choice; the zero-retention routing in §6 is for managed turns only.
- **Cards, personas and lorebooks are ordinary records** and reach the model with the chat.
- **A copy you make public is public** (§7); a published copy is not private.

## 2. Threat table

| Who | Blocked by | Not blocked |
|---|---|---|
| Admin with DB / dump / backup access | Ciphertext only; the leak suite searches a full `pg_dump` | — |
| Admin using the admin chat viewer / list / search / export | Masked in SQL and in JS (`admin-chat-list.ts`, `chat-export.ts`) | — |
| Legal hold / subpoena for stored data | `legal-hold.ts` holds ciphertext + metadata | — |
| Another user | Per-user scoping (CLAUDE.md rule 6); chat key wrapped under the owner's master key | — |
| Someone with a stolen session but no passphrase | Re-wrap requires a proof of knowledge (§3.3); the key is in the browser, not the session | They can read nothing stored, but a stolen *unlocked* browser reads everything |
| Compromised Char server during a reply | — | Sees plaintext in memory for that turn |
| Malicious code change that logs plaintext | `test:private-chat-leak`, `errForLog`, trace redaction in one place; review | Not cryptographically |
| Third-party model host | Strict zero-retention host narrowing (§6) | Sees plaintext during the reply; ZDR is a contract, not a proof |
| Hostile script in our origin (incl. third-party runtime script) | — | Reads any unlocked chat. **Open** (§12) |
| Lost passphrase and recovery key | — | Data is unrecoverable; by design |

## 3. Keys and formats (as built)

Code: `src/lib/private-chat/crypto.ts` (header is the long-form reference),
`envelope.ts`, `user-crypto-schema.ts`, `recovery-key.ts`, `key-session.ts`.

### 3.1 Hierarchy

```
passphrase ─PBKDF2-SHA256(salt, 600k)─▶ stretched ─┬─HKDF "char/kek/v1"──▶ KEK
                                                    └─HKDF "char/auth/v1"─▶ authProof
recovery key (128 random bits) ─┬─HKDF "char/recovery-kek/v1"──▶ RKEK
                                └─HKDF "char/recovery-auth/v1"─▶ recoveryAuthProof
KEK / RKEK ─AES-256-GCM wrap─▶ master key (random 256-bit, one per user)
master key ─AES-256-GCM wrap─▶ chat key / DEK (random 256-bit, one per chat)
DEK ─AES-256-GCM─▶ message text, swipes, title, note
```

- Iteration count: `PBKDF2_MIN_ITERATIONS` (600 000) in `user-crypto-schema.ts`; unlock uses
  the count stored in the record. The record is stored in `user_crypto` (migration 0108),
  routes `GET/PUT/PATCH /api/privacy/crypto`.
- The recovery key's HKDF has no salt and no stretching on purpose: it is 128 random bits and
  must survive a passphrase change, which replaces the salt.
- Everything raw (passphrase bytes, PBKDF2 output, proof bytes) is zeroed after import;
  the master key and DEKs live inside WebCrypto; handles given to callers are non-extractable.

### 3.2 Envelope and AAD

`enc:v2:` + base64(`[0x02][iv 12][tag 16][ciphertext]`), fresh random 96-bit IV per seal.

AAD is a tuple of strings, each length-prefixed (4-byte big-endian), so no two tuples encode
equal:

| Ciphertext | AAD tuple |
|---|---|
| master-key wrap | `("char/wrap/master-key/v1")` |
| chat-key wrap | `("char/wrap/chat-key/v1")` |
| message / swipe | `("char/text/v1", "message", chatRef, messageId)` |
| title | `("char/text/v1", "title", chatRef)` |
| note | `("char/text/v1", "note", chatRef)` |

`chatRef` is the chat's short id (set once; the uuid never crosses the wire).
`messageId` is a uuid the browser mints before the row exists. A message and all its swipes
share one binding, because the server copies the selected swipe's envelope into `content`.

**Bound:** the row it belongs to (chat + message). **Not bound:** role, order, hidden flag,
swipe index. A database writer can reorder, roll back, or swap swipes; it cannot read or forge
a message. Binding order/role is a v2 AAD change (known gap, §12).

### 3.3 Proofs of knowledge

`authProof` / `recoveryAuthProof` are separate HKDF outputs (distinct labels, so independent
of the KEK). The server stores only their SHA-256 and requires a current proof (either) before
replacing the wraps. Why: without it a stolen session alone could overwrite both wraps and make
every private chat permanently unopenable. A proof opens nothing; it gives no new guessing
oracle (the wrapped master key already is one). Roadmap §3 listed `char/auth/v1` and §4
forbade an auth proof; the code has one.

### 3.4 What WebCrypto's `extractable: false` does not buy

The master key has `unwrapKey` usage, so any script in the origin while unlocked can unwrap a
chat key as extractable and export it, or just decrypt. The flag only keeps keys out of
serialisation (IndexedDB, devtools state, logs). The roadmap's §3 line "page scripts cannot
read its bytes" is false for chat keys. The defence is keeping hostile script out of the origin.

### 3.5 Key session

`key-session.ts`: master key in memory and, non-extractable, in IndexedDB so a reload/second tab
does not re-prompt; DEKs only in memory. Lock timer (default 30 min, preference in
localStorage), `lockNow()`, sign-out, and an owner binding (`bindOwner(userId)`) that drops a
key held for another account. Locking clears memory, IndexedDB and other tabs (BroadcastChannel).

### 3.6 Changing the passphrase does not rotate the master key

Passphrase change and recovery-key reissue **re-wrap** the master key; they do not rotate it.
Anyone holding an OLD copy of the record (a backup) plus the OLD secret still opens
everything. The UI says so. Rotation (re-wrap every chat key) is not built.

## 4. A private turn, end to end

1. Browser stores the user message first: seal under `(chatRef, messageId)`,
   `POST /api/chats/[id]/private/messages` (envelopes only; `PrivateMessagesBodySchema`).
   A failed store sends nothing to the model.
2. Browser decrypts the history, trims to the model's budget (`GET …/private/budget`,
   numbers only) and sends the plaintext transcript to `POST /api/chats/[id]/messages`
   (`PrivateTurnBodySchema`; modes `reply | swipe | continue`). An envelope anywhere in the
   transcript or note → 400 `ciphertext_in_prompt` (a client bug must not send ciphertext to
   a model).
3. Server (`prepare-chat-turn.ts`, `messages/route.ts`) checks the pass, the model's
   eligibility (§6), composes from the request, **persists nothing**, and streams.
   Summary, vector recall, post-reply extraction, canon seed: off.
4. Browser seals the reply under the `replyMessageId` it sent and stores it via the append
   route (swipe: `addSwipe` PATCH; continue: `editIndex` PATCH). If that store fails the
   reply exists only in the tab ("Not saved", retry the store only, tab-close prompt). If the
   tab closes, the reply is lost; the server kept nothing, by design.

Store-side enforcement: the routes refuse non-envelope text (400 `plaintext_refused`) and the
store re-checks (`assertCiphertextFor` → `PlaintextRefused`). `isEnvelope` is a shape check
(`enc:v2:` + base64 of plaintext passes it); the leak suite therefore also searches the dump
for each canary's base64 and hex forms.

## 5. Sink table

Every place that would store, send, derive or display chat text, checked against the tree.
Primary predicate: `isPrivateChat(chat)` in `src/lib/chat/private-chat.ts`. In SQL the column
is masked with `chat.private` directly (`admin-chat-list.ts`, `chat-list-page.ts`), and
`memory/private-guard.ts` answers "is this chat id private" for code holding only an id.

| Sink | Where | Private-chat behaviour |
|---|---|---|
| Message rows, swipes | `chat_message`, `message_swipe` | Envelopes only (route + store) |
| Title, author's note | `chat.title`, note | Envelope or `""`; title not auto-derived (`appendMessage` skip) |
| Trace input/output | `traceGeneration` in `prompts/platform.ts` (`private` is a REQUIRED arg) | Replaced by `PRIVATE_REDACTED` in ONE place before any platform; cost/model/`servedHost` kept |
| `llm_task_run` | `runTask` tasks | Chat replies never write it; the only chat task (scene→image prompt) is refused (409) |
| Summarisation | `chat-summarisation.ts` | Off |
| Vector memory / embeddings | `chat-memory.ts`, `vector-store.ts` `nativeInsert` | Off; the one insert also refuses (SQL `EXISTS … NOT private`) a private or deleted chat |
| Entity/scene extraction + job queue | `entity-extraction/index.ts`, `memory-job-runner.ts` | Off; job returns done |
| Manual memory writers | `api/chats/[id]/memory/**` | 409 `private_chat` |
| Chat list preview/snippet | `chat-list-page.ts`, `chat-preview.ts` | Empty; label `PRIVATE_CHAT_TITLE`; row carries the encrypted title for the browser |
| Discover "Jump back in" snippet | `getResumeInfoMap` (`chats.ts`) | Empty |
| Chat list search | `chat-list-page.ts` | Matches character name only; private title/body never evaluated |
| Admin list / search / viewer | `admin-chat-list.ts`, admin viewer | Title and first line masked in SQL; viewer loads no transcript; read logged |
| Admin / user export | `chat-export.ts`, `api/chats/[id]/export` | Admin export = metadata only (`messages: []`); user export route refuses (409) |
| Chat import | `chat-import/` | Always makes a normal chat; "Make private" converts after (§7) |
| Token counter | `api/tokens/context` | 409 (it composed the prompt + draft per keystroke) |
| Image anchor / scene→image | `api/images`, `api/tasks/generations` | 409 |
| Usage page chat labels | `settings/usage/page.tsx` | `PRIVATE_CHAT_TITLE` |
| Publishing a chat | `community/published-chats.ts` | Private source publishes only a plaintext transcript the browser supplies (required for private, refused for normal) |
| Provider error bodies | `upstream-error.ts`, `report-error.ts` | Status + classified code only on a private turn (`{ private: true }`) |
| Server logs | chat path | `errForLog` (`sentry-scrub.ts`); the private-turn catch logs only that |
| Sentry/GlitchTip | `sentry.server.config.ts`, `scrubEvent` | Request-body capture off at source and `request.data` deleted; DB query params, pg `detail` and quoted pg values stripped — for ALL users |
| Low-balance email | `billing/notify.ts` | No character name on a private turn |
| Pass emails | `privacy/pass-emails.ts` | Template takes only price/date/days; nothing chat-shaped can ride in |
| PostHog | `posthog-provider.tsx` | Replay masks all text; autocapture excludes `ph-no-capture` containers (the room's transcript container carries it, per `private-room.tsx`; not re-verified for every private surface) |
| Model provider | `chat-inference.ts`, `private-inference.ts` | Strict zero-retention narrowing (§6) |
| Backups | `deploy.sh` | Ciphertext; no retention number (§12) |
| Legal hold | `community/legal-hold.ts` | Holds ciphertext + metadata |
| Account deletion | cascade | Deletes ciphertext like any rows; `user_crypto` is in `wipeTestFootprint()` |
| Admin of the pass | `privacy_pass` | Financial record; listed in `ERASURE_COVERAGE` |

Not found as a gap, not built: "show the user which provider served the turn" (roadmap §5.3 table;
`servedHost` is on the ledger/trace only).

## 6. Zero-retention routing (managed turns)

`provider: { zdr: true }` is not enough: on a self-serve OpenRouter account it also admits
*Safety Retention* endpoints unless the account is set to ZDR-only, which the code cannot prove.
So per request (`src/lib/inference/chat-inference.ts`, `private-inference.ts`):

- Roster: OpenRouter's public `GET /api/v1/endpoints/zdr`, in-process memo (15 min; a failed
  load retried after 60 s). Strict host = `safety_retention === false`; a provider with any
  retaining endpoint for the model is dropped.
- The request is narrowed with `only: [strict hosts]` intersected with the backend's own
  routing. Empty set → 409 `model_unavailable_private`. Roster unloadable → also refused, with
  its own sentence (tri-state `PrivateEligibility`: `eligible | ineligible | unknown`;
  `unknown` is never shown as "ineligible").
- Only OpenRouter-credentialed backends count; `zdr` is an OpenRouter field.
- After the turn, `checkPrivateServedHost` compares the settled `servedHost` to the strict set and
  raises `private-chat/non-zdr-host` (ids and names only).

**Limits.** Only the dev OpenRouter key has been exercised. Nothing proves staging/production
keys behave the same. `servedHost` on the ledger row is the only truth about who served
(CLAUDE.md, "measured, not reasoned about"). **Post-deploy check, each environment:** run one
real private turn on a managed model and read `servedHost` on its settle ledger row; it must be
one of the strict hosts. The leak suite cannot see the outbound request (fake inference builds
none); it reads the block the real path computed from a fake-mode-only response header.

## 7. Crossing the line

All four are browser-orchestrated (`src/lib/private-chat/make-private.ts`, `copy-out.ts`,
`publish-transcript.ts`); the server cannot read either side.

- **Make private** (preflight `GET`, finalize `POST /api/chats/[id]/make-private`). Preflight
  refusals (`MAKE_PRIVATE_REFUSALS`): `private_pass_lapsed`, `not_available` (trashed),
  `already_private`, `unavailable` (switch off), `too_long`; it also returns
  `blockedImageCount`. The browser (`make-private.ts`, `runMakePrivate`) creates a private chat
  (the create call sends `fresh: true` so `startNewChat` never reuses an empty draft), seals and
  uploads the copy, and verifies it by opening it. The finalize body is strict
  `{ privateChatRef, deleteImages, originalVersion }`. The server checks, before deleting:
  switch on (403 `private_unavailable`), pass entitled, the copy is a LIVE (not trashed) private
  chat of the same lineage, message counts are EQUAL (a count is the one thing it can check
  without the key), and the transcript is within `exceedsPrivateTranscriptBound` (409
  `too_long`, same caps copy-out uses). Then `hardDeleteChat` deletes only if the original's
  `version` still equals `originalVersion`; otherwise `ChatChangedError` → 409 `copy_mismatch`
  and nothing is written. Legal hold → the original is kept. A TRASHED original is still
  hard-deleted by a finalize (the preflight refuses to start on one, but a soft delete keeps
  every plaintext row, so an original trashed mid-run must not be reported as removed).
- **Browser recovery** (`make-private.ts`): on `copy_mismatch` it re-reads the original up to 3
  times (`MAX_VERSION_RECHECKS`) and proceeds with the new version only if the stored copy
  still opens to exactly what the original holds now (`copyStillMatches` — a background
  summary/memory job bumps `version` without changing what is copied). After a finalize whose
  outcome is unknown (network, 5xx, abort) the run reports `originalKept: "unknown"` and Cancel
  (`discardCopy`) never deletes the copy — for the rest of that run, even after a later retry
  is refused (`finalizeEverUnknown`: the first request may still be committing); a re-sent
  finalize that 404s while the copy is present counts as done. The archived state is not carried into the copy.
- **Copy to normal** (`POST /api/chats/[id]/copy-to-normal`): plaintext by the user's explicit
  act; allowed when lapsed; the original is untouched; carries the author's note; rate-limited
  (bucket `private_copy_out`, `rate-limit.ts`).
- **Publish a copy**: `POST /api/community/chats` with `transcript` for a private source.
- **`hardDeleteChat`** (`chats.ts`) is the one hard-delete door for a chat. `assertNotHeld`
  runs first and AGAIN inside the transaction. In ONE transaction under the chat lock:
  tombstone the publication, with `deleteImages` blank the prompt columns of the chat's
  FINISHED `image_render_task` rows (`delivered|failed|expired`), delete the chat row (cascade),
  `vector_memory`, `chat_archive`, `chat_deleted`. Images are deleted AFTER commit through
  `deleteUserImage`; one that fails to delete is counted as detached and never rolls back. It is
  in the legal-hold `DOORS` guard.
- **`vector_memory` has one insert**, `nativeInsert` (`memory/vector-store.ts`): it inserts only
  `WHERE EXISTS` a chat of that user that is not private (`FOR KEY SHARE`), so a backfill or
  embed racing a hard delete cannot re-create a deleted chat's text, and no private chat gets
  vectors.

**What survives a successful make-private (exactly):**
- tombstoned `published_chat` + `published_chat_message` (hidden, kept: the moderation record
  and what others forked);
- `generated_image` rows the image screen REFUSED, with their prompts (moderation record), and
  `generated_image.prompt` on images the user chose to keep (`deleteImages: false`);
- the prompt of a RUNNING (or pending) render task;
- `llm_task_run` bodies and Langfuse traces for up to `RAW_BODY_RETENTION_DAYS` (30,
  `prompts/run-lifecycle.ts`); trace erase is best-effort, one pass, no retry queue;
- `usage_event` / `wallet_reserve` rows with a dangling chat id (no text);
- database backups (no expiry number, §12).
Not carried into the copy: the archived state.

## 8. Lifecycle

- **Lapse = read-only**, enforced at the server, never the client alone
  (`privacy/entitlement.ts`): refused with 403 `private_pass_lapsed` — new private chat
  (`startNewChat`), the private turn (`prepare-chat-turn.ts`), append (`private/messages`),
  text-writing PATCH (`api/chats/[id]`), Make private. Still allowed: read, delete, copy to
  normal, publish a copy, export where supported, archive/select-swipe/hide/reply-tokens
  PATCHes (no text). A turn that *began* before the lapse may still store its reply
  (`privateTurnRecentlyStarted`, 10-minute window via `usage_event` / `wallet_reserve`). The
  PATCH route gives the window only to a reply store (`patchIsReplyStore`: `addSwipe` or
  `editIndex` alone); the append route accepts any number of appends inside the window (no
  "once" rule — known limit). The client shows a grace banner and replaces the composer with a
  lapsed panel (`chats/[id]/private-pass-ui.tsx`), but the server is the enforcement.
- **A deleted or banned account is never renewed** (`retireDeletedUser` and both ban doors turn
  `auto_renew` off; the sweep skips missing/banned users).
- **User "Delete" of a private chat is a SOFT delete**: the ciphertext row stays and a
  `chat_deleted` row is added. Only Make private's `hardDeleteChat` removes the rows. Owner
  decision, open: whether deleting a private chat should hard-delete.
- **Launch switch off** blocks creating/buying and, because `privateChatsEntitled` requires the switch, also makes every existing private chat read-only (writes get 403 `private_pass_lapsed`). Reading, deleting and copying out never depend on it.
- **2FA** stays on while a pass is active/in grace or the user owns any LIVE (not trashed) private chat
  (`twoFactorLockedByPrivate`, §auth.md 11).
- **Account deletion:** ciphertext rows are deleted like others; held accounts keep them.
- **Legal hold:** ciphertext and metadata.

## 9. Verification programme

Nothing here is believed without its control. Booted suites start their own `next dev` (the CI
list is `scripts/ci-http-suites.mjs`). Run times and check counts below were measured on the
author's machine by the coordinator and reported to me; I did not re-run them. Never run booted
suites in parallel (they collide on the DB).

| Gate | Command | Proves | Cannot see |
|---|---|---|---|
| Static crypto guard | `npm run test:private-crypto-guard` (in `test:guards`; no DB/server) | R1 no wire schema/body names a secret (passphrase, recoveryKey, masterKey, privateKey, kek, dek; wrapped forms allowed); R2 no server entry point transitively imports `crypto`/`key-session`/`recovery-key`; R3 no file both calls a decrypt primitive and names `enc:v2:`/the envelope module. Self-tests first: each rule must fail on a planted violation | A shape built in a variable, a secret under an innocent name, decrypt in file X + envelope in file Y, dynamic `import(variable)` |
| Leak suite | `npm run test:private-chat-leak` (booted, :3187, own Sentry + Langfuse sinks, `pg_dump`) | Canaries (a normal chat's is the control) in no column of any table, no dump byte (plain, base64, hex), no log/Sentry event; trace redacted but a trace arrived; recoverable only with passphrase/recovery key; isolation; plaintext refused on every route; admin/export/search/memory sinks; emails carry no content | The real browser, IndexedDB, lock timer, setup UI, BYOK turn, the outbound provider request, R2/backups/replicas, CHAR_PRIVATE_CHATS=off over HTTP |
| Privacy pass suite | `npm run test:privacy-pass` (booted, :3188, sweep interval 0; ~30 s, 132 checks) | Purchase gates (2FA, consent, paid-only), renewal/grace/lapse incl. a two-process race, clawback, promo exclusion, lapse gate over HTTP, 2FA durability, isolation, emails. Mutation proof: breaking the lapse gate, the promo exclusion and the refund hook turned 12 checks red | The ledger-key replay mutation (caught only by `pass.test.ts`, not by the booted suite); email BODIES (the dev mail sink records only to/subject/at; `pass-emails.test.ts` covers the template); the "warning is sent on a later tick" half of the renewal-warning fix; the switch-off 403s over HTTP; real browser UI; signed webhooks and the NOWPayments rail (`billing-tests`) |
| Make-private suite | `npm run test:make-private` (booted, :3186; ~5 min, 200 checks) | Drives the SHIPPED `runMakePrivate` end to end: copy → verify → hard-delete leaves zero rows in every chat table and no canary in a dump (except allowed remainders listed separately); keeps the original on every failure incl. legal hold; tombstones publications; images; copy/publish/lapsed/isolation. The real `nativeInsert` runs in a worker process (`scripts/lib/vector-insert-worker.mjs`) because the ONNX embedder aborts a process at exit. Mutation proof: removing `assertNotHeld`, the vector purge and the server copy check turned 18 checks red | The `too_long` refusal and the copy-out 429 over HTTP (unit-tested only); the React hook `use-make-private.ts`; the switch-off 403s over HTTP; image bytes in R2; trace-sink retention; process death between deletes; email bodies |
| Unit/component | `npm test` — `src/lib/private-chat/*.test.ts`, `src/lib/privacy/*.test.ts` (`pass-config` drift guard, `pass-state` with a fake clock), `chats.hard-delete.test.ts`, `legal-hold.test.ts`, chat-menu/dialog tests | Crypto primitives, envelope shape, orchestration with fakes, the state machine, no bare price/period literal outside `pass-config.ts` | Anything needing the DB or a browser |
| Route guard | `npm run test:route-guard` | New routes use `withUser`/`withAdmin` | — |

## 10. When you add …

- **A place that stores, sends or derives chat text** (a log line, trace, cache, queue, metric,
  email, analytics prop, search column): branch on `isPrivateChat`; add the canary to
  `private-chat-leak-tests.mjs`; add the row to §5.
- **A route that writes to a chat:** resolve with `resolveChatRef` (it carries `private`),
  refuse non-envelope text for a private chat, call `privateChatsEntitled` if it writes text,
  and decide the lapsed behaviour explicitly (§8).
- **A request field:** never a secret (R1); text for a private chat is an `EnvelopeSchema`.
  Define the shape once and import it (rule 11).
- **A server module near the crypto:** it must not import `crypto`/`key-session`/`recovery-key`
  or decrypt `enc:v2:` (R2/R3). `envelope.ts` and `user-crypto-schema.ts` are the shared halves.
- **A destructive path touching chats:** `assertNotHeld` first and add it to `DOORS` in
  `legal-hold.test.ts`; route through `hardDeleteChat` for a full chat delete.
- **A new email:** no chat text, title or character name; follow `pass-emails.ts`.
- **A model/host change affecting private turns:** re-run the §6 post-deploy check.

## 11. Files

`src/lib/chat/private-chat.ts` (predicate, codes, wire schemas) · `src/lib/private-chat/**`
(browser) · `src/lib/privacy/**` (key record store, pass) · `src/lib/inference/private-inference.ts`
· `src/app/api/privacy/{crypto,pass}` · `src/app/api/chats/[id]/{private,make-private,copy-to-normal}`
· `scripts/private-crypto-guard.mjs`, `private-chat-leak-tests.mjs`, `privacy-pass-tests.mjs`,
`make-private-tests.mjs` · migrations 0108 (`user_crypto`), 0109 (`privacy_pass`).

## 12. Known gaps and open decisions

1. **Third-party runtime script + no `script-src` CSP (top risk).** `next.config.mjs` sets
   only `object-src`, `base-uri`, `frame-ancestors`. The slice-2 finding is that `posthog-js`
   fetches part of itself (recorder etc.) from PostHog's host at runtime; I did not re-measure
   that. Owner decision: strict CSP / no third-party runtime script, or stated acceptance.
2. Master key is re-wrapped, not rotated, on passphrase change (§3.6).
3. AAD does not bind order, role, hidden flag or swipe index (§3.2).
4. The pass UI is built (`docs/features/privacy-pass.md`, "UI surfaces"). Not built: visual-crawl
   rows/flows for the pass states, an admin view of a pass; `ended_reason: "admin"` has no writer.
5. Visual baselines for the new states are not generated (baselines are x86 only);
   `tests/visual/flows/private-chats-crossing.spec.ts` exists.
12. **Owner decisions, open (not bugs):** (a) renewing after a lapse starts a fresh period, so
    letting grace run out yields 35 days per debit; (b) switching `CHAR_PRIVATE_CHATS` off makes
    existing private chats read-only even for an active pass and pauses the sweep, so paid days
    burn and no tool extends periods; (c) whether a user's Delete of a private chat should be a
    hard delete (today soft, §8).
13. The renewal-warning day slot is per-process memory (not shared across replicas/restarts).
14. The lapsed in-flight window lets the append route take any number of appends for 10 minutes.
15. `message_swipe` has no index leading on `message_id` (its PK is `(idx, message_id)`), so the
    too-long preflight's swipe sum seq-scans at scale; fixing it needs a migration.
6. Staging/production OpenRouter keys' zero-retention behaviour is unverified (§6).
7. The lawyer has not checked the consent wording.
8. Backup retention has no number; "backups keep it until they expire" cannot be said honestly.
9. A BYOK private turn has no zero-retention guarantee (disclosed).
10. Make private compares message COUNT on the server (content equality is the browser's
    proof); the `version` check closes the "changed in another tab" race (§7).
11. Trace erase on delete is best-effort, one pass.
