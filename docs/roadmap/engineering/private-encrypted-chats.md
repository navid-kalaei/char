> **Status: BUILT (slices 1–4), 2026-11-12/13.** This file is the research record and decision log; the as-built reference is `docs/architecture/private-chats.md` and `docs/features/privacy-pass.md`. Where they differ from this file, they are right.

# Private encrypted chats — best practices and what "admins can't read it" really means

_Research findings, 2026-10-12. Scope: a "Private chat" mode where a user's conversation with a
character is protected so that nobody at Char — including an admin with full database, backup
and shell access — can read it. Complements the zero-retention **Incognito** mode in
`docs/roadmap/monetization/pricing.md` (Incognito stores nothing; this stores ciphertext)._

---

## 0. The honest answer first

1. **At rest, true zero-access is achievable and is an industry standard.** Encrypt every
   message in the browser with a key only the user holds; the server stores ciphertext it
   cannot open. Proton (Mail, Drive, and the Lumo AI assistant), Bitwarden, 1Password, Standard
   Notes and Apple Advanced Data Protection all ship exactly this. Admins, DB dumps, backups and
   subpoenas for stored data get ciphertext.

2. **During inference, the model must read plaintext.** There is no deployed way to run an LLM
   over ciphertext (homomorphic encryption is orders of magnitude too slow — Proton says so in
   Lumo's own security model). So an AI chat can never be "end-to-end encrypted" in the Signal
   sense. The industry has two honest answers:
   - **Transient plaintext + no logs** (Proton Lumo's "user-to-Lumo" model): plaintext exists in
     server memory for the duration of one reply, is never written anywhere, and the stored
     history stays zero-access. Trust = the code you ship + your logging discipline.
   - **Confidential computing with remote attestation** (Apple Private Cloud Compute, WhatsApp
     Private Processing, Maple/OpenSecret, Venice via NEAR AI): inference runs inside a hardware
     enclave (AMD SEV-SNP / Intel TDX CPU + NVIDIA H100 in confidential mode). The client
     verifies the enclave's measured code against a public transparency log **before** releasing
     the decryption key. Operators have no shell, no debugger, no general logging. Trust = the
     hardware vendor + the published, auditable code.

3. **A third-party model API breaks both.** If a private chat's turn goes to OpenRouter →
   DeepSeek/Together/etc., that provider sees the plaintext regardless of what Char does.
   OpenRouter's `provider.zdr: true` restricts routing to zero-data-retention endpoints, which
   is a contractual promise, not a cryptographic one. The enclave tier is only possible with a
   model Char hosts itself.

4. **"How can I be sure?" has a concrete answer** (§7): make it *structurally* impossible (no
   server code path ever receives a key), *prove it empirically* in CI (a canary string must be
   absent from every table, log, trace and analytics sink), and *let outsiders verify it*
   (open-source client crypto, reproducible builds, an independent audit, a published
   whitepaper and threat model). That is what Proton, Bitwarden, Signal, Apple and Meta do.

5. **Metadata is never encrypted** and you should say so: who chatted with which character,
   when, how many tokens, which model, how much it cost (billing needs it). Signal hides even
   that with sealed sender; an AI service that bills per token cannot.

The recommended path for Char is **Tier 1 now** (zero-access at rest + a strict no-plaintext
server posture, §4–§6), **Tier 2 when there is a self-hosted model** (attested confidential
inference, §8). Both are described below.

---

## 1. Threat model — write it down before writing code

| Adversary | Tier 1 (zero-access at rest) | Tier 2 (+ attested enclave inference) |
|---|---|---|
| Admin reading the DB / a dump / a backup | **Blocked** (ciphertext only) | Blocked |
| Admin using the admin chat viewer (`/admin/users/[id]/chats`) | **Blocked** (viewer returns no content for private chats) | Blocked |
| Subpoena / legal hold for stored data | Produces ciphertext + metadata | Same |
| Compromised server reading plaintext **during** a reply | **Not blocked** (trust in shipped code + no-log posture) | Blocked (enclave; host has no access) |
| Malicious code change that logs plaintext | **Not blocked** by crypto — mitigated by two-person review + CI leak test + published build hashes | Detectable (attestation fails against the transparency log) |
| Third-party model provider | **Not blocked** (sees plaintext; ZDR is a promise) | Not applicable (self-hosted only) |
| Malicious JavaScript served by Char (web app) | **Not blocked** cryptographically — mitigated by SRI, CSP, reproducible builds, a Code-Verify-style published hash (§9) | Same |
| Device compromise / shoulder-surfing | Out of scope (every E2EE product says so) | Same |
| Lost passphrase | **Data is gone** unless the user kept the recovery key (§5.4) | Same |
| Harvest-now-decrypt-later (quantum) | Safe: stored data is AES-256 (symmetric), no public-key crypto in Tier 1 | HPKE must be hybrid (X25519 + ML-KEM) |

Publish this table (in plain language) as the feature's privacy page. The products with real
credibility all do: Apple's PCC Security Guide, Meta's Private Processing whitepaper, Proton's
Lumo security model, Bitwarden's Security Whitepaper.

---

## 2. What the industry actually does (reference designs)

### 2.1 Zero-access storage: the key hierarchy everyone converged on

Proton, Bitwarden, 1Password and Lumo use the same three-level shape:

```
passphrase ──KDF (Argon2id / PBKDF2)──▶ stretched key ──HKDF──▶ KEK  (never leaves the client)
                                                          └────▶ auth proof (optional, Bitwarden-style)
KEK ──wraps──▶ Master Key (random 256-bit, per user)
Master Key ──wraps──▶ per-chat Data Encryption Key (random 256-bit)
DEK ──AES-256-GCM──▶ each message, with AAD = {chatId, messageId, version}
```

- **Lumo specifically**: per-conversation "Conversation Keys", wrapped by a per-user Master
  Key, wrapped by the account's PGP key, unlockable only with the password. Attachments and
  metadata encrypted too. The browser's local cache uses the same scheme.
- **Why three levels**: changing the passphrase re-wraps one Master Key (one row), not every
  message. Rotating a chat's DEK touches one chat. Sharing/publishing one chat never exposes
  the others.
- **Server stores**: the KDF salt + parameters, the wrapped Master Key, the wrapped DEKs, the
  ciphertexts. It never stores the passphrase, the stretched key, the KEK or any unwrapped key.

### 2.2 Transient-plaintext inference with no logs (Proton Lumo)

Lumo is the closest published design to Char's situation (an AI product with encrypted history):

- History: zero-access (above). Proton: "no system at Proton can ever read a Lumo
  conversational history."
- Inference: the client encrypts each request to the LLM server's static public key with a
  fresh per-request AES key (AEAD bound to a request id), wrapped in TLS. Internal Proton
  systems forward opaque payloads. **The LLM server decrypts and sees plaintext, generates,
  and "forgets the request as soon as the response is generated"** — no logs, no retention.
- Proton explicitly does **not** call this E2EE; they call it **user-to-Lumo (U2L)** encryption
  and state the limitation openly. Copy that honesty.
- The client resends the full conversation each turn because the server keeps nothing between
  requests — i.e. **no server-side memory**. This is the trade-off `pricing.md` already names.

### 2.3 Attested confidential inference (Apple PCC, WhatsApp Private Processing)

The current gold standard for "the operator cannot read it even during inference". Apple's
five requirements, which Meta's design mirrors almost one-to-one:

| Requirement | Apple PCC | WhatsApp Private Processing (Meta) |
|---|---|---|
| **Stateless computation** | Data-volume keys regenerated on every reboot; request data deleted when inference finishes; memory recycled | CVM stores nothing to disk; retains no access after the session |
| **Enforceable guarantees** | Only signed code boots (Secure Boot + code signing); keys live in the Secure Enclave; load balancers sit outside the trust boundary and cannot decrypt | Builds only from checked-in source; changes require multiple engineers; code isolation |
| **No privileged runtime access** | No remote shell, no debugger, no Developer Mode; only pre-declared structured logs | No remote shell, including from the host; a log filter lets only allow-listed lines leave the CVM |
| **Non-targetability** | OHTTP relay hides IP; single-use blind-signed credentials; requests encrypted to a random node subset | OHTTP via a third-party relay; anonymous credentials; Meta cannot tell which user hit which CVM |
| **Verifiable transparency** | Every production image published to an append-only transparency log; the device encrypts the request key **only** to nodes whose attestation matches the log | RA-TLS: attestation checked against a third-party ledger of acceptable binaries **before any data is sent**; request encrypted with an ephemeral key Meta cannot access |

Hardware: AMD SEV-SNP or Intel TDX confidential VMs + NVIDIA H100/H200 in confidential-compute
mode (encrypted CPU↔GPU path, GPU attestation). Available today as Azure confidential VMs with
H100 (GA, East US 2 / West Europe), Google Cloud confidential A3/G4 (preview/early access), and
managed by specialists (Edgeless Systems, Tinfoil, Fortanix). AWS Nitro Enclaves are CPU-only.
Startups shipping this for chat: Maple AI (OpenSecret; open-source client + server, publishes
attestation) and Venice's NEAR AI mode.

**What this buys over Tier 1:** the "malicious code change" and "compromised server" rows flip
to Blocked, because the client refuses to send the key to anything whose measured code is not
in the public log. **What it costs:** a self-hosted model on confidential GPUs (no OpenRouter),
attestation verification in the client, a transparency log, and the operational discipline of
no shell access. It is a platform project, not a feature.

### 2.4 Messaging-grade E2EE (Signal) — what transfers and what doesn't

Signal's Double Ratchet / PQXDH, and since October 2025 the **SPQR** post-quantum ratchet
(ML-KEM, "Triple Ratchet"), are the reference for **human-to-human** messaging: forward secrecy
and post-compromise security per message. They do **not** apply to a human↔server-model chat —
there is no second human endpoint, and the server must decrypt. What *does* transfer:

- **Hybrid post-quantum** for any public-key step you add (the enclave key exchange in Tier 2):
  X25519 + ML-KEM-768, as Signal and Apple now do. Tier 1 has no public-key step, so it is
  post-quantum safe by construction (AES-256).
- **Authenticated downgrade**: if an older client lacks a feature, the fallback must be
  cryptographically signalled, never silently weaker.
- **Open protocol + formal analysis + outside audit** as the credibility model.

---

## 3. Cryptographic choices (standards, parameters, and the lazy rung for Char)

`package.json` has **no** crypto dependency; the browser's WebCrypto (`SubtleCrypto`) covers
everything in Tier 1 except Argon2. Pick the native rung unless a dependency buys a real
security margin.

| Need | Standard | Choice for Char | Notes |
|---|---|---|---|
| Message encryption | NIST SP 800-38D (AES-GCM); RFC 8439 (ChaCha20-Poly1305) | **AES-256-GCM** via WebCrypto | 96-bit random IV per message. GCM's safe limit is ~2³² encryptions per key → a **per-chat DEK** keeps every key far under it. Bind **AAD = `chatId‖messageId‖schemaVersion`** so a ciphertext cannot be moved to another message/chat by someone with DB write access. |
| Password → key | RFC 9106 (Argon2id); NIST SP 800-132 (PBKDF2); OWASP Password Storage Cheat Sheet | **PBKDF2-HMAC-SHA256, ≥ 600 000 iterations** (OWASP minimum) — native in WebCrypto, zero deps. Upgrade to **Argon2id m=64 MiB, t=3, p=1** (OWASP minimum is m=19 MiB, t=2, p=1) via `hash-wasm` if offline-brute-force resistance of weak passphrases matters more than the dependency | Store `{kdf, params, salt}` beside the wrapped key so parameters can be raised later (re-wrap on next unlock). Salt: 16+ random bytes per user. |
| Key splitting | RFC 5869 (HKDF) | **HKDF-SHA256** via WebCrypto, with distinct `info` labels (`"char/kek/v1"`, `"char/auth/v1"`) | Never use the stretched key directly for two purposes. |
| Key wrapping | AES-GCM wrap (or AES-KW, RFC 3394) | **AES-256-GCM** with AAD = purpose label | One primitive for everything; AES-KW adds nothing here. |
| Random keys | — | `crypto.getRandomValues` | 256-bit Master Key and DEKs. |
| Key storage in browser | WebCrypto non-extractable keys | Unwrap into a **non-extractable `CryptoKey`** and keep it in IndexedDB for the session (Bitwarden/Proton pattern) | Page scripts can *use* it but cannot read its bytes. Clear on sign-out and on a "lock" timer. |
| Recovery | Apple/Proton/Bitwarden recovery key pattern | **Random 128-bit recovery key**, shown once as Base32 groups, that independently wraps the Master Key | §5.4. Never escrow a copy. |
| Passphrase-less unlock (optional, modern) | WebAuthn **PRF extension** | A passkey-derived 32-byte secret wraps the Master Key (Bitwarden shipped this in 2024) | Device-bound, phishing-resistant, no second password to remember. Chrome/Safari/Android support is broad in 2026; keep the passphrase path as the universal fallback. |
| Ciphertext format | — | `enc:v2:` + versioned binary `[v][iv 12][tag 16][ct]`, base64 | Mirrors `src/lib/crypto/evidence-box.ts`; the version byte is what lets you migrate primitives later. |

**What NOT to reuse:** `src/lib/crypto/secret-box.ts` is server-side encryption with a key from
`CHAR_SECRETS_KEY`/`BETTER_AUTH_SECRET`. It protects a DB dump against someone *without* the app
secrets. An admin **has** those secrets, so it is exactly the opposite of zero-access. Private
chats need a key the server never holds.

---

## 4. The key that admins never see — where it comes from

The whole guarantee rests on one fact: **the server must have no code path that ever receives a
passphrase, a stretched key, a KEK, a Master Key or a DEK.** Options for the source of the KEK:

1. **A dedicated "private chat passphrase"** (recommended). Separate from the login password.
   Why not the login password: Better Auth's email/password sign-in sends the raw password to the
   server to hash (`src/components/auth-form.tsx` → `signIn.email`). A server that sees the
   password could derive the KEK — so deriving from it would make the guarantee depend on the
   login code being honest. Bitwarden avoids this with a split (the server only ever gets a
   hash *of the derived key*); Proton with SRP. Neither is how Better Auth works today, and
   Discord social login has no password at all. A separate passphrase is the lazy, honest fix.
   Cost: one more secret for the user; mitigate with the recovery key and the PRF/passkey path.
2. **Passkey PRF** as a convenience unlock beside the passphrase (above).
3. **Never**: a server-generated key "stored encrypted" (that is `secret-box`), a key emailed to
   the user, a key escrowed "for support". Each one is a decryption door for an admin.

**Enforce it statically**, the way this repo enforces everything else: a guard test that fails if
any zod request schema under `src/app/api` declares a field named like `passphrase|kek|
masterKey|dek|privateKey|recoveryKey`, and that `grep`s the server for `decrypt` calls on the new
ciphertext prefix. The server *can* parse the ciphertext envelope (to validate shape) but must
have no key to open it.

---

## 5. Tier 1 design for Char — zero-access at rest, no-plaintext server posture

### 5.1 Data model (minimal)

- `user_crypto` (one row per user, keyed by `userId`): `kdf`, `kdfParams` (jsonb), `salt`,
  `wrappedMasterKey`, `recoveryWrappedMasterKey`, `prfWrappedMasterKey?`, `version`,
  `createdAt`. Rotating the passphrase = rewrite `wrappedMasterKey` only.
- `chat.private boolean not null default false` + `chat.wrappedDek text` (the chat's DEK wrapped
  by the Master Key). A chat is private **from creation**; converting an existing plaintext chat
  would leave plaintext in backups and traces, so don't offer it (or offer "copy into a new
  private chat", client-side). _(2026-11-12: the copy route was chosen and is offered as
  "Make private" — §11.3, decision 13.)_
- Ciphertext goes into the **existing text columns** with the `enc:v2:` prefix — `chat_message.
  content`, `message_swipe.content`, `chat.title`, `chat.summary` (unused, see 5.3),
  `chat.authors_note`. No new content tables; the prefix is the discriminator, as it already is
  for `user_secret`.
- Metadata stays plaintext on purpose: `chat.lineage_id` (which character), `seq`, `role`,
  `at`, `hidden`, token counts, `usage_event`. State this in the privacy page.

### 5.2 Request flow for one turn

```
browser                                            server
  │ unlock: passphrase → KDF → KEK → unwrap MK → unwrap DEK (non-extractable CryptoKey)
  │ encrypt user message with DEK ───────────────▶ store ciphertext (chat_message.content)
  │ decrypt the whole history locally
  │ POST /api/chat with the PLAINTEXT prompt context (request-scoped, over TLS) ──▶ compose → model → stream reply
  │ ◀─────────────────────────────────────────────  stream plaintext tokens (never persisted server-side)
  │ encrypt the finished reply with DEK ──────────▶ store ciphertext
```

- The server **composes the prompt from what the client sends**, not from the DB — it cannot read
  the DB for a private chat. The client holds the decrypted history anyway (it renders it), so
  the existing prompt-composer runs on a request-scoped, in-memory transcript. This is the Lumo
  "resend the full conversation each turn" model.
- The reply is persisted by the **client**, ciphertext-only, via the ordinary message write
  path. The server-side "append the assistant turn" step is skipped for private chats (or
  appends a placeholder row the client then overwrites with ciphertext — simpler for `seq`
  allocation under `withChatTx`).
- Streaming stays as is: tokens are plaintext in flight over TLS, in memory for the duration
  of the request. Nothing about the stream is written.

### 5.3 The plaintext-sink inventory — every one of these must go dark for a private chat

This is the actual work. Encryption of `content` is the easy half; the hard half is that Char
today writes derived plaintext in many places. Each must branch on `chat.private`:

| Sink | Where | Private-chat rule |
|---|---|---|
| Run traces (`input`, `output`, `finalText`) | `TaskRunTrace` → `llm_task_run` + Langfuse (`src/lib/prompts/platform.ts`) | Write the row with `input`/`output`/`finalText` **redacted** (`"[private]"`); keep cost/duration/model/`servedHost` so billing and margin sweeps still work. |
| Summarisation | `src/lib/memory/summariser.ts`, `chat-summarisation.ts` → `chat.summary` | **Off.** No server-side memory (Lumo trade-off). |
| Vector memory | `vector-store.ts` / `embedder.ts` → `vector_memory.content` + embeddings | **Off.** Embeddings are derived plaintext (invertible enough to count). |
| Entity / scene extraction | `chat_memory_entity`, `chat_scene_state`, `chat_memory_job` | **Off.** Never enqueue a job for a private chat. |
| Chat list snippet / preview / title | `chat-snippet.ts`, `chat-preview.ts`, `chat.title` | Client-side only; the list row shows a lock + character name, or a title the client encrypted. |
| Admin chat viewer | `src/lib/chat/admin-chat-list.ts` (`/admin/users/[id]/chats`) | Returns the chat row's metadata and **no transcript, no snippet**. This is the most direct "admin reads chats" door today. Add a test. |
| Chat export | `chat-export.ts` | Decrypt **client-side** into the export file (the user has the key); the server export path returns ciphertext or refuses. |
| Chat import | `src/lib/chat-import/` | Import into a private chat encrypts client-side before upload; the upload route must not parse message bodies for a private target. |
| Publishing a chat | `community/published-chats.ts` | Allowed only as an explicit client-side decrypt + "this will be public" confirm. A published copy is public by definition. |
| Server search (`/chats` toolbar, trigram `search_text`) | `chat-list-page.ts`, `search-text.ts` | Private chats are excluded from server search; the client searches its decrypted local cache. |
| Analytics / replay | PostHog (`ph-no-capture` already on chat surfaces); `job_*` events | Metadata-only events are fine. Confirm the private chat room's containers carry `ph-no-capture`; the portal caveat in CLAUDE.md applies. |
| Errors | Sentry → GlitchTip, `sentry-scrub.ts` | Breadcrumbs on the chat path must never include message text; add a scrub rule for the private route and a test. |
| Server logs | stdout / Docker logs | No `console.log` of prompt bodies on the chat path (grep-guard it). |
| Model provider | `inference/` → OpenRouter / direct | Send `provider: { zdr: true }` on every private-chat request (OpenRouter routes only to ZDR endpoints; in-memory prompt caching is allowed under ZDR). Show the user which provider served the turn — it is the one party that still sees plaintext. |
| Image generation inside a chat | studio / scene-image paths | Prompts go to an image provider → same provider caveat; generated bytes land in R2 keyed by hash, un-encrypted. Simplest v1: **no image generation in private chats**, or encrypt the stored image bytes client-side too (a later slice). |
| Backups | `deploy.sh` pre-migration backup | Ciphertext is fine. Nothing to do. |
| Legal hold | `community/legal-hold.ts` | Holds ciphertext + metadata. Nothing to do; say so in the legal doc. |
| Account deletion | `removal.ts` cascade | Deletes ciphertext rows like any other; `user_crypto` joins the `wipeTestFootprint()` list. |

**Rule to encode:** `chat.private` is read in ONE predicate (`isPrivateChat(chat)`) and every
sink above calls it; a sink that forgets is caught by the leak test in §7.2, not by review.

### 5.3a What building slice 1 found (2026-11-12) — corrections to §5.3 and §7.2

Slice 1 (the no-plaintext posture, no encryption yet) is built behind
`CHAR_PRIVATE_CHATS`. The table above was written from reading; these are the
things it got wrong or missed, each now closed in code and pinned by
`npm run test:private-chat-leak`.

**Corrections**

- **`zdr: true` is not enough.** On a self-serve OpenRouter account it also admits
  *Safety Retention* endpoints unless the account is set to "ZDR only" — a setting
  the code cannot prove. A managed private turn therefore ALSO narrows `only` to the
  strict hosts (`safety_retention === false` in `GET /api/v1/endpoints/zdr`, a
  provider dropped entirely when any of its endpoints for the model retains),
  intersected with the backend's own routing; an empty set refuses the turn
  (`model_unavailable_private`), and `servedHost` is checked after the turn
  (`private-chat/non-zdr-host` alert). `src/lib/inference/private-inference.ts`.
- **Chat replies never write `llm_task_run`.** They reach the trace platform through
  `traceGeneration` only, which is where `input`/`output` are redacted (one place,
  `platform.ts`). `llm_task_run` holds `runTask` tasks — for a chat that is the
  scene→image-prompt task, which is refused for a private chat.
- **§7.2 item 6** ("the outbound request's provider block") cannot be observed under
  fake inference, which builds no request. The suite reads the block the real path
  computed for that turn from a fake-mode-only response header.
- **"Show the user which provider served the turn"** is not built.
- **The §11.1 copy tells users to "use the note field".** There is no per-chat note
  UI, and a private chat's title and author's note are refused server-side until
  they can be client-encrypted (slice 2). The sentence is left out of the page.

**Sinks §5.3 missed**

| Sink | Where | Now |
|---|---|---|
| A failed DB write puts the message in logs and Sentry (`DrizzleQueryError` carries the query params; the pg cause quotes row values) | every `console.*(…, err)` / `reportError(err)` on the chat path | `scrubEvent` strips params, pg `detail` and quoted pg values for ALL users; chat-path logs use `errForLog` |
| **Sentry attached the POST body of the request to every event raised during it** — for a chat turn, the user's message; not gated by `sendDefaultPii` | `@sentry/node` http integration | Capture off at the source (`sentry.server.config.ts`) and `request.data` deleted in `scrubEvent` — for all users |
| Provider error bodies (≤500 chars, may echo the prompt) logged and reported | `upstream-error.ts`, `report-error.ts` | Status + classified code only on a private turn |
| The low-balance email names the character whose turn tripped it | `billing/notify.ts` via `settleMeteredTurn` | No character on a private turn (§11.4) |
| Rename / author's note write plaintext into the `chat` row | `PATCH /api/chats/[id]` | 409 until slice 2 |
| Title auto-derived from the first user message | `chats.ts` `appendMessage` | Skipped |
| `/api/tokens/context` composes the prompt + unsent draft per keystroke | the route | 409 |
| Discover "Jump back in" last-message snippet | `chats.ts` `getResumeInfoMap` | Empty |
| Chat-list and admin search are `ILIKE` over `chat_message.content`; the admin list labels a chat by its first user line | `chat-list-page.ts`, `admin-chat-list.ts` | Private chats excluded / masked in SQL |
| Manual memory writers: "(remember: …)", scene note, entity edit, promote-to-character | `api/chats/[id]/memory/**` | 409 at the route and refused again in the library |
| Scene→image-prompt task (`llm_task_run.input`, traces), image anchor | `api/tasks/generations`, `api/images` | 409 when the chat is private |

**Still open after slice 1:** message rows are plaintext until slice 2; a BYOK
private turn gets no zero-retention guarantee (disclosed, §11.6); nothing proves
the staging/production OpenRouter keys route the same way as the dev key until a
real private turn's `servedHost` is read there.

### 5.3b What building slice 2 found (2026-11-12) — corrections to §3–§5 and §7

Slice 2 (client-side encryption) is built: `src/lib/private-chat/` (the browser's
crypto, key session and turn orchestration), `user_crypto` (migration 0108), the
ciphertext-only write routes and the private turn that composes from the request
and stores nothing. Where the text above differs from the code, the code is right:

- **The binding is the chat's short ref, not its id.** The uuid never crosses the
  wire, so the AAD is `("char/text/v1", kind, chatRef, messageId)` with `chatRef`
  the humane short id (set once, never changes) and `messageId` a uuid the BROWSER
  mints before the row exists (`POST …/private/messages`). A message's `content`
  and all its swipes share one binding, because the server copies a swipe's
  envelope into `content` on select. Parts are length-prefixed (no concatenation
  ambiguity). Not bound: role, order, hidden flag, swipe index — a database writer
  can reorder or roll back a row; it cannot read or forge one.
- **§3 "page scripts can use it but cannot read its bytes" is false for chat keys.**
  The master key is non-extractable, but it has `unwrapKey` usage, so any script
  running in the origin while unlocked can unwrap a chat key as extractable and
  export it — permanent read access to that chat. WebCrypto's flag is not the
  defence; keeping hostile script out of the origin is (CSP, no third-party
  runtime script). **Open, owner decision:** `posthog-js` fetches part of itself
  from PostHog's host at runtime and there is no `script-src` CSP today.
- **There IS an auth proof, and it is not a key (§3 listed `char/auth/v1`, §4 forbade
  it).** A stolen session with no passphrase could otherwise overwrite both wraps
  and make every private chat permanently unopenable. The browser derives a
  256-bit proof by HKDF from the same stretched secret under its own label
  (`char/auth/v1`; `char/recovery-auth/v1` for the recovery key); the server stores
  only its SHA-256 and demands the current proof (either one) before a re-wrap.
  It opens nothing and gives the server no new guessing oracle — the wrapped
  master key already is one.
- **Changing the passphrase or reissuing the recovery key revokes nothing against
  someone holding an OLD copy of the record** (a backup) plus the old secret: the
  master key is re-wrapped, not rotated. The UI says so. Rotating the master key
  (re-wrapping every chat key) is the later slice §5.4 already names.
- **The recovery key's wrap uses HKDF with no salt and no stretching** — deliberate:
  it is 128 random bits, and it must survive a passphrase change, which replaces
  the salt.
- **`isEnvelope` is a shape check.** The server has no key, so `enc:v2:` + base64 of
  plaintext passes it. It stops an honest client's plaintext, not a buggy sealer;
  the leak suite therefore searches the dump for each canary's base64 and hex
  forms too.
- **§7.1's lint rule covers routes only.** The transitive rule (no server entry
  point reaches the client crypto) and the field-name rule live in
  `npm run test:private-crypto-guard`, whose own header lists what it cannot see
  (a secret sent under an innocuous name, a shape built in a variable).
