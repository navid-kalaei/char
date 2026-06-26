# SillyTavern Decoupling — Completion Summary

> **Status:** ✅ Code-complete. char no longer depends on SillyTavern (ST) in any
> form. Native is the only path; there are no feature flags and no ST fallback.
> **Branch:** `decouple/phase-0-foundations` (17 commits, unpushed).
> **Companions:** `ST-DECOUPLING-AND-CHARACTER-STORAGE.md` (original analysis +
> plan), `DECOUPLE-PHASE-0-BASELINE.md` (per-phase log + verification).

---

## 1. TL;DR

char used to delegate **inference, secrets, vector memory, character storage, and
per-user isolation** to a SillyTavern container (`http://st:9779`). All five are
now char-native. The ST client, the per-user ST provisioning, the managed-credential
ST accounts, the `st` compose service, the `ST_*` env, and the vendored `st/` tree
are **deleted**. The grep gate for ST call sites (`stForCurrentUser | stAdmin |
st.fetch | stForCredential`) is **0** in `src`.

What's left is **operational** (a production cutover/deploy), plus a short list of
**known gaps** (niche import formats, a couple of niche providers, GC of orphaned
blobs). None of it blocks the core product.

---

## 2. What was done (phase by phase)

| Phase | Capability | Before (ST) | After (char-native) |
|---|---|---|---|
| 0 | Foundations | — | capability flags, AI SDK installed, pgvector chosen, parity baseline captured |
| 1 | **Secrets** | keys in ST's encrypted store (`/api/secrets/*`) | `src/lib/secrets.ts` — AES-256-GCM encrypted `data/users/<id>/secrets.json` |
| 2 | **Inference** | ST `/generate` routed to providers | `src/lib/inference.ts` — Vercel AI SDK direct-to-provider, emits the same OpenAI SSE the route already consumed |
| 2b | model-list / key-test / health | ST `/status` + ST probe | provider `/v1/models` + direct 1-token probe |
| 3 | **Vector memory** | ST `/api/vector/*` (jina embedder + vectra files) | `src/lib/embedder.ts` (local `all-MiniLM-L6-v2`, 384-dim) + `src/lib/vector-store.ts` (pgvector) |
| 4 | **Characters** | per-user ST accounts + copied PNGs | `src/lib/character-store.ts` — content-addressed store (4a), CRUD (4b), public library (4c), import + moderation (4d) |
| 5 | Native-only | ST else-branches behind flags | flags + all ST code/modules deleted |
| 6 | Eliminate ST | `st` container, `ST_*` env, vendored `st/` | removed from compose/env/repo |

Each phase shipped behind a default-off flag, was unit-tested, and (Phases 1–3)
**live-validated** against a running server before Phase 5 removed the flags and
made native the only path.

### Verification (final state)
- Grep gate `stForCurrentUser|stAdmin|st.fetch|stForCredential` in `src` → **0**.
- Deleted modules: `st.ts`, `auth/st-provision.ts`, `billing/managed.ts`,
  `decouple-flags.ts`; vendored `st/` tree gone.
- `docker-compose{,.prod}.yml`: no `st` service, no `char-st-*` volumes, Postgres
  on `pgvector/pgvector:pg16`.
- `tsc --noEmit` clean · `next lint` clean.
- Unit suites green: `secrets` (19), `inference` (21), `character-store` (23),
  `characters-native` (20), `public-library-native` (13), `import-native` (16),
  plus `lorebooks`/`connection-picker`/`chat-export`. `test:vectors` 8/8 on live
  pgvector.

---

## 3. Problems this solved

1. **The storage explosion (the original motivator).** ST's "copy-not-flag" model
   cloned a full ~200 KB PNG + metadata into every user's ST account on chat-start
   — 1,000 users on one character ≈ **~200 MB of duplicate PNGs**, plus stale
   clones after a republish. The new content-addressed store keeps **one** card
   record + **one** sha256-keyed avatar blob; a user "having" a character is a
   pointer. 1,000 users ⇒ ~200 KB. Republishing updates everyone instantly.

2. **Single heavy external dependency removed.** No second container to run,
   bootstrap, health-check, version-pin, or secure. The stack is now just the
   Next app + Postgres.

3. **Redundant per-user isolation deleted.** char already isolates by
   `data/users/<id>/` + Better Auth sessions; the parallel per-user ST accounts
   (and HMAC-derived ST passwords, signup provisioning, account-disable mirrors)
   were dead weight and are gone.

4. **A real vector store.** vectra (per-chat JSON files in ST) → pgvector. Exact
   cosine scoped per chat; upgradeable to an ANN index later.

