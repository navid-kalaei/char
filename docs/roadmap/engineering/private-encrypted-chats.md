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
  private chat", client-side).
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
   cannot scrub backups/traces already written.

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