- **A reply the browser fails to store is lost if the tab closes** — the server keeps
  nothing by design. The room marks it "Not saved", retries only the save, and
  arms a tab-close prompt.

### 5.4 Recovery, multi-device, lock

- **Recovery key**: generated at enrollment, 128 random bits, displayed once (Base32, dashed
  groups, "write this down"), wraps the Master Key independently of the passphrase. Losing both
  = data gone, and the UI says so at enrollment with a checkbox. This is Apple ADP / Proton /
  Bitwarden behaviour; there is no "support can restore it" and there must not be.
- **Multi-device**: nothing to sync — the passphrase re-derives the KEK anywhere, and the wrapped
  keys come from the server. Device-key enrollment (Signal/Apple style) is unnecessary for a
  passphrase scheme.
- **Lock**: keys live in memory/IndexedDB as non-extractable `CryptoKey`s; a lock timer and
  sign-out drop them. Re-unlock asks for the passphrase (or the passkey).
- **Changing the passphrase**: unwrap MK with the old KEK, re-wrap with the new one, one row.
  Rotating MK or a DEK (after a suspected key exposure): re-wrap DEKs / re-encrypt one chat,
  client-side, as a background job in the browser.

---

## 6. Verifiable inference (Tier 2) — when Char hosts its own model

