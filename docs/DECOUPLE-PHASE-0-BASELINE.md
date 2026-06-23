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
