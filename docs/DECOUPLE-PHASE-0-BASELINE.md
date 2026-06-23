# Decoupling — Phase 0 baseline

> Companion to `docs/ST-DECOUPLING-AND-CHARACTER-STORAGE.md` §5c.
> Captured 2026-06-23 on branch `decouple/phase-0-foundations`.
> This is the **safety net**: the known-good state every later phase diffs against.
> Re-run the commands below at the end of each phase; nothing here may regress.

## Foundations shipped in Phase 0

- **Capability flags** — `src/lib/decouple-flags.ts` (`CHAR_NATIVE_{SECRETS,INFERENCE,VECTORS,CHARACTERS}`),
  all default OFF. Documented in both `.env.*.example` and reported by `check:env`.
- **AI SDK installed** (used in Phase 2): `ai@^4.3`, `@ai-sdk/openai@^1.3`,
  `@ai-sdk/anthropic@^1.2`, `@openrouter/ai-sdk-provider@^0.4`. Type-check clean.
- **Vector store decided**: **pgvector** on the existing Postgres (Phase 3).

## Grep gate (must reach **0** by Phase 6)

```
grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src
```

Baseline = **21 files**:

```
src/app/(app)/connection/page.tsx
src/app/api/admin/users/route.ts
src/app/api/chat/route.ts
src/app/api/connection/active/route.ts
src/app/api/connection/key/route.ts
src/app/api/connection/models/route.ts
src/app/api/connection/oauth/openrouter/route.ts
src/app/api/connection/test/route.ts
src/lib/auth/account-cleanup.ts
src/lib/auth/st-provision.ts
src/lib/billing/char-health.ts
src/lib/billing/fake-inference.ts
src/lib/billing/managed.ts
src/lib/card-moderation.ts
src/lib/characters.ts
src/lib/connection.ts
src/lib/import.ts
src/lib/public-library.ts
src/lib/st.ts
src/lib/summariser.ts
src/lib/vector-memory.ts
```

## Parity baseline — deterministic suites (all green)

| Suite | Result |
|---|---|
| `npm run test:lorebooks` | 10 passed, 0 failed |
| `npm run test:connection-picker` | 18 passed, 0 failed |
| `npm run test:chat-export` | 22 passed, 0 failed |
| `npm run test:billing` (unit portions) | pricing/fake/catalog/routing/wallet all pass (34/34 + suites) |

- `npx tsc --noEmit` → exit 0.
- **Known environmental gap:** the final `billing-tests.mjs` HTTP harness in the
  `test:billing` chain needs a live server on `http://localhost:3100` and
  `ECONNREFUSED`s when one isn't running. This is not a regression — it's an
  integration harness, out of scope for the static baseline. Run it against a live
  dev server when validating Phase 2 (inference).

## How to use this file

At each phase's parity gate (§3b):
1. Re-run the four suites above + `tsc` — all must stay green.
2. Re-run the grep gate — the count must only ever go **down**.
3. Manual chat-quality smoke per §3b (long RP chat exercising every action).

---

## Phase 1 — Secrets (shipped)

Branch `decouple/phase-0-foundations` (continued). Behind `CHAR_NATIVE_SECRETS`
(default off → unchanged ST behavior).

- **New seam** `src/lib/secrets.ts` — encrypted (AES-256-GCM, key from
  `CHAR_SECRETS_KEY` ?? `BETTER_AUTH_SECRET`) per-user store at
  `data/users/<id>/secrets.json`. Single entry per source (fixes ST's
  append/resurrect model). Public API: `readMaskedSecrets`, `hasSecret`,
  `readSecretValue` (raw, for Phase 2), `writeSecret`, `deleteSecret`.
- **Routing rule:** char-write iff `CHAR_NATIVE_SECRETS`; ST-write iff
  `!CHAR_NATIVE_INFERENCE`. So during the Phase-1 window (secrets on, inference
  still ST) writes **dual-write** to ST too, keeping ST `/generate` able to
  resolve the key. Phase 2 flips `CHAR_NATIVE_INFERENCE` and the ST passthrough
  stops; Phase 2 reads raw keys via `readSecretValue`.
- **Re-pointed call sites** (now go through the seam, no direct `st.fetch`):
  `api/connection/{key,active,test}`, `api/connection/oauth/openrouter`.
- **New test:** `npm run test:secrets` — 19 checks (encrypt-at-rest, raw
  round-trip, masked shape parity, has/overwrite/delete, per-user isolation,
  flag-off suppression).
- **Grep gate: 21 → 19 files** (key/active/oauth dropped direct ST; the seam is
  the lone new caller). `test:test` still on ST validation by design.
- **Data note:** flipping `CHAR_NATIVE_SECRETS` on starts the char store empty;
  users re-enter BYOK keys once (accepted, §5b-A).

**Not yet done in Phase 1:** managed keys still copy into `char-cred-*` ST
accounts via `billing/managed.ts` — that path is read-from-YAML in Phase 2.