Only worth doing once a model runs on Char-controlled GPUs. The shape, after Apple/Meta:

1. Serve the model from a **confidential VM** (AMD SEV-SNP or Intel TDX) with **NVIDIA H100/H200
   in CC mode** (Azure NCC H100 v5 is GA; or a managed layer such as Tinfoil / Edgeless
   Contrast). No SSH, no debugger, image built reproducibly from a tagged commit.
2. Publish every production image's measurement to an **append-only transparency log**.
3. The browser performs **remote attestation** (RA-TLS or an attestation document in the
   handshake), checks the measurement against the log, and only then encrypts the per-request
   key to the enclave's HPKE key (**hybrid X25519 + ML-KEM-768**). The request key never exists
   outside the browser and the enclave.
4. Egress from the enclave is a **filtered allow-list** of log lines (errors, token counts).
5. Optional non-targetability: OHTTP relay + anonymous credentials (Apple/Meta); overkill for
   v1 — IP and account are already known for billing.

Everything in §5 stays as is; Tier 2 only replaces the "plaintext in our server's memory"
hop with "plaintext in an enclave our own operators cannot open".

---

## 7. "How can I be sure?" — the verification programme

Guarantees nobody can check are marketing. The products in §2 are believed because of four
things, in this order of weight.

### 7.1 Structural: no server code path can decrypt

