# SillyTavern Decoupling & Character Storage Efficiency

> **Status:** DONE — SillyTavern fully decoupled and removed (Phases 0–6).
> Native is the only path; grep gate is 0; the ST service/env/modules/vendored
> tree are deleted. See `docs/archive/sillytavern-decoupling/decouple-phase-0-baseline.md` for the per-phase log
> and the operator cutover note. The analysis below is retained for history.
> **Date:** 2026-06-09 (original analysis)
> **Author:** Investigation with Claude Code (Opus 4.8)
>
> This document captures (1) how heavily char depends on SillyTavern ("ST"),
> (2) how hard it would be to decouple, (3) whether the Vercel AI SDK helps,
> and (4) the concrete storage inefficiency in the character/publish model that
> ultimately motivates removing ST from the character path. It records both the
> findings and the reasoning chain that led to the conclusion, so the decision
> is auditable later.

> **⚠️ Currency note — re-verified against `main` @ `bb3252475` on 2026-06-21.**
> The character-storage analysis (§4) and the overall phasing are unchanged and
> still correct. **But the inference architecture changed substantially *after*
> the original 06-09 authoring**: the prepaid wallet + metered managed inference
> (06-13) and the **Char managed catalog with per-credential ST accounts and
> multi-backend failover** (06-16), plus catalog hot-reload and ST health probes
> (06-19), all landed later. Sections that describe inference as "BYOK → one ST
> generate call" (originally §3, roadmap slice #5, secrets migration §5b) have
> been updated below to reflect the **two** credential paths now in play. Counts
> were re-measured: **19 distinct ST API endpoints across 22 files** (was "~17 /
> ~14"). Claims are pinned to function/module names rather than line numbers,
> which drift.

> **⚠️ Revision — 2026-06-23: reframed around the operator's two hard constraints.**
> The owner has stated the decision criteria explicitly, and this revision rewrites
> the migration strategy and adds a parity contract to match them:
>
> 1. **Data loss during migration is acceptable.** Users may re-enter BYOK keys,
>    re-import their own characters, and let vector memory rebuild. This *removes*
>    the most expensive part of the original plan (per-user lossless secret/character
>    extraction) and permits a **clean cutover**. See the rewritten §5b.
> 2. **Post-migration feature parity is NOT negotiable.** From the user's seat the
>    app must do *everything it does today* — same chat quality, same actions, same
>    knobs. The new **§3b "Feature-parity & chat-quality contract"** enumerates every
>    user-facing capability and its verification, and **§4a "Edge cases & silent-
>    regression risks"** catalogs the non-obvious behaviors that break quietly.
>
> Two ST touchpoints were also added to the inventory that the original analysis
> missed: **card moderation** (`/api/openai/classify-moderation`, `src/lib/card-moderation.ts`)
> and **bulk card import** (`/api/content/import` for zip/charx/yaml, `src/lib/import.ts`).
> Stale cross-references were reconciled: **swipes, continue, hide-from-prompt, and
> real per-model tokenizers have all since shipped and are char-native** — where
> `ST-DIVERGENCE.md` / `ST-FEATURE-GAPS.md` mark them absent, those docs are out of date.

---

## TL;DR

- char is **tightly coupled** to ST as a backend engine, but the coupling is
  **clean at the HTTP layer** and concentrated in a small set of capabilities:
  **inference, secrets, vector embeddings, character storage, and (redundant)
  multi-user isolation.**
- A full decouple is a **~2–4 week, low-risk, phased refactor** — not a rewrite.
  The intelligence layer (prompt composition, lorebooks, tokenization, chat
  storage) is **already char-native**.
- The **Vercel AI SDK** meaningfully de-risks and shortens the *inference* and
  *embedding-generation* slices. It does **not** help with storage/secrets/
  isolation (pure plumbing), and its headline "Generative UI" feature is **not
  applicable** to char's roleplay-chat UI.
- The **decisive reason to act** is not architectural tidiness — it's a concrete,
  scaling **storage inefficiency**: the "copy-not-flag" character model clones a
  full PNG + metadata into every user's ST account when they chat a public
  character. 1,000 users on one ~200 KB character = **~200 MB of duplicate PNGs**.
- **Recommendation:** Two phases.
  1. **Phase 1 (days, inside ST):** stop cloning public characters on chat-start;
     resolve them shared-read from the library account; clone copy-on-write only
     on edit/fork. Kills ~99% of the duplication immediately.
  2. **Phase 2 (the elimination):** move character storage to a char-owned,
     content-addressed store (hash-deduped avatars + single metadata record +
     pointer ownership). This is the slice of decoupling that pays for itself.
     The rest of ST (inference, secrets, vectors) can follow opportunistically.
- **What you will NOT lose (the parity contract, §3b):** every chat-quality behavior
  and user-facing feature survives, because **the intelligence layer was never in ST.**
  Prompt composition, the lorebook engine, macros/templating, summary-replaces-history,
  the continuity reminder, RRF vector recall *logic*, reply cleanup (stop strings /
  truncation / anti-repetition), real per-model tokenizers, and every chat action
  (swipes, continue, regenerate, edit, delete-from-here, hide, greeting cycling,
  per-chat author's note, personas, connection profiles / in-chat model switching) are
  **already char-native code.** ST only supplies four backend *services*: the innermost
  `generate` HTTP call, embedding generation, character/avatar/secret storage, and card
  moderation. Decoupling re-points those services; it does not touch the code that
  determines how a chat *feels*.
- **What you may lose (acceptable, by the owner's call):** transient *data*, not
  features — stored BYOK keys (users re-enter), users' privately-imported character
  files (users re-import; public Discover cards are re-published by admin from source),
  and the existing vector index (auto-rebuilds lazily on the next turn). A clean cutover
  is therefore on the table; see §5b.

---

## 1. How heavily does char depend on ST?

ST runs as a **separate, internal-only container** (`http://st:9779`, never
publicly exposed; `docker-compose.prod.yml`). char depends on it the way an app
depends on a database. There is **no local inference in char itself**.

### Capabilities delegated to ST

| Capability | ST endpoint(s) | Dependency |
|---|---|---|
| **BYOK LLM inference** (chat + summarize) | `/api/backends/chat-completions/generate` | Critical |
| **Managed LLM inference** (Char catalog; *added 06-16*) | `/api/backends/chat-completions/generate` as `char-cred-*` accounts | Critical |
| **API key / secrets storage** (user BYOK keys **+ char's own managed keys**) | `/api/secrets/{read,write,delete}` | Critical |
| **Character library + avatars** | `/api/characters/*`, `/characters/{id}.png` | Critical |
| **Import by URL** (chub/janitor card links) | `/api/content/importURL` | Moderate |
| **Import card files** (zip / charx / yaml) | `/api/content/import` (ST parses the archive) | Moderate |
| **Card moderation** (text classify on import/create) | `/api/openai/classify-moderation` | Moderate |
| **Vector embeddings** | `/api/vector/{insert,query,purge}` | Critical |
| **Model listing** | `/api/backends/chat-completions/status` | Critical |
| **Catalog health probes** (*added 06-19*) | `/api/backends/chat-completions/generate` (1-token, per backend) | Moderate |
| **Multi-user + per-credential account provisioning** | `/api/users/{get,create,disable,enable,login}` | Moderate (redundant for users; load-bearing for managed creds) |

All ST calls funnel through one client module: `src/lib/st.ts` (sessions, CSRF,
per-user login) plus `src/lib/auth/st-provision.ts` (per-user account
provisioning, HMAC-derived passwords) and `src/lib/billing/managed.ts`
(per-credential `char-cred-*` accounts for managed inference). **19 distinct ST
API endpoints (+ `/csrf-token` + `/api/users/login`) across 22 files** (measured
@ `bb3252475`; the original "~17 / ~14" predated the billing subsystem). The
22 call-site files: `st.ts`, `auth/st-provision.ts`, `auth/account-cleanup.ts`,
`characters.ts`, `connection.ts`, `summariser.ts`, `vector-memory.ts`,
`import.ts`, `public-library.ts`, `card-moderation.ts`, `billing/managed.ts`,
`billing/char-health.ts`, `billing/fake-inference.ts`, and the
`api/{chat,connection/*,admin/users,avatar}` routes.

### Capabilities char already owns natively (no ST dependency)

- **Prompt composition** — `src/lib/prompt-composer.ts` (full ST-parity assembly)
- **Chat persistence** — `src/lib/chats.ts` (its own JSON files under
  `data/users/<userId>/chats/`)
- **Lorebook / world-info engine** — `src/lib/lorebooks.ts`
- **Tokenization** — `src/lib/tokenizer.ts` (real per-model tokenizers)
- **Auth & sessions** — Better Auth + Postgres; ST touched only for provisioning

**Key observation:** char deliberately reimplemented the *intelligence* layer
(see `docs/archive/sillytavern-decoupling/st-divergence.md`, `docs/roadmap/sillytavern-parity/st-parity-plan.md`) because it wanted control
ST wouldn't give. ST's remaining role is shrinking toward "a provider proxy + a
folder of PNGs + a secret store."

---

## 2. How hard is it to decouple?

**Verdict: moderately easy — a well-scoped, low-risk, phased refactor.** The HTTP
surface is small and well-defined, and the stateful pieces (except characters)
already live char-side.

### Roadmap (easiest → hardest)

| # | Capability | ST today | Replacement | Effort | Risk |
|---|---|---|---|---|---|
| 1 | Session/CSRF | `/csrf-token` handshake per call | Delete — Better Auth owns sessions | ~1 day | None |
| 2 | Multi-user isolation | Redundant per-user ST accounts | Remove — char's `data/users/<id>/` + Better Auth is the real boundary | ~1 day | None |
| 3 | API keys/secrets (BYOK **+ managed**) | `/api/secrets/*` encrypted store | Postgres rows or per-user `secrets.json`; managed keys read from `char-models.yaml` directly | 2–3 days | Minimal — but must cover **both** credential paths |
| 4 | Characters | `/api/characters/*`, avatars in ST | char-owned content-addressed store | 2–3 days | One-time migration |
| 4b | Import-by-URL | `/api/content/importURL` (ST fetches + parses the remote card) | char-side server fetch + PNG/JSON card parse | ~1 day | SSRF guard on user-supplied URL |
| 5 | Chat inference (BYOK **+ managed catalog + failover + wallet**) | `/api/backends/chat-completions/generate` (BYOK as user; managed as `char-cred-*`) | Direct provider calls (ideally via AI SDK); replicate failover chain + wallet reserve/settle natively | **5–7 days** (was 3–4; re-scoped — see §3) | Per-provider shapes; **preserve failover + wallet + health probes** |
| 6 | Vector memory | `/api/vector/*` (ST hosts embeddings) | Local Xenova *or* embedding API + pgvector/sqlite-vec | 4–5 days | Vector store choice; reindex on model switch |

**Total: ~15–22 days serial, much of it parallelizable.** (Up from the original
"~12–18" — the inference slice grew once managed catalog inference landed.)

### Why it's not harder

1. **Inference is the critical path and is mostly done — *for the payload/SSE
   layer.*** char already builds an essentially OpenAI-compatible payload
   (`src/lib/connection.ts`) and already handles multi-format SSE streaming
   (`extractDeltaText` tolerates `delta.content` / `message.content` / `text`).
   ST is acting as a *provider router*; you inline that routing. **Caveat (post
   06-16):** the *orchestration* around that payload is no longer trivial — the
   managed catalog adds a multi-backend failover loop and a prepaid-wallet
   reserve/settle wrapper (both already char-owned in `api/chat/route.ts`, so
   they carry over — but they must be preserved, not deleted, when the ST hop is
   removed). See the new managed-inference subsection in §3.
2. **Everything stateful except characters already lives char-side.** Chats,
   settings, personas, lorebooks are char JSON files today.
3. **ST's security layer is redundant, not load-bearing.** char's filesystem +
   Better Auth session isolation is already complete; userId comes from a
   verified session, never client input, and path-traversal is guarded.

### Load-bearing gotchas to preserve

- **Reverse proxy / custom endpoints** (`reverse_proxy` + `proxy_password`) —
  self-hosters (vLLM/Ollama/proxied ST) depend on this; the replacement must keep it.
- **Per-provider request shapes** — Claude's `/v1/messages` (`max_tokens`,
  `stop_sequences`) and Azure's URL/`api-version` differ from OpenAI.
- **Vector model switching** — changing embedding source orphans old vectors;
  need reindex-on-change or model-versioned vectors.

### Vector memory — verified status (decoupling item #6)

This slice was double-checked because "wired" ≠ "running." **Verdict: it is
genuinely ON by default and exercised on every chat turn — not dead code.** This
makes #6 the only decoupling slice that introduces a genuinely *new* component
(embedder + vector store) rather than just re-pointing an HTTP call.

Evidence (point-in-time; line numbers may drift, structure is solid):

- **On by default, no user toggle.** `src/lib/settings.ts` →
  `vectorMemoryEnabled: true`; `vectorMemorySource: process.env.ST_VECTOR_SOURCE
  ?? "transformers"`. No per-user UI control disables it.
- **Invoked every turn** in `src/app/api/chat/route.ts`, all gated behind
  `if (settings.vectorMemoryEnabled)`:
  - `insertMessages` — embeds messages aging out of the protect window; then
    `setVectorIndexed()` records progress via `vectorIndexedThrough` on the chat.
  - `queryMemory` ×2 + `fuseByRRF` — the dual-query RRF recall.
  - Recalled items injected into the prompt under *"Relevant earlier moments
    (recalled from this conversation)"* (`src/lib/prompt-composer.ts`).
  - `purgeChat` fires on clear / truncate / swipe / edit / delete
    (`src/app/api/chat-sessions/[chatId]/route.ts`).
- **Really hits ST's local embedder.** ST's `/api/vector/*` endpoints have no
  feature gate and default `source` to `transformers`. The embedding model runs
  **in-process in ST** via sillytavern-transformers (ONNX/WASM), auto-downloaded
  on first use — no API key, no external call.
- **Embedding model in practice ≠ the char comment.** The shipped ST config
  (`st/config.docker.yaml`) overrides the model:
  `extensions.models.embedding: Cohee/jina-embeddings-v2-base-en`. So embeddings
  use **jina-v2-base-en**, not the `Xenova/all-mpnet-base-v2` named in
  `vector-memory.ts`'s header comment.
- **No dedicated vector DB today.** ST's vectors endpoint is backed by **vectra**
  — an embedded, file-based store (vectors persisted as JSON on ST's disk),
  scoped one collection per chat id. This is the same "per-user/per-chat files in
  ST's data dir" pattern as the character problem, and shares its scaling limits.

**Decoupling consequence:** removing ST here means replacing *two* things — the
embedder (jina-v2 → Xenova in-process, or an embeddings API via the AI SDK's
`embedMany()`) **and** the vectra file store (→ `pgvector` on the existing
Postgres, or `sqlite-vec`). char's retrieval logic (`fuseByRRF`, dual-query
recall, `stableHash`) is already char-owned and carries over unchanged. Moving to
pgvector is an *upgrade*, not a like-for-like swap, since vectra doesn't index or
scale like a real vector store.

---

## 3. Inference today: two credential paths, not one

> **Added 2026-06-21.** The original doc described inference as a single BYOK
> path. Since 06-13/06-16 there are **two** paths through the same ST `generate`
> endpoint, and the managed one wraps that call in orchestration that must be
> preserved when ST is removed. This subsection documents the current reality
> before the (unchanged) AI-SDK analysis that follows.

A chat turn is **managed** iff the user picked the `"char"` provider *and* the
chosen branded model resolves in the admin catalog; otherwise it's **BYOK**
(`src/app/api/chat/route.ts`).

**BYOK path (original).** User's own provider + model + key. The key lives in
*their* ST account's secret store (`/api/secrets/write`). The turn calls
`/api/backends/chat-completions/generate` **as that user** (`stForCurrentUser`);
ST resolves the key and routes upstream. No wallet, no failover.

**Managed path (`src/lib/billing/`, added 06-16).** The user spends a prepaid
µUSD wallet against char's *own* provider keys:

- **Per-credential ST accounts.** Each named credential in `char-models.yaml`
  maps to a dedicated ST account `char-cred-<name>` (`managed.ts` →
  `stForCredential` / `provisionCredential`), and char writes *its own* key into
  that account's ST secret store. So **ST now holds two classes of secrets**:
  per-user BYOK keys *and* char's managed keys.
- **Catalog resolution + multi-backend failover.** A branded model resolves to
  an ordered list of backends (real provider + model + credential ref). The chat
  route tries them in priority order, **failing over before any byte streams** on
  infra/auth/rate-limit status (`408 / 429 / 401 / 403`); a non-failover status
  fails fast to avoid burning paid attempts. Mid-stream failures can't fail over.
- **Wallet reserve/settle.** A **pre-flight reserve gate** holds the ceiling
  (prompt + max-completion at the branded price) against the wallet via
  `reserveForTurn`; the stream finishes; `settleTurn` reconciles to actual tokens
  and releases the unused hold. Summaries debit too (idempotent, not gated). This
  is the over-spend defense — it must survive the migration intact.
- **Catalog hot-reload + health probes (06-19).** `char-models.yaml` reloads on
  mtime change; `billing/char-health.ts` probes each backend down the **real**
  managed path (`stForCredential` + a 1-token `generate`) so a green check means
  the actual route works. Both are extra ST coupling that didn't exist at 06-09.

**Decoupling consequence.** Slice #5 is no longer "inline one provider router."
It is: (a) move BYOK keys *and* managed keys off ST secrets — managed keys can be
read straight from `char-models.yaml` instead of round-tripping through a
`char-cred-*` ST account; (b) keep the failover loop and wallet reserve/settle
(already char-owned in `route.ts` — re-point their inner `generate` call at the
provider directly / the AI SDK, don't rewrite the orchestration); (c) replace the
ST-based health probe with a direct one. The good news: the orchestration is
*already on char's side of the wire* — only the innermost HTTP hop is ST's.

## 3a. Does the Vercel AI SDK help?

**For inference and embedding-generation: clear yes. For everything else: no.**

| Decoupling pain point | AI SDK answer |
|---|---|
| Per-provider request shapes (OpenAI vs Claude vs Azure) | One `streamText({ model, messages, ... })`; differences abstracted |
| Multi-format SSE parsing (`extractDeltaText`) | SDK normalizes streaming; consume a unified `textStream` |
| Provider routing/multiplexing (what ST does) | `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/mistral`, `@openrouter/ai-sdk-provider`, `workers-ai-provider`, Ollama, etc. |
| **Reverse proxy / custom endpoints** | `createOpenAICompatible({ baseURL })` + `baseURL`/`headers` on official providers |
| Embedding generation (vector slice) | `embed()` / `embedMany()` across OpenAI/Mistral/Cohere/Google |

**Net effect:** the AI SDK *is* essentially the `src/lib/inference.ts` router we'd
otherwise hand-roll, and it's **lower-risk than the current hand-rolled SSE
parsing** — a quality win, not just a cleanliness win. It replaces the
*payload/SSE/provider-routing* layer; it does **not** touch the failover loop or
wallet reserve/settle (§3), which stay char-owned regardless. With the AI SDK the
inference slice drops from ~5–7 days to ~4–5 (the failover/wallet orchestration is
the irreducible part); full decouple from ~15–22 days to ~13–18.

### Behaviour to preserve when swapping in the AI SDK

The current chat route does more than relay tokens — porting it naively will
regress two behaviours that are easy to miss because they live *after* the happy
path:

- **Drain-to-persist after client disconnect.** `src/app/api/chat/route.ts`
  keeps reading the upstream model stream even once the browser disconnects
  (`clientGone`), so the *full* assistant turn is still saved to the chat file.
  With `streamText`, do not tie the upstream read to the HTTP response lifetime;
  consume the whole `textStream` (or use `onFinish`/`consumeStream`) and persist
  there, independent of whether the client is still connected.
- **Error classification, not pass-through.** The route never forwards raw
  upstream errors (they name internal hosts, request IDs, echoed headers).
  `logUpstreamError` + `classifyUpstreamError` map status → friendly code
  server-side. The AI SDK surfaces provider errors differently (thrown
  `APICallError` / `onError`), so the classification layer must be re-wired onto
  the SDK's error channel, not deleted.

### Where it does *not* help

- **Vector storage** — AI SDK does embedding *generation only* (explicitly no
  vector store). You still need pgvector/sqlite-vec, and char's RRF fusion stays
  char-owned.
- **Secrets / characters / multi-user / session** — pure plumbing; AI SDK is
  silent here.
- **Generative UI** (the linked feature) — streams React components from LLM
  *tool calls* (e.g. "render a weather widget"). char streams plain assistant
  text into existing chat components; the model doesn't emit UI. **Not applicable.**

### Multi-tenant caveat

ST gives a self-service, bring-your-own-key, per-user, runtime-selectable
provider/model/proxy model. The AI SDK supports all of it, but you instantiate
providers **dynamically per request** from the user's stored connection settings
(`createOpenAI({ apiKey: userKey, baseURL: userProxy })`) rather than statically.
char's `connection.ts` already carries `source` / `model` / `reverseProxy` /
`proxyPassword`, so the mapping is clean.

---

## 3b. Feature-parity & chat-quality contract (the no-regression bar)

> **Added 2026-06-23.** This is the section that answers the owner's hard
> constraint: *after migration the app must, from the user's seat, do everything it
> does today.* It is a checklist, not prose — each row is a feature, where its logic
> lives **now**, what the decouple must do to it, and **how to prove parity**.

**The load-bearing fact that makes parity cheap:** char already reimplemented the
*intelligence layer* server-side (`docs/archive/sillytavern-decoupling/st-divergence.md`, `ST-PARITY-PLAN.md`).
Everything that decides how a chat reads, remembers, and responds is char-owned
TypeScript. ST is a *service backend* for four things only — inference HTTP,
embedding generation, blob/secret storage, moderation. So parity work is concentrated
in **re-pointing those four services without changing their observable contract**, not
in rebuilding chat behavior.

### A. Features that are 100% char-native today → survive **untouched** (zero parity risk)

These never call ST in their logic; the decouple does not touch them. They are listed
so the contract is explicit that they must still work — verify by regression, but no
code change is expected.

| Feature | Lives in | Decouple impact |
|---|---|---|
| Prompt composition + fixed prompt order | `prompt-composer.ts` `compose()` | none |
| Lorebook / world-info matching (secondary keys, regex, probability, positions, depth, budget) | `lorebooks.ts`, `lorebook-types.ts` | none |
| Macro / `{{char}}`/`{{user}}` templating | `templating.ts` `applyTemplating()` | none |
| Context budget + truncation (oldest-first trim, reserves, safety margin) | `prompt-composer.ts` | none |
| Summary-replaces-history dedup | `chats.ts` `summarisedThrough` + composer | none |
| Continuity reminder (anti-reset nudge) | `prompt-composer.ts` | none |
| Reply cleanup logic (stop-string build, partial-stop shave, user-turn cut, sentence trim, newline collapse) | `response-cleaner.ts` | none — but see §4a on provider `stop` semantics |
| RRF dual-query vector **recall logic** (fuseByRRF, dual window) | `chat/route.ts`, `vector-memory.ts` | logic unchanged; only the embed+store *backend* moves (§3b-C) |
| Real per-model tokenizers (o200k/cl100k/llama3/llama/mistral + fallback) | `tokenizer.ts` | none |
| Swipes / alternatives (`swipes[]`, `swipe_id`) | `chats.ts` `addSwipe/selectSwipe/setSwipes` | none |
| Continue (extend reply in place, `CONTINUE_NUDGE`, FINAL_MARKER join) | `chat/route.ts` | none — preserve nudge wording & marker (§4a) |
| Regenerate, Edit message, Delete-from-here (truncate), Clear chat | `chats.ts` | none — but truncate/edit/clear must still purge vectors (§3b-C) |
| Hide / exclude-from-prompt (greyed, kept in file, out of context+budget+WI+vectors) | `chats.ts` `setMessageHidden`, composer filter | none |
| Greeting + alternate-greeting cycling (seeded as swipes) | `characters.ts`, `chat-sessions/[chatId]` | none — preserve legacy hydration (§4a) |
| Per-chat author's-note override; A/N positions (TOP/INLINE/AT_DEPTH/BOTTOM) | `chats.ts`, `settings.ts`, composer | none |
| Personas (name/description, IN_PROMPT/AFTER_CHAR/AT_DEPTH, per-turn username) | `personas.ts`, `persona-types.ts` | none — persona→lorebook link must carry (§4a) |
| Card prompt fields actually used: PHI/jailbreak, depth_prompt, system-prompt override (when `preferCardPrompts`) | composer | none |
| Connection profiles + in-chat model switcher + recents/favorites | `settings.ts`, connection UI | none — model *listing* source moves (§3b-B) |
| Sampling params (temp/maxTokens/topP/freq/presence) + provider-specific fields (reverse proxy + password, custom endpoint + headers, Azure, Workers AI) | `connection.ts` `connectionFields()` | preserved by AI-SDK provider mapping (§3a) |
| Chat archive/restore/soft-delete, rename | `chat-archive.ts`, `chats.ts` | none (already char-side registries) |
| Admin policy settings + per-user knobs | `settings.ts` `ADMIN_SETTING_KEYS` | none |

### B. Features whose **logic is char-native but inner HTTP hop is ST** → re-point, preserve contract

| Feature | What ST does now | Parity requirement | Proof |
|---|---|---|---|
| **Chat inference (BYOK)** | `stForCurrentUser` → `/generate` as the user | Direct provider call (AI SDK) with user's stored key | identical streamed text for a fixed prompt+seed; SSE delta shapes still tolerated |
| **Chat inference (managed)** | `stForCredential` → `/generate` on `char-cred-*` | Direct provider call using key read from `char-models.yaml`; **keep failover loop + wallet reserve/settle + usage metering** (§3) | wallet debits match today; failover still triggers on 408/429/401/403/5xx; mid-stream failures still terminal |
| **Streaming + drain-to-persist** | upstream SSE relayed; full reply saved even after client disconnect (`clientGone`) | Consume whole `textStream` / `onFinish`; persist independent of HTTP lifetime | kill the browser mid-reply → full assistant turn still in chat file |
| **Error classification** | `classifyUpstreamError` maps status→friendly code; raw never forwarded; ERROR_MARKER channel | Re-wire onto SDK's thrown `APICallError`/`onError`; keep ERROR_MARKER protocol | provider 500 surfaces friendly code, never internal host/req-id |
| **Usage & cost metering** | provider `usage` chunk (OpenRouter `usage.cost`) preferred over estimate; `recordUsage` per message/swipe | Keep `stream_options.include_usage` (or per-provider equiv); fall back to `assembled` estimate | ledger cost matches bill on OpenRouter; per-message export still populated |
| **Summarisation** | `summariseSlice` → `/generate` (non-stream) | Same direct call; managed summaries still debit (idempotent, ungated) | summary still fires past threshold; cost still booked |
| **Model listing / connection test** | `/backends/chat-completions/status` + test `/generate` | Provider model-list endpoint (or static per source) + a direct test call | picker still lists models; "Test" still validates a key |
| **Health probes** | `char-health.ts` 1-token `/generate` via `stForCredential` | Direct 1-token probe per backend | admin dashboard green = real path works |

### C. Features that need a **genuinely new component** (only true new build)

| Feature | ST today | Replacement | Parity requirement |
|---|---|---|---|
| **Vector embed + store** | `/api/vector/*` → in-process embedder (jina-v2-base-en per `st/config.docker.yaml`) + vectra file store | embedder (Xenova in-process **or** AI SDK `embedMany()`) + pgvector/sqlite-vec | recall returns relevant earlier moments at parity; **one embedding model across the whole index** (§4a); reindex-on-model-change |
| **Character + avatar storage** | per-user ST accounts + library account, PNG blobs | char content-addressed store (`avatars/<sha256>.png` + metadata record + pointers) | create/import/edit/archive/delete/publish all still work; avatars still serve; embedded card book + `world` link preserved (§4a) |
| **Secrets** | `/api/secrets/*` (BYOK + managed) | Postgres rows / per-user `secrets.json` (BYOK); managed read straight from YAML | BYOK key save/read/delete + OpenRouter OAuth still work |
| **Card moderation** | `/api/openai/classify-moderation` | direct provider moderation call (or keep a moderation provider) | flagged cards still rejected on import/create at the same gate |
| **Card-file / URL import parsing** | `/api/content/import{,URL}` (ST unpacks zip/charx/yaml + fetches remote) | char-side parser (existing `card-sanitizer.ts` PNG path) + server fetch + SSRF guard | every format that imports today still imports |

### Parity acceptance gate (run before deleting ST)

1. **Prompt-parity tests** (`docs/roadmap/sillytavern-parity/st-parity-plan.md`) — composer output byte-identical
   pre/post (intelligence layer untouched → must not change).
2. **Deterministic suites** — `test:lorebooks`, `test:personas`, `test:connection-picker`,
   `test:billing`, `test:chat-export`, swipes/continue (TEST 10), the
   `LOOB_FAKE_INFERENCE` chat→debit test — all green on the new backend.
3. **Manual chat-quality smoke** — one long RP chat exercising: summary fire, vector
   recall injection, lorebook trigger, swipe + continue + regenerate + edit + hide,
   author's-note depth, persona, model switch mid-chat, client-disconnect persistence,
   forced provider error → friendly message.
4. **Grep gate** — `grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src`
   returns zero before the ST modules/container are removed.

---

## 4. The character storage inefficiency (the real motivator)

This is the concrete, scaling pain that justifies acting — not architectural
tidiness.

### How the "copy-not-flag" model works today

**Storage location.** Characters physically live in **per-user ST data
directories**. Each char user maps to an isolated ST account
(`char-<slug>`, HMAC-derived password; `src/lib/auth/st-provision.ts`). Public
characters live in a dedicated **library account** (`PUBLIC_LIBRARY_USER_ID`;
`src/lib/public-library.ts`).

**Publish (admin).** `src/lib/public-library.ts:155-193`: fetch the admin's card
PNG → import (copy) it into the library account → record a mapping in
`data/<libraryUserId>/published-map.json` (`src/lib/publish-map.ts`). Republish
deletes the prior public copy first. (1 copy in the library.)

**User chats a public character.** `src/app/start/[id]/page.tsx` →
`clonePublicCharacter(userId, id)` (`src/lib/public-library.ts:109-127`): fetch
the public PNG from the library → **import a full copy into the user's own ST
account** → redirect to chat. **This is the duplication.**

**Why the clone exists.** Chats already store only a reference, not card data:

```ts
// src/lib/chats.ts
export interface ChatSession {
  id: string;
  characterId: string;  // avatar filename stem — NOT the card data
  messages: ChatMessage[];
  // ...
}
```

But character resolution — `getCharacter(userId, id)` — looks **only in the
calling user's ST account** (`stForCurrentUser`). So the card *must* physically
exist in that account for the chat to render. The clone is the path of least
resistance ST offers; ST has no "read a shared character from over there" concept.

**Avatar serving.** Two proxy routes, both pulling from ST on-demand, no
char-side caching:
- `/api/avatar/[id]` — auth'd, from the calling user's ST account.
- `/api/public-avatar/[id]` — unauth'd, from the library account. *(This already
  proves a shared-read path works against ST.)*

### Concrete footprint — 1,000 users chat one ~200 KB character

| Component | Copies | Size | Total |
|---|---|---|---|
| Library account PNG | 1 | ~200 KB | 200 KB |
| **User clones** | **1,000** | ~200 KB each | **~200 MB** |
| User chats (reference only) | 1,000 | ~2 KB each | ~2 MB |

**~200 MB of duplicated PNGs** for one character — plus *update decoherence*
(republishing leaves 1,000 stale clones) and *archive leakage* (unpublished
copies linger on disk). No content-hashing, no dedup; every clone is an
independent file.

### Why this points at ST

ST's whole model is "every user gets an isolated data dir of independent files."
There is **no shared blob store, no content-addressing, no dedup, no pointer
ownership.** The *efficient* model — store the immutable public card once, share
it read-only, dedup avatars by content hash, represent ownership as a pointer,
and copy-on-write only on edit — is something ST has no primitives for. To do it
right you build char-owned storage and route around ST. At that point ST is dead
weight for characters.

**Important nuance (intellectual honesty):** ST does **not strictly force** the
duplication. char *chose* to resolve every character from the calling user's
account; it could resolve public characters from the shared library instead
(`/api/public-avatar` already does exactly this for images). So the worst of the
waste is fixable *inside* ST (Phase 1). The case for removing ST from characters
rests on wanting the *clean* model (dedup + pointers + copy-on-write), which ST
can't express — not on "it's impossible otherwise."

---

## 4a. Edge cases & silent-regression risks (the things that break quietly)

> **Added 2026-06-23.** These are the failures that won't show up in a smoke test
> because they degrade *gradually* or only on *some* inputs/legacy data. Each is a
> concrete preserve-or-handle item for the parity gate. Grouped by slice.

### Inference / streaming

- **Provider `stop` semantics ≠ char's stop-string cleanup.** char ports ST's exact
  truncation (prefix match, first occurrence, order-dependent; `response-cleaner.ts`)
  *in addition to* sending stop strings to the provider. Provider-native `stop`
  matches substrings anywhere, all occurrences — different behavior. **Keep doing the
  server-side cleanup pass; do not rely on the provider's `stop` alone.**
- **Stop-string cap of 4.** OpenAI-shaped APIs reject >4 `stop` entries; char caps
  custom + name combos at 4. Preserve the cap or some configs 400.
- **FINAL_MARKER / ERROR_MARKER protocol.** The NUL-delimited sentinels
  (`\0\0CHAR_FINAL\0\0`, `\0\0CHAR_ERROR\0\0…`) separate the live stream from the
  canonical cleaned text and carry classified errors in-band. Swapping markers or
  failing to emit FINAL_MARKER desyncs the client (shows stale raw stream after
  cleanup). Keep the exact protocol.
- **`CONTINUE_NUDGE` wording is load-bearing.** Continue behaves like "pick up where
  you left off" only with the current nudge; a different phrasing makes models reset or
  rehash. Port verbatim.
- **Drain-to-persist.** Do not tie the upstream read to the HTTP response lifetime
  (the classic `streamText` mistake) — consume the full stream in `onFinish`.
- **Mid-stream failure can't fail over.** Today failover only fires *before* the first
  byte. Preserve that boundary; don't accidentally make it retry mid-stream (double
  billing) or never (lost reply).
- **Managed summaries run on the primary backend only**, no failover, and debit
  idempotently. Preserve both (don't add failover to summaries; don't double-debit).

### Vector memory (the highest silent-regression risk)

- **Embedding-model coherence across the index.** Messages indexed with jina-v2 won't
  match queries embedded with a different model — recall silently returns low-score /
  irrelevant hits. On cutover you must **reindex the whole store with one model**, not
  mix. The existing `vectorIndexedThrough` bookkeeping drives lazy re-embedding, so a
  clean cutover (drop old vectors, rebuild lazily) is actually the *safe* path here —
  which aligns with the data-loss-acceptable decision.
- **Purge-on-mutation must survive.** Edit / truncate / clear / hide / swipe / delete
  all `purgeChat` today. If the new store doesn't wire these, recall serves deleted or
  pre-edit text — a privacy and coherence bug.
- **Hidden-message exclusion.** Hidden messages are excluded from indexing *and* purged
  when hidden. Preserve, or hidden content leaks back via recall.

### Characters / cards / lorebooks

- **Character `world` link.** A card's `world` field binds it to a lorebook by
  name/id, merged at compose. The shared-read / content-addressed store **must carry
  the attached lorebook with the card**, or chats silently lose world info.
- **Persona→lorebook link.** Personas carry a `lorebook` field too; same risk.
- **Embedded character-book.** Cards can embed their own lorebook; preserve on
  import/migration (note: materializing embedded books is itself a known gap, but don't
  *regress* whatever is honored today).
- **Legacy greeting-swipe hydration.** Old chats hydrate alternate greetings as swipes
  on first reply (`chat-sessions/[chatId]` → `setSwipes`). Removing this breaks greeting
  cycling on pre-existing chats — they show only one greeting. Keep the hydration path.
- **`talkativeness` round-trip.** Stored on the card, unused (no group chats), but must
  survive card export/round-trip or re-exported cards lose a field ST/other tools expect.
- **Fork = copy-on-write.** Editing a public character must fork to a private copy,
  preserving public immutability — don't let an edit mutate the shared record.
- **Untrusted-card prompt demotion.** Imported (untrusted) cards have their
  `system_prompt` override demoted unless `preferCardPrompts`. Preserve this security
  behavior in the new store, or untrusted cards seize the system prompt.

### Secrets / connection / billing

- **OpenRouter `usage.cost` fidelity.** OpenRouter returns its *true* billed cost
  (bulk/cache/reasoning-token adjusted) in the SSE `usage` chunk; char uses it verbatim
  and falls back to a price-table estimate otherwise. Keep `include_usage` wired or the
  ledger silently drifts to estimates that don't match the bill.
- **Reasoning/`<think>` tokens** count toward usage even when not displayed — provider
  usage counts capture them; an estimate-only path undercounts cost.
- **Reverse-proxy / custom-endpoint + password.** Self-hosters depend on
  `reverse_proxy` + `proxy_password` (write-only) and custom headers/body. The AI SDK
  mapping (`createOpenAICompatible({ baseURL, headers })`) must preserve all of it,
  including the write-only password contract.
- **Per-provider request shapes.** Claude `/v1/messages` (`max_tokens`,
  `stop_sequences`), Azure (`baseUrl`/deployment/`api-version`), Workers AI
  (`accountId`) differ from OpenAI. The SDK abstracts most, but verify each configured
  source still builds a valid request.
- **`maxTokens=64` / small-budget gotcha** (see `reply-cleanup` memory) — keep the
  existing guardrails; a naive port can truncate replies.

### Cutover / data

- **Tokenizer coverage for every supported model.** Budget math needs exact counts;
  unknown models fall back to char/4 heuristic and budgeting drifts (messages drop or
  overflow). Ensure the supported-model list keeps a real tokenizer mapping.
- **Publish-map + archive registries.** `published-map.json` and per-user archive lists
  must carry across (or be rebuilt) so Discover and unpublish state survive — even under
  data-loss-accepted, *which characters are public* is operator state, not user data.
- **SSRF guard on import-by-URL.** Once char fetches remote cards itself (not ST),
  user-supplied URLs need an SSRF guard. (Note the existing local-model threat model in
  the `security-model` memory: don't over-block private IPs that legit local backends use.)

---

## 5. Recommendation

### Phase 1 — Stop cloning public characters (copy-on-write). ~1–2 days, inside ST.

The chat already stores a reference; teach resolution *where* to look.

1. When a user chats a public character, **don't clone.** Record the source on
   the chat — e.g. `characterSource: "public"` (or a `pub:` id prefix) alongside
   `characterId`.
2. In `getCharacter` / the compose path, branch: if the chat's character is
   public, resolve from the **library account** (reuse `listPublicCharacters` +
   `/api/public-avatar/[id]`); otherwise resolve from the user's account as today.
3. Clone **copy-on-write** — only when a user actually edits/forks a public
   character do you create their own mutable copy (new id).
4. "Save ✓" becomes a lightweight favorite/pointer, not a file copy.

**Result:** 1,000 users on one character → **1 library copy, 0 user copies**
(~200 MB → ~200 KB). Bonus: republishing updates everyone instantly (better
coherence than today's stale clones). Works today, no backend change.

### Phase 2 — char-owned, content-addressed character store. (The characters slice of decoupling.)

- **Avatars: content-addressed by hash.** Store each PNG once at
  `avatars/<sha256>.png`; the character record holds the hash. Shared images (and
  forks that didn't change the image) dedup automatically.
- **Metadata: store once, reference.** One record per distinct character
  (public or user-made). JSON-on-disk (consistent with how chats are stored) is
  fine; choose Postgres rows only if you need to *query* across characters (tag
  search, "most-chatted"). The duplication is the problem, not the format.
- **Ownership = pointers + copy-on-write.** Public char = one shared record; a
  user "having" it = nothing until they fork/edit (new record, reused avatar
  blob). User-made chars = one owned record each. No per-user duplication.

This also dissolves the main reason characters need per-user ST accounts — the
single biggest simplification in the whole decoupling effort. Inference, secrets,
and vectors can then leave ST opportunistically, each when it actually annoys you.

### Gotchas to plan for

- **Lorebooks/world travel with characters.** A public character's `world` field
  references a lorebook that *also* lives per-user in ST. Whatever shared-read
  fallback Phase 1 builds for the card **must cover the attached lorebook too**,
  or chats silently lose world info.
- **Fork semantics.** "Edit a public character" should fork into a private copy
  (copy-on-write), preserving public immutability.

---

## 5b. Data migration & cutover (the part a runbook needs)

> **Rewritten 2026-06-23 for the data-loss-acceptable decision.** The owner has
> ruled that *transient data loss at cutover is acceptable* — so the expensive,
> error-prone, per-user lossless extraction below is now **Option B (optional)**.
> The recommended path is **Option A: clean cutover.** Feature parity (§3b) is the
> only hard gate; data preservation is not. Read Option A first.

### Option A — Clean cutover (recommended, given data loss is acceptable)

Stand up the new char-owned services empty; point the app at them; let data
**re-materialize naturally**. No extract step, no bulk read-per-user, no verify-counts
choreography. What "lost" actually means here, and how each piece comes back:

| ST-held data | On cutover | How it comes back | User-visible cost |
|---|---|---|---|
| BYOK API keys (per user) | dropped | user re-enters on the connection page (UI already exists) | one-time re-entry |
| Managed keys (`char-cred-*`) | **not lost** — source of truth is `char-models.yaml` | read straight from YAML | none |
| Users' privately imported/created characters | dropped | user re-imports their card files | re-import (cards live on their disks / chub) |
| **Public Discover characters** | re-published | **admin re-runs publish from source cards** — operator action, scripted | none if admin re-publishes before announcing |
| Vector index (embeddings) | dropped | rebuilds lazily — `vectorIndexedThrough` re-embeds on the next chat turn | recall slightly thinner for one or two turns, then full |
| Chats, settings, personas, lorebooks, author's notes, swipes | **not lost** — already char-side JSON | n/a | none |

**Crucial:** chats, personas, lorebooks, settings, and all chat history are **already
char-native files** (`data/users/<id>/…`) — they do **not** live in ST and are **not**
affected by cutover. The only things that reset are keys, privately-imported character
*files*, and the vector index. Everything that makes a chat *feel* like itself (history,
persona, author's note, lorebooks, summaries-in-the-chat-file) survives intact.

**Operator runbook for Option A:**
1. Ship the new services (storage/secrets/vectors/inference) behind flags; default off.
2. Pick a low-traffic window; post a heads-up ("you'll need to re-enter your API key and
   re-import any private characters").
3. Admin re-publishes the Discover catalog into the new character store from source cards
   **before** flipping (so Discover is populated at flip time, not empty).
4. Flip flags → new backend. Verify the §3b parity acceptance gate (tests + smoke).
5. Decommission ST (§ Final cutover).

**Why this is safe for chat quality:** nothing in the parity contract (§3b-A/B) depends
on the dropped data. The dropped items are *credentials and a rebuildable cache*, not
behavior. The one thing to NOT drop silently is the **publish-map / archive registries**
(operator state, §4a) — re-publishing covers this, but confirm Discover looks right.

### Option B — Lossless migration (optional; only if you decide a reset is too disruptive)

The roadmap above is a *strategy*. If you later decide users should **not** re-enter keys
or re-import characters, each slice that holds state in ST needs a concrete
extract→load→verify step before ST can be switched off. None of this is hard, but it must
run **while ST is still up**. Enumerated here for completeness — skip it entirely if you
take Option A.

### Secrets (slice 3) — two stores, not one

ST's secret store is encrypted on its disk and only readable *through* ST. There
are now **two** classes of secret in ST (see §3); the migration must run **while
ST is still up** and cover both:

1. **BYOK keys (per user).** For each provisioned user, `stForCurrentUser(userId)`
   → `/api/secrets/read` to pull the plaintext secret object (API keys,
   OpenRouter token, etc.). Re-persist into the new store (Postgres rows or
   per-user `secrets.json`), re-encrypting at rest with char's own key.
2. **Managed keys (`char-cred-*`).** These are *not* lost if ST dies — the source
   of truth is already `char-models.yaml` on char's disk, and `managed.ts` merely
   *copies* them into `char-cred-*` ST accounts at provision time. Migration here
   is just "stop copying into ST; read from the YAML directly." No extract step;
   delete `provisionCredential` / `stForCredential` once inference is re-pointed.
3. Verify BYOK counts match (users-with-secrets before vs after), then cut the
   `/api/connection/*` routes and the managed inference path over to the new store.

There is **no bulk export endpoint** for BYOK — it is one authenticated read per
user. (Managed keys need no export — they never originated in ST.)

### Characters + avatars (slice 4)

The card data lives *inside* the PNG (V2/V3 embedded JSON), so the PNG **is** the
source of truth — no separate metadata export needed:

1. For each user (including the `PUBLIC_LIBRARY_USER_ID` account),
   `/api/characters/all` → list, then pull each `{id}.png` via `fetchAvatarFromSt`.
2. Write each PNG into the content-addressed store (`avatars/<sha256>.png`),
   parse the embedded card into the new metadata record, and record ownership as
   a pointer.
3. Dedup falls out for free: identical PNGs (the public clones) collapse to one
   blob by hash. This is the migration that *realises* the ~200 MB → ~200 KB win.
4. Preserve the publish-map (`published-map.json`) and per-user archive lists so
   Discover and unpublish state survive.
5. Carry `world`/lorebook references across at the same time (see Gotchas).

### Vectors (slice 6)

Do **not** try to export vectra's JSON files. Embeddings are cheap to recompute
and are model-specific anyway. Cutover = stand up the new store (pgvector /
sqlite-vec), then **reindex on demand**: the existing `vectorIndexedThrough`
bookkeeping already drives lazy re-embedding on the next chat turn. Old vectra
files are simply abandoned.

### Provisioning & account lifecycle (slices 1, 2)

Once characters/secrets/vectors no longer live in per-user ST accounts, the
provisioning + cleanup hooks become dead weight and must be removed, not just
bypassed:

- `provisionStUserAfterSignup` (defined in `src/lib/auth/st-provision.ts`, wired
  as the signup hook in `src/lib/auth/auth.ts:222`).
- `stAdmin().postJson("/api/users/disable", …)` in
  `src/lib/auth/account-cleanup.ts` (the per-user disable mirror).
- Admin user routes in `src/app/api/admin/users/route.ts` that call `stAdmin()`.
- **Managed-credential provisioning (added 06-16):** `provisionCredential` /
  `stForCredential` in `src/lib/billing/managed.ts` (the `char-cred-*` accounts)
  and the ST health probe in `src/lib/billing/char-health.ts`. Both go away once
  managed inference reads keys from `char-models.yaml` and calls providers
  directly — they have no state to migrate (keys originate in the YAML).

### Final cutover

1. Land slices behind the existing settings/flags where possible so inference can
   move independently of storage.
2. When the last `st.fetch` / `stAdmin` / `stForCurrentUser` / `stForCredential`
   call site is gone (grep for them — they funnel through `src/lib/st.ts`,
   `src/lib/auth/st-provision.ts`, and `src/lib/billing/managed.ts`), delete those
   modules plus `src/lib/billing/char-health.ts`'s ST probe. The grep recipe:
   `grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src` — should
   return zero before deletion.
3. Remove the `st` service from `docker-compose.prod.yml` (and `docker-compose.yml`)
   and the `ST_BASE_URL` / ST-related env.
4. Verify with the prompt-parity tests (`docs/roadmap/sillytavern-parity/st-parity-plan.md`) — the
   intelligence layer is char-native, so parity output must be unchanged.

---

## 5c. Execution plan — ordered phases to fully eliminate ST

> **Added 2026-06-23.** This is the actionable runbook: the **ordered phases** to
> take ST from "load-bearing backend" to "deleted," given **data loss is acceptable**
> (clean cutover per slice, §5b Option A) and **feature parity is mandatory** (gate
> every phase on §3b, watch every item in §4a). Each phase is independently shippable,
> leaves the app fully working, and removes a class of ST calls. ST is gone at the end
> of Phase 6.

### Sequencing principle

Re-point one ST capability at a time, behind a flag, newest data re-materializing
fresh (§5b-A). **Provisioning/account teardown must come last** — per-user ST accounts
stay needed until *every* per-user thing (secrets, vectors, characters) has left ST.
Order within that constraint is by **risk-derisking and dependency**, not by pain.

### Phase overview

| # | Phase | Eliminates these ST calls | New infra | Effort | Depends on |
|---|---|---|---|---|---|
| 0 | Foundations & safety net | none (prep) | flags, AI SDK, vector store choice | ~1–2 d | — |
| 1 | Secrets | `/api/secrets/{read,write,delete}`, OAuth CSRF | char secret store | ~2–3 d | 0 |
| 2 | Inference | `/api/backends/chat-completions/{generate,status}` | AI SDK providers | ~4–5 d | 1 |
| 3 | Vector memory | `/api/vector/{insert,query,delete}` | embedder + pgvector/sqlite-vec | ~4–5 d | 0 (parallel to 2/4) |
| 4 | Characters + import + moderation | `/api/characters/*`, `/api/content/import{,URL}`, `/api/openai/classify-moderation`, avatars | content-addressed store | ~4–6 d | 0 |
| 5 | Provisioning teardown | `/api/users/*`, `/csrf-token`, login | none (deletion) | ~1–2 d | 1,2,3,4 |
| 6 | Eliminate ST | — | none (remove container) | ~0.5 d | 5 |

**Total ~16–23 days serial; phases 2, 3, 4 are mutually independent and parallelizable.**

---

### Phase 0 — Foundations & safety net

**Goal:** make every later phase flag-gated, reversible, and provably at parity before
touching a single ST call.

- Add a per-capability flag (e.g. `CHAR_NATIVE_{SECRETS,INFERENCE,VECTORS,CHARACTERS}`),
  default **off** → all traffic still hits ST. Each phase flips its flag.
- Install the **Vercel AI SDK** + the provider packages you support (`@ai-sdk/openai`,
  `@ai-sdk/anthropic`, `@openrouter/ai-sdk-provider`, `createOpenAICompatible`, …).
- **Vector store — decided 2026-06-23: `pgvector` on the existing Postgres** (already run
  for Better Auth). Path of least resistance, scales, queryable for "most-chatted" etc.
  (`sqlite-vec` was the file-local alternative; not chosen.)
- Capture a **parity baseline**: run the §3b acceptance gate (parity tests + deterministic
  suites + manual smoke) against today's ST backend and record the outputs to diff against.
- Establish the grep gate baseline: `grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src`.

**Done when:** flags exist (all off), AI SDK installed, vector store chosen, baseline green.

---

### Phase 1 — Secrets

**Goal:** API keys no longer live in ST. Unblocks inference (Phase 2 needs the key
char-side to call providers directly).

- Stand up a char secret store: Postgres rows or per-user `secrets.json`, encrypted at
  rest with char's own key.
- Re-point `api/connection/{key,active}` and the OpenRouter OAuth callback to write/read
  the new store (`CHAR_NATIVE_SECRETS`).
- **Managed keys need no migration** — `char-models.yaml` is already the source of truth;
  just read from it directly (stop copying into `char-cred-*`).
- **Data loss accepted:** existing BYOK keys are dropped; users re-enter on the
  connection page (UI already exists). Post a heads-up.

**Eliminates:** `/api/secrets/*`, OAuth `/csrf-token`. **Parity (§3b-C):** key
save/read/delete + OAuth still work. **Edge cases (§4a):** preserve the write-only
`proxy_password` contract.

---

### Phase 2 — Inference (the hot path)

**Goal:** the innermost `generate` call goes direct-to-provider via the AI SDK, for both
BYOK and managed. **This is the highest-risk coupling — do it early, behind a flag, with
the fake-inference seam, so AI-SDK integration risk surfaces while the change is small.**

- Replace the ST `generate` hop with `streamText({ model, messages, … })`, instantiating
  the provider per-request from the user's connection settings (BYOK) or from
  `char-models.yaml` (managed).
- **Preserve, do not rewrite** the orchestration that already lives in `chat/route.ts`:
  multi-backend failover (408/429/401/403/5xx → next backend, before first byte; mid-stream
  = terminal), wallet `reserveForTurn`/`settleTurn`, usage/cost metering (keep
  `stream_options.include_usage`), summariser debit.
- Re-wire **error classification** onto the SDK's `APICallError`/`onError` (keep ERROR_MARKER).
- Preserve **drain-to-persist** via `onFinish`/`consumeStream` (not tied to HTTP lifetime).
- Re-point model listing (`api/connection/models`), the connection **Test**, and
  `char-health.ts` probes to direct provider calls (`CHAR_NATIVE_INFERENCE`).
- Keep the `LOOB_FAKE_INFERENCE` seam working against the new path (metered debit runs
  for real, zero spend) — it's your deterministic test for the whole phase.

**Eliminates:** `/api/backends/chat-completions/{generate,status}`. **Parity (§3b-B):**
identical streamed text for a fixed prompt; wallet debits match; failover still fires.
**Edge cases (§4a):** stop-string cleanup + 4-cap, FINAL/ERROR markers, `CONTINUE_NUDGE`
wording, OpenRouter `usage.cost` fidelity, reasoning-token counts, per-provider shapes.

---

### Phase 3 — Vector memory

**Goal:** embeddings + storage leave ST. The **only phase with a genuinely new component**;
the recall *logic* (RRF, dual-query) is already char-native and does not change.

- Stand up the embedder (Xenova in-process **or** AI SDK `embedMany()`) + the chosen
  vector store; one embedding model for the whole index.
- Re-point `vector-memory.ts` `insertMessages/queryMemory/purgeChat` to the new store
  (`CHAR_NATIVE_VECTORS`). RRF fusion / dual-query / `stableHash` carry over unchanged.
- **Re-wire purge-on-mutation:** edit / truncate / clear / hide / swipe / delete must still
  `purgeChat`, or recall serves deleted/pre-edit text.
- **Data loss accepted:** abandon vectra's files; `vectorIndexedThrough` re-embeds lazily
  on the next turn. (A clean rebuild is the *safe* path — avoids mixed-model recall.)

**Eliminates:** `/api/vector/*`. **Parity (§3b-C):** recall returns relevant earlier
moments. **Edge cases (§4a):** single embedding model across the index, hidden-message
exclusion, reindex-on-model-change.

*Independent of Phases 2 and 4 — parallelize if you have the hands.*

---

### Phase 4 — Characters + import + moderation (the motivator)

**Goal:** characters/avatars leave ST for a char-owned content-addressed store — this is
the slice that realizes the ~200 MB → ~200 KB storage win and is the original reason to act.

- Build the store: avatars at `avatars/<sha256>.png` (dedup by content hash), one metadata
  record per distinct character, **ownership as pointers**, **copy-on-write on edit/fork**.
- Re-point `characters.ts` (create/edit/delete/list/avatar), `public-library.ts`
  (publish/clone/unpublish — clone becomes a pointer, not a file copy), avatar proxy routes,
  and the archive registries (`CHAR_NATIVE_CHARACTERS`).
- Move **import** off ST: server-side PNG/JSON/charx/yaml parse (reuse `card-sanitizer.ts`)
  + remote fetch for import-by-URL **with an SSRF guard**.
- Move **card moderation** to a direct provider moderation call (same reject gate).
- **Carry the `world`/lorebook link and embedded character-book with the card**; preserve
  untrusted-card prompt demotion and legacy greeting-swipe hydration.
- **Data loss accepted:** users re-import private cards; **admin re-publishes the Discover
  catalog from source cards before flip** so Discover isn't empty. Preserve the publish-map
  + archive registries (operator state, not user data).

**Eliminates:** `/api/characters/*`, `/api/content/import{,URL}`, `/api/openai/classify-moderation`,
avatar serving. **Parity (§3b-A/C):** create/import/edit/archive/delete/publish/clone all work;
avatars serve; world info preserved. **Edge cases (§4a):** the whole "Characters / cards /
lorebooks" block.

---

### Phase 5 — Provisioning & account-lifecycle teardown

**Goal:** with no per-user ST data left, the account machinery is dead weight — delete it.

- Remove `provisionStUserAfterSignup` (and its wiring in `auth.ts`), the disable mirror in
  `account-cleanup.ts`, the `stAdmin` calls in `api/admin/users`, and `provisionCredential`/
  `stForCredential` + the ST probe in `char-health.ts`.
- The admin user list stops reading ST presence; source it from Postgres (`user.lastActiveAt`).

**Eliminates:** `/api/users/*`, `/csrf-token`, login handshake. **Parity:** signup, account
deletion, admin user list still work entirely from Better Auth + Postgres.

---

### Phase 6 — Eliminate ST

**Goal:** the container is gone.

1. **Grep gate must be zero:** `grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src`.
2. Delete `src/lib/st.ts`, `src/lib/auth/st-provision.ts`, the ST bits of `billing/managed.ts`,
   and `billing/char-health.ts`'s ST probe.
3. Remove the `st` service from `docker-compose.prod.yml` + `docker-compose.yml`, drop
   `ST_BASE_URL` and all ST-related env from the Dockerfile/compose/`.env.*.example`.
4. Drop the vendored `st/` tree and ST-specific docs references.
5. Run the full §3b acceptance gate one last time. **ST is eliminated.**

### Definition of done (full elimination)

- Grep gate returns zero; `docker-compose` has no `st` service; no `ST_*` env anywhere.
- §3b parity gate green: parity tests unchanged, all deterministic suites pass, manual
  smoke covers a long RP chat (summary, recall, lorebook, swipe/continue/regen/edit/hide,
  author's-note depth, persona, mid-chat model switch, disconnect-persist, forced error).
- No regression against the Phase 0 baseline.

---

## 6. How we reached this conclusion (reasoning chain)

1. **Q: How heavy is the ST dependency?** → Traced the code: tight but clean,
   concentrated in inference/secrets/vectors/characters/isolation; intelligence
   layer already native.
2. **Q: How hard to decouple?** → Grounded in the actual client + call sites:
   ~2–4 weeks, phased, low-risk; inference is the critical path and is mostly
   already built (OpenAI-shaped payloads + multi-format SSE).
3. **Q: Does the Vercel AI SDK help?** → Yes for inference + embedding generation
   (it *is* the provider router, and lower-risk than hand-rolled SSE); no for
   storage/secrets/isolation; "Generative UI" is not applicable to a text-chat UI.
4. **Q: Is it worth migrating?** → Initially: *not as a big-bang* — a pure
   refactor with no user-facing value unless ST causes active pain. Deciding
   factor identified: **is ST causing active pain (e.g. a maintained fork,
   fighting its model)?**
5. **The pain surfaced:** the copy-not-flag character model duplicates PNG +
   metadata per user, wasting storage at scale, with most users only chatting
   immutable public characters. This is concrete, scaling pain — the strongest
   pro-removal argument in the analysis.
6. **Synthesis:** the waste is *mitigable inside ST* (Phase 1) but the *clean*
   model needs primitives ST lacks (content-addressing, dedup, pointers), so the
   right fix builds char-owned storage and removes ST from the character path.
   This justifies removing ST **for characters first, driven by real pain** —
   while leaving inference/secrets/vectors to follow opportunistically.
7. **Owner decision (2026-06-23):** two constraints fixed the plan's shape —
   (a) **transient data loss at cutover is acceptable**, which collapses the migration
   to a clean cutover (§5b Option A) and makes the lossless extraction optional; and
   (b) **post-migration feature parity is mandatory** — the app must do everything it
   does today from the user's seat. Because the intelligence layer is already
   char-native, parity is a re-point-the-services job, not a rebuild (§3b), and the
   real risk is the *silent* regressions catalogued in §4a, not the visible features.

---

## 7. Key files referenced

**ST integration core**
- `src/lib/st.ts` — ST client (sessions, CSRF, per-user login)
- `src/lib/auth/st-provision.ts` — per-user ST account provisioning (`provisionStUserAfterSignup`)
- `src/lib/auth/auth.ts` — wires the signup hook (`auth.ts:222`)
- `src/lib/auth/account-cleanup.ts` — disables the ST account on cleanup
- `src/app/api/admin/users/route.ts` — admin user routes (`stAdmin`)

**Managed inference / billing (added 06-13 → 06-19; post-dates original analysis)**
- `src/lib/billing/managed.ts` — `char-cred-*` per-credential ST accounts (`stForCredential`, `provisionCredential`)
- `src/lib/billing/char-catalog.ts` — branded model → backend list resolution (mtime hot-reload)
- `src/lib/billing/char-health.ts` — health probes down the real managed path (1-token `generate`)
- `src/lib/billing/wallet.ts` — `reserveForTurn` / `settleTurn` / `debit` prepaid-wallet gate
- `src/lib/billing/fake-inference.ts` — test seam (fakes only the provider HTTP response)
- `src/lib/card-moderation.ts` — card moderation (ST-backed)

**Feature implementations**
- `src/lib/prompt-composer.ts` — prompt assembly (native)
- `src/lib/chats.ts` — chat storage (native; reference-only character link)
- `src/lib/lorebooks.ts` — world-info engine (native)
- `src/lib/connection.ts` — provider request body builder
- `src/lib/vector-memory.ts` — vector insert/query/purge (ST-backed embeddings)
- `src/lib/characters.ts` — character model + CRUD (ST-backed)
- `src/lib/import.ts` — card import / PNG copy + import-by-URL (`/api/content/importURL`)
- `src/lib/summariser.ts` — summarize call (ST inference)
- `src/app/api/chat/route.ts` — inference flow + SSE handling (drain-to-persist)
- `src/app/api/connection/{key,test,oauth/openrouter}/route.ts` — secrets read/write/delete + model status

**Character publish / public library**
- `src/lib/public-library.ts` — publish / clone / unpublish (the copy-not-flag logic)
- `src/lib/publish-map.ts` — `published-map.json` registry
- `src/app/start/[id]/page.tsx` — clone-on-first-chat entry point
- `src/app/api/avatar/[id]/route.ts` — per-user avatar proxy
- `src/app/api/public-avatar/[id]/route.ts` — shared library avatar proxy
- `src/app/(public)/page.tsx` — Discover listing

**Deployment & related docs**
- `docker-compose.prod.yml` — ST as an internal-only container
- `docs/archive/sillytavern-decoupling/st-divergence.md`, `docs/roadmap/sillytavern-parity/st-parity-plan.md` — prompt-parity tracking
- `docs/operations/deployment.md` — stack topology