5. **Lower-risk inference.** Hand-rolled multi-format SSE parsing + provider
   routing replaced by the AI SDK, while preserving the hard-won behaviors:
   multi-backend failover, prepaid-wallet reserve/settle, usage/cost metering
   (incl. OpenRouter's reported cost), drain-to-persist after client disconnect,
   and server-side error classification (no raw upstream errors to the browser).

6. **No chat-quality regression.** The intelligence layer (prompt composition,
   lorebooks, macros, summary, continuity reminder, RRF recall logic, reply
   cleanup, tokenizers, swipes/continue/regenerate/edit/hide, personas, author's
   note) was already char-native and was never touched — only the backend
   *services* moved.

---

## 4. What remains (operational — not code)

These are deploy-time actions, not engineering work. The branch is ready; the
cutover hasn't happened.

1. **Land the branch.** `decouple/phase-0-foundations` is local-only — push + open
   a PR + merge.
2. **Production Postgres → pgvector.** Dev was already swapped. Prod must run the
   `pgvector/pgvector:pg16` image (the compose file already specifies it; the
   running prod DB container needs recreating on that image, volume preserved).
3. **The cutover is a data reset (accepted, §5b Option A).** The char-native
   stores start empty, so at deploy:
   - users **re-enter their BYOK API keys** (the connection UI is unchanged);
   - an admin **re-publishes the Discover catalog** from source cards;
   - vector memory **rebuilds lazily** on the next chat turn (no action needed).
4. **Decommission the old prod ST resources.** Once deployed, drop the old
   `char-st` container + `char-st-*` volumes on that host (the new compose no
   longer references them). *(The `sillytavern` container on `:8000` in dev belongs
   to a separate project — leave it alone.)*
5. **Optional:** set a dedicated `CHAR_SECRETS_KEY` (else it falls back to
   `BETTER_AUTH_SECRET`); keep it stable or stored keys become undecryptable.

---

## 5. Known gaps & limitations

Ordered roughly by how likely they are to matter.

### Feature gaps
- **Niche import formats unsupported.** PNG and JSON cards import natively. The
  zip/yaml-based formats (`charx`, `byaf`, `yaml`/`yml`) were parsed by ST and have
  **no char-native parser yet** — they're refused with a 415 (they were already
  admin-only). Needs a zip + YAML card extractor to restore.
- **Azure OpenAI provider not wired.** The inference seam maps openrouter /
  anthropic / OpenAI-compatible sources; `azure_openai` needs `@ai-sdk/azure`
  (`createAzure`). Not yet added.
- **Gemini (`makersuite`) and Cohere** are mapped through their OpenAI-compatible
  base URLs. They should work but are **unverified against the live providers**.

### Accuracy / fidelity
- **OpenRouter cost passthrough is best-effort.** The native path tries to read
  OpenRouter's reported `cost` from provider metadata; when absent it falls back to
  the price-table estimate (same fallback the ST path had for non-OpenRouter).
- **Embedding model is fixed** at `all-MiniLM-L6-v2` (384-dim). Changing it
  requires reindexing the whole `vector_memory` table (mixed-model vectors break
  cosine recall). `vectorIndexedThrough` drives a lazy rebuild, but there's no
  one-shot reindex command.

### Storage hygiene
- **No avatar/record GC.** Deleting a character drops the user's *pointer*; the
  shared card record + avatar blob are intentionally kept (other users may point
  at them). Orphaned blobs/records are never reclaimed yet — a periodic
  mark-and-sweep (records/blobs with zero pointers) is a future task.
- **pgvector uses exact search, no ANN index.** Fine at per-chat scale (a few
  hundred vectors per query); add an `ivfflat`/`hnsw` index only if cross-chat
  scale ever appears.

### Security
- **SSRF guard is literal-IP only.** Import-by-URL blocks non-http(s) and
  private/loopback/link-local/metadata *literals*, but is **not DNS-rebinding
  proof** (a public hostname resolving to a private IP would pass). Hardening =
  resolve-then-pin-then-fetch. Deliberately separate from the inference
  reverse-proxy path, which may legitimately target localhost.

### Cosmetic / debt
- **Stale env-var names.** `settings.ts` still reads a few `ST_*` env vars as
  inert default-value fallbacks (`ST_MODEL`, `ST_VECTOR_SOURCE`, …). Harmless; not
  ST coupling. Rename to `CHAR_*` when convenient.
- **Dead setting field.** `vectorMemorySource` is no longer consumed (the embedder
  is local + fixed); the settings UI still shows it. Remove on a cleanup pass.
- **Many comments still say "SillyTavern"** where they describe the *card V2 spec*,
  macro syntax, or parity intent — those are correct references, not coupling.

---

## 6. Where to read more

- **`ST-DECOUPLING-AND-CHARACTER-STORAGE.md`** — the original dependency analysis,
  the phased plan (§5c), the feature-parity contract (§3b), and the edge-case
  catalog (§4a).
- **`DECOUPLE-PHASE-0-BASELINE.md`** — the per-phase implementation log, test
  commands, grep-gate history, and the operator cutover note.
- **Code entry points** — `src/lib/{secrets,inference,embedder,vector-store,character-store}.ts`,
  `src/app/api/chat/route.ts` (inference orchestration), `src/lib/public-library.ts`
  (clone/publish as pointers).