- The server holds no key: no env var, no table, no API field (the static guard in §4).
- `decryptString`-style helpers for the `enc:v2:` format exist **only** in client code; a lint
  rule (`no-restricted-imports`) blocks importing the private-chat crypto module from
  `src/app/api/**` and `src/lib/**` server modules.
- The only plaintext the server ever handles is the request-scoped prompt body, and §5.3 makes
  every sink that could persist it branch on `isPrivateChat`.

### 7.2 Empirical: a leak test in CI (`npm run test:private-chat-leak`)

Modelled on `test:db-residue`. The suite boots a server, enrols a user, creates a private chat,
sends a turn whose user message and (fake-inference) reply contain a **unique canary string**,
then asserts the canary is absent from:

1. every column of every table (`pg_dump` as superuser, grep);
2. `llm_task_run.input/output/finalText` and the Langfuse sink (FakePlatform's in-process trace
   list);
3. the captured server stdout and Sentry/GlitchTip payloads (FakeTransport);
4. the admin chat viewer response for that user;
5. the chat export API response and the server-side search index;
6. the outbound inference request's `provider` block contains `zdr: true`.

And asserts the canary **is** present once the browser-side decrypt runs (so the test is not
vacuous). Any new sink that forgets the predicate turns this red.

### 7.3 External: let others verify

- **Open-source the client crypto module and the server's private-chat seam**, with a short
  protocol spec (key hierarchy, formats, KDF params, AAD layout). Proton, Bitwarden, Signal,
  Maple all do this; it is the price of being believed.
- **Independent audit** of that module by a named firm (Cure53, Trail of Bits, NCC Group are
  the ones Proton/Bitwarden/Signal publish) and publish the report.
- **Reproducible build + SRI + strict CSP** for the web client, and publish the hash of each
  deployed client bundle (Meta's Code Verify is the reference: Cloudflare holds the hash, a
  browser extension compares). This is the only mitigation for "the server serves the JS".
- **Bug bounty** scoped to "read a private chat as an admin".
- **A published security model page** in Proton's style: what is encrypted, with what, what the
  server sees and when, what is metadata, what we cannot protect against, and the audit link.

### 7.4 Operational: no privileged access to what remains

- Two-person review required on `src/lib/crypto/**`, the private-chat seam and the inference
  path (Meta: "changes require multiple engineers").
- No prompt logging on the chat path, ever, not even behind a flag — a flag is a door.
- Deploy transparency: `deploy.sh` already tags images by SHA; publish the SHA → users and
  auditors can tie a running build to a reviewed commit.
- Retention statement: usage/billing metadata only; traces redacted; provider ZDR-only.

With 7.1 + 7.2 in place, the truthful sentence is: *"Your private chats are stored encrypted
with a key only you hold. We cannot read them, recover them, or hand them over. While a reply
is being generated, the model and its host see that conversation's text in memory and nothing
is written. We keep only billing metadata."* Tier 2 upgrades the middle sentence to "and the
host is a verified enclave even we cannot open".

---

## 8. Decisions for the owner (each changes the build)

1. **Separate passphrase vs. login password.** Recommendation: separate passphrase + optional
   passkey (PRF) unlock. Using the login password would require moving auth to a Bitwarden-style
   split or SRP and would not cover Discord login.
2. **KDF: PBKDF2 (native, zero deps) vs. Argon2id (`hash-wasm`).** PBKDF2-600k is the OWASP
   minimum and FIPS-acceptable; Argon2id is markedly harder to brute-force offline on GPUs.
   Recommendation: PBKDF2 now with parameters stored per row, so a later upgrade is a re-wrap.
3. **Memory features in private chats: off (Lumo model).** The alternative — client-side
   summaries/embeddings — is a later slice; server-side memory on plaintext is a non-starter.
4. **Images in private chats: none in v1**, or encrypted-at-rest image bytes as a later slice.
   Note the CSAM upload screen (L19) runs on upload bytes server-side; an encrypted upload
   defeats it. E2EE products (WhatsApp, Signal) rely on user reports for this; decide the
   policy explicitly before allowing uploads into private chats.
5. **Provider policy for private turns**: ZDR-only routing (OpenRouter `provider.zdr`), plus
   showing the served provider to the user — or restrict private chats to a Char-hosted model
   once one exists (Tier 2 prerequisite).
6. **Conversion**: private from creation only (recommended), vs. "make this chat private" which
   cannot scrub backups/traces already written. **→ Superseded 2026-11-12 by decision 13
   (§11.8): "Make private" is offered, as copy-then-hard-delete.**

Decisions 7–13, on product behaviour and billing, are in §11.8.

---

## 9. Known limits to state publicly (and never paper over)

- **Web-app trust problem**: any browser E2EE product is one malicious deploy away from
  shipping key-exfiltrating JS. SRI/CSP/reproducible builds/published hashes make it
  *detectable*, not impossible. A native app narrows it; it does not remove it (app stores
  are also a delivery channel).
- **Plaintext exists during inference** (Tier 1) on Char's server and on the model provider.
- **Metadata** is visible: character, timing, counts, model, cost, IP.
- **Forgotten passphrase + lost recovery key = unrecoverable**, by design.
- **Weak passphrases** are the realistic attack on stored ciphertext if the DB leaks; enforce
  a strength meter (zxcvbn-style) and a minimum, and prefer the passkey path.
- **Side channels**: reply length and timing leak a little; token counts are stored for
  billing. Accept and disclose.

---

## 10. Suggested phasing (lazy order)

1. **Phase 0 — "no-plaintext posture" with no crypto yet** (days): add `chat.private`, the ONE
   `isPrivateChat` predicate, dark every sink in §5.3 (traces redacted, memory off, admin viewer
   blind, search excluded, export/publish gated, `zdr: true`), and ship the leak test (§7.2)
   with the canary asserted absent from traces/logs/admin/search. This alone is Lumo's
   inference posture and most of Incognito, and it is testable on day one.
2. **Phase 1 — client-side encryption at rest** (the feature): `user_crypto`, enrollment with
   passphrase + recovery key, per-chat DEK, `enc:v2:` ciphertext in the existing columns,
   client-composed prompt context, client-persisted replies, lock/unlock. Extend the leak test
   to the DB dump. Visual + `/browse` passes including the wrong-passphrase and lost-key paths.
3. **Phase 2 — verifiability**: open-source the module + spec, security-model page, SRI/CSP +
   published bundle hashes, audit, bug bounty.
4. **Phase 3 — Tier 2** when a self-hosted model exists: confidential GPU host, attestation in
   the client, transparency log, hybrid PQ HPKE.

---

## 11. Product behaviour, lifecycle and how it is sold (added 2026-11-12)

_From a monetization discussion, reconciled with §4–§8. Nothing here is built. The publish,
fork and removal behaviour it leans on is taken from the architecture docs, not re-verified
against source — check `community/published-chats.ts` before this becomes a spec. New owner
decisions are collected in §11.8._

### 11.1 How it is sold

- **Home: the Privacy Pack** (`docs/roadmap/monetization/pricing.md` — $5.99/mo add-on, included
  in Premium). Private chats are "extra control", not baseline privacy, so they fit the Pack's
  rule. Pack holders are also the planned mandatory-2FA cohort (`docs/architecture/auth.md` §11).
- **Billing mechanism is an open conflict.** `pricing.md` and `tier-subscription-planning.md`
  assume a Stripe recurring charge. The alternative is a **wallet-debited 30-day pass**: the fee
  is a ledger debit from the prepaid wallet, never a scheduled card charge. Recommended for the
  Pack, for the reasons `paid-characters.md` §5.1 already chose the wallet: Stripe keeps seeing
  only credit top-ups, there is no second dispute surface, and it works on the crypto rail — a
  card subscription cannot honour the Pack's own "pay anonymously with crypto" bullet. Cost:
  lapses are silent, so renewal rate will be lower than card auto-renew.
- **Pass mechanics, if chosen:**
  - Enrol 2FA, then debit; never take the fee for a pass that cannot activate.
  - Payable from **paid balance only**, not promo/welcome credit (farming).
  - Fixed 30-day periods (no 29th–31st problem). One debit per period, idempotent on the ledger
    `(source, ref_id)` key.
  - Renewal checks **available** balance (balance − holds). Short balance → grace (3–7 days),
    daily retry, and a top-up landing during grace renews immediately (crypto confirmations can
    take hours). Renewing in grace continues the period; renewing after a lapse starts a new one.
  - Cancel = stop the next debit; the pass runs to period end, no partial refund.
  - A refund/chargeback clawback that leaves the wallet negative ends the pass at once, no grace.
  - Price change applies at the next renewal with 30 days' email notice.
- **State the memory trade-off where the chat is created.** The plans sell memory; a private
  chat has server memory off (§5.3). A Premium user's private chat does not get long-term
  recall. That is the Incognito trade-off, not a bug, but it must be said before the first turn.
  - **What is and is not lost.** The browser resends the whole history each turn, so inside the
    model's context window a private chat is exactly as coherent as a normal one, and the
    character card is always sent, so personality does not drift. What goes is everything
    *past* the window: the oldest messages drop with no summary standing in for them, and
    nothing recalls them. The user's own pinned text (author's note, client-encrypted per §5.1)
    is the one thing that survives the trim.
  - **Suggested copy:** "Private chats don't use long-term memory. Your character follows the
    recent conversation as usual, but in a very long chat it will stop remembering the
    earliest parts. Use the note field for anything it must never forget."
  - **Say why, in one sentence, then link the privacy page:** "Memory would mean keeping a
    readable copy of your chat on our servers, which is exactly what a private chat doesn't
    do." The reason is the selling point; without it the limit reads as a missing feature.
  - **Show the edge.** A private chat should say when its history has started to be trimmed —
    the user cannot otherwise tell a forgetful model from a full window.
  - **Cost:** with no summary to shrink it, a long private chat sends more input tokens per
    turn than a normal one, up to the window. The user pays that through credits; say so.

### 11.2 When the Pack is not active

The server cannot read a private chat but it owns inference and writes, so it can enforce this:

| Action on a private chat | Lapsed |
|---|---|
| Read (fetch ciphertext, decrypt in the browser) | **Always** |
| Export (client-side), delete | **Always** |
| New turn, regenerate, swipe, edit a message | Refused — "Renew to continue" |
| Create a new private chat | Refused |
| Publish a copy (§11.3) | Allowed — it leaves the protected state by the user's own act |
| "Copy into a normal chat" (client decrypts, uploads plaintext as a NEW chat) | Allowed, explicit, one-way; the private original stays |

- **Stored protection never lapses.** `user_crypto` and the ciphertext are untouched by billing
  state. The Pack buys creating and continuing, not the protection of what is already written.
- **Never downgrade automatically, never delete on lapse, never block reading.**
- A turn that started before the lapse may persist its reply.
- Renewing restores everything at once; nothing is re-activated per chat.
- Mandatory 2FA stays on after a lapse — the account still holds private chats.

### 11.3 Crossing the private/public line

**Rule: a chat is private or public, never both; crossing is an explicit client-side act that
creates a separate copy.**

| Scenario | Behaviour |
|---|---|
| Publish / share a private chat | §5.3: client decrypts, "this will be public" confirm, the plaintext copy goes through `publish_screen` like any other. The original stays private. |
| Make an already-published chat private | One "Make private" action: encrypted copy, then unpublish and delete the original (see below). The modal says plainly that what people already read or forked is not affected. |
| Other users' forks of the published chat | Theirs; unaffected. |
| Branch / fork of a private chat by its owner | Private, with its own wrapped DEK. |
| Import | Into a private chat only via client-side encryption (§5.3). |
| Images | §8 decision 4: none in v1. To evaluate later: generated bytes pass through the server anyway, so "screen in memory, then store client-encrypted" may keep `image_screen` and the CSAM screen intact — that policy is decided before any build. |
| Private chat with a public character | Fine. `chat.lineage_id` is plaintext metadata (§5.1), so *which* character is visible to the server; nothing from the chat reaches the character's page beyond aggregate counts. |
| Remix, character edits, republishing a character | Unaffected — they copy or version a card, never a chat. |
| Paid character whose unlock is revoked (`paid-characters.md`) | The private chat goes read-only, same as §11.2. |
| Character deleted or taken down | Behaves exactly as a normal chat does today. |

**Copying an existing chat into a private one — what happens to its memory.** Most chats a
user wants to protect already have a summary, extracted entities and vector rows. A chat is
never converted in place (§5.1), so:

- **The copy gets the transcript, encrypted, and no live memory.** Nothing is summarised,
  extracted or embedded for it from then on.
- **The memory it had is carried over once, frozen.** The browser reads the original's
  current summary and extracted facts (the user's own data), encrypts them, and stores them in
  the copy as a "story so far" note that is sent every turn like the author's note. It is a
  snapshot: it never updates, and the user can edit or clear it. This is what stops a long
  chat from losing its past the moment it becomes private.
- **The original is deleted as part of going private (owner decision, 2026-11-12).** A user
  converting for privacy wants the readable chat gone, so "Make private" is one action:
  encrypt the copy → confirm it is stored → unpublish if it was public → **hard-delete** the
  original (messages, swipes, summary, entities, scene state, memory jobs, vectors). If a
  step after the copy fails, the original is kept and the UI says so, with a retry — never a
  silent half-state.
  - **This needs a door that does not exist.** `deleteChat` (`src/lib/chat/chats.ts`) is a
    SOFT delete: it adds the id to the `chat_deleted` registry and keeps the row and every
    message on the server (`chat-trash.ts`: "the data is retained server-side"). Routing
    "Make private" through it would leave the readable chat in the database and make the
    modal's second line false. The per-chat hard delete is new work, modelled on the
    per-user purge in `auth/account-erasure.ts`, and as a new destructive path it calls
    `assertNotHeld` (CLAUDE.md hygiene rule 8). Verified 2026-11-12.
- **A confirmation modal comes first** (`ui/confirm-dialog`), and it states three things:
  1. *Memory stops.* "This chat will no longer build long-term memory. What it remembers so
     far is kept as a note you can edit; it won't update." (Drop the second sentence if the
     frozen snapshot above is not built.)
  2. *The readable version is deleted.* "The current version of this chat is removed from our
     servers. Backups made before today keep it until they expire."
  3. *Only when the chat is published:* "This chat will be unpublished. Anything people have
     already read, and any copies they forked, are not affected."
- **Images made in the original chat cannot come along** (no images in private chats, §8
  decision 4) **and are not deleted with it**: `generated_image.chat_id` is `ON DELETE SET
  NULL` (migration 0096), so they stay in My images, unencrypted, detached. The modal gets a
  fourth line when the chat has images — "N images from this chat stay in My images and are
  not encrypted" — with a "delete them too" option.
- **Deleting the original is not retroactive secrecy.** Backups and traces written before
  the copy keep the old text until they age out. Say "protected from now on".
- **Cross-chat memory** (planned, Premium): what the original already contributed stays
  until the original is deleted; the private copy never contributes.

**Not covered, and the privacy page must say so:** the character card, persona and lorebook a
private chat uses are ordinary plaintext rows. An admin can read an unpublished character's
definition even though the chat with it is ciphertext.

### 11.4 Emails and notifications

| Event | Email | In-app |
|---|---|---|
| Private chats enabled (passphrase enrolled) | Yes — repeats "we cannot recover your passphrase" | Yes |
| Passphrase changed (incl. a reset via the recovery key — the server sees only the re-wrap write, not which secret unlocked it) | Security email | Yes |
| Pass activated / renewed | Receipt | Quiet |
| Balance will not cover the renewal (3 days before) | Yes | Banner |
| Renewal failed, grace started / grace ends tomorrow | Yes | Banner in private chats |
| Lapsed | Yes | Renew button replaces the composer |
| Cancelled, price change | Yes | Yes |

- **No content, ever** — no chat text, no thumbnails, and **no character name**: titles are
  ciphertext, but the character is plaintext metadata and names the conversation just as well.
- Inbox notifications refer only to public copies.
- The existing low-balance email (`billing/notify.ts`) and the renewal warning must not both
  fire the same day.
- Reminders can be switched off; receipts and security emails cannot.
- The billing page shows the next renewal date and whether the current balance covers it.

### 11.5 Account events

- **Login password reset:** no effect on private chats (separate passphrase, §4).
- **Lost passphrase:** recovery key; both lost = gone (§5.4). No exception for paying users.
- **Lost 2FA device:** account recovery restores the *login* only. Whoever gets through it —
  owner or attacker — still holds ciphertext without the passphrase. This is why the passphrase
  must stay separate from the login.
- **Lock:** the Pack's "hide & PIN-lock" and the §5.4 lock timer are one mechanism for private
  chats — the passphrase/passkey unlock. Do not build a second PIN beside it.
- **Account deletion:** ciphertext and `user_crypto` go with the cascade; the remaining pass
  period is not refunded.
- **Ban:** private chats go with the account; a legal hold keeps ciphertext + metadata (§5.3).
- **Support:** nobody can look at a private chat. Support asks the user for a client-side export.

### 11.6 Edge cases

- **Wallet empty mid-period:** the pass is active but generation is not. The message says "out
  of credit", never "expired".
- **BYOK private chats:** the provider is the user's; `zdr` routing cannot be enforced. Disclose.
- **Private text is not screened** (only publishing is). The ToS states which automated checks
  still run on what passes through the server.
- **Achievements, moments, analytics:** metadata only, as today.
- **Evals, `prompt:ab`, benchmarks:** private turns never enter them — guaranteed by the
  redacted traces (§5.3), and the leak test (§7.2) should assert it.

### 11.7 Business and legal

- Purchase copy carries the §7.4 sentence, the lapse behaviour (§11.2) and "a lost passphrase
  is unrecoverable".
- Whether sales tax attaches at the top-up or at the pass debit is an accountant question.
- No free trial (farming). A pass refund goes back to the wallet, not the card.
- Watch: activation rate, renewal rate, return-after-lapse rate, share of lapses caused by an
  empty wallet.

### 11.8 Owner decisions added by this section

7. **Billing:** wallet-debited 30-day pass (recommended) vs. Stripe recurring as `pricing.md`
   assumes. Decide for the Pack even if the memory plans stay on Stripe.
8. **Placement and price:** inside the Privacy Pack at its $5.99 (recommended) vs. a separate SKU.
9. **Lapse behaviour:** read-only (recommended) vs. full lock.
10. **"Copy into a normal chat" for lapsed users:** offer it (recommended — keeps them active
    and spending credits) vs. withhold it to push renewal.
11. **Grace length:** 3–7 days.
12. **How many private chats a pass allows:** unlimited (recommended). A private chat costs
    less to serve than a normal one (ciphertext storage only; no summariser, extraction or
    embeddings), and every turn is already paid from credits. A count cap would make users
    delete chats they value to make room. Keep only an unadvertised abuse ceiling (order of
    1,000 chats per user). If the pass is priced above the Pack's $5.99, the difference
    should be included usage, not a higher chat count.
13. **DECIDED 2026-11-12 — converting an existing chat deletes the readable original**,
    behind a modal that states the memory loss and, for a published chat, that existing reads
    and forks are unaffected (§11.3). This supersedes decision 6's "private from creation
    only" as the user-facing rule; under the hood it is still copy-then-delete, never an
    in-place conversion. Still open: whether the frozen "story so far" snapshot is built, and
    what happens to the original chat's images.

### 11.9 Gaps found on audit (2026-11-12)

Checked against source where marked; the rest are open.

1. **Soft delete** — fixed in §11.3 above. The largest finding: the promise to remove the
   readable chat rests on a hard-delete path nobody has written.
2. **"Backups keep it until they expire" has no number behind it.** Trace bodies do age out:
   `RAW_BODY_RETENTION_DAYS = 30` (`prompts/run-lifecycle.ts`), with the Langfuse prune on the
   same window. Backups do not, on the evidence in `docs/operations/backups.md`: local
   pruning is a manual "occasionally" one-liner, and the offsite retention is whatever the
   host crontab says. Read the real policy off the host and put the number in the modal, or
   say "backups" without "expire".
3. **Which phase can be sold.** §10's Phase 0 keeps plaintext in the database with the sinks
   dark. It cannot carry the §7.4 sentence or the word "encrypted". Everything in §11 —
   passphrase, client-side copy, "we cannot read" — is Phase 1. Phase 0 is internal posture,
   not a product.
4. **The Pack promises signup with no email; §11.4 is a table of emails.** Not a problem
   today: every account has an address — email/password signups, and Discord logins too
   (`auth.ts` requests the `identify email` scopes and Discord returns a verified email).
   It becomes one only if the Pack's planned "sign up with no email" bullet (`pricing.md`)
   is built: for those accounts every row falls back to in-app only, and the renewal warning
   has to be a banner the user actually meets.
5. **One entitlement predicate.** The Pack is also "included in Premium". "Pack active"
   must mean *pass active OR Premium active*, in one function, or a Premium user's private
   chats go read-only when a pass they never bought "lapses".
6. **Auto-renew on top-up is grace-only.** In grace a top-up renews at once and the top-up
   sheet says so ("$5.99 of this renews Private"). After a lapse a top-up never renews by
   itself — the user presses Renew.
7. **Withdrawal-right consent.** `paid-characters.md` §6.1 (EU/UK 14-day right, express
   consent to immediate performance) applies to a pass debit as much as to an unlock.
   Not legal advice; same lawyer pass.
8. **Request-body ceiling.** §5.2 has the browser resend the whole history every turn. The
   platform truncates bodies past `experimental.proxyClientMaxBodySize` (CLAUDE.md,
   Deployment). A long private chat must be trimmed **by the client** to the model's budget
   before sending — which also means the client, not the server, knows when trimming began
   (§11.1 "show the edge").
9. **Where the frozen snapshot lives.** `chat.summary` as client-written ciphertext — §5.1
   already lists the column as unused for private chats, so no new column. Unverified:
   whether an API exposes the original's summary and extracted facts to the browser.
10. **What "the transcript" includes.** Swipes, hidden messages and the chat's branches are
    unspecified. Recommended: the active branch with its swipes; other branches are named in
    the modal as deleted. The copy is a new chat, so the old URL stops working.
11. **Four secrets.** Login password, 2FA, passphrase, recovery key. 2FA guards the account
    (wallet, deleting ciphertext); the passphrase guards the content. Decide whether mandatory
    2FA is still worth the friction once the passphrase exists, or stays recommended.

---

## Sources

- Apple, *Private Cloud Compute: A new frontier for AI privacy in the cloud* —
  https://security.apple.com/blog/private-cloud-compute/ (the five requirements, attestation
  before key release, transparency log)
- Meta, *Building Private Processing for AI tools on WhatsApp* —
  https://engineering.fb.com/2025/04/29/security/whatsapp-private-processing-ai-tools/ ; whitepaper
  (V2, 2026-03-16) — https://ai.meta.com/static-resource/private-processing-technical-whitepaper
- Proton, *Lumo security model* — https://proton.me/blog/lumo-security-model (zero-access history,
  U2L inference, "forgets the request as soon as the response is generated"); *Lumo: getting
  started* — https://proton.me/support/lumo-getting-started
- Signal, *Signal Protocol and Post-Quantum Ratchets (SPQR)* — https://signal.org/blog/spqr/
- OWASP, *Password Storage Cheat Sheet* —
  https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html (Argon2id
  m=19 MiB/t=2/p=1 minimum; PBKDF2-HMAC-SHA256 ≥ 600 000; scrypt N=2¹⁷)
- OpenRouter, *Zero Data Retention* — https://openrouter.ai/docs/guides/features/zdr ;
  *Provider logging policies* — https://openrouter.ai/docs/guides/privacy/provider-logging
- Meta/Cloudflare *Code Verify* (published JS hash + browser extension) — coverage:
  https://www.ghacks.net/?p=177464
- Maple AI / OpenSecret (enclave inference, open-source client + server) —
  https://discuss.privacyguides.net/t/privacy-using-maple-ai/34503 ; Venice × NEAR AI verifiable
  mode — https://www.raptorgroup.com/news/venice-is-now-verifiably-private-with-near-ai
- Confidential GPU landscape (Azure H100 CVMs GA, GCP preview, AWS CPU-only enclaves) —
  https://www.buildmvpfast.com/blog/confidential-inference-gpu-tee-founders-guide-2026
- Standards: NIST SP 800-38D (GCM), NIST SP 800-132 (PBKDF2), RFC 9106 (Argon2), RFC 5869
  (HKDF), RFC 8439 (ChaCha20-Poly1305), RFC 3394 (AES key wrap), FIPS 203 (ML-KEM), RFC 9180
  (HPKE), W3C WebAuthn PRF extension.
