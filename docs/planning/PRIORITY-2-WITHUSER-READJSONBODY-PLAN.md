# Priority 2 — Finish adopting `withUser` + `readJsonBody`

**Source:** `docs/planning/CODE-QUALITY-ASSESSMENT.md` → Action item #2
**Effort:** ~0.5 day (mechanical) · **Risk:** low · **Prereq:** Priority 1 (CI + aggregate test runner) should land first so the migration is regression-guarded.
**Goal:** Make auth and body-validation pass through one chokepoint each, so a route can't silently drift (forget the 401, skip validation, leak a parse error).

---

## ✅ Outcome (executed 2026-06-24)

Done. 44 route files + `current-user.ts` + `chat-export.ts` changed (net −254 lines).

- **`withUser`**: 1 → **29** files. Every `requireUserIdApi()` + bare-catch block migrated; `chat/route.ts` done by hand.
- **`withAdmin`** (new sibling HOF): **11** admin files migrated off `requireAdminApi()`.
- **`readJsonBody` + zod**: 15 → **28** files. All hand-rolled `req.json()` gone from routes.
- **`requireAdminApi()` deleted** — it had zero call-sites after the migration (fully superseded by `withAdmin`); removing it keeps admin auth single-source. All doc-comments referencing it updated.

**Deliberate exceptions (auth left on `getSession()`):** `billing/topup/create` (needs `session.user.email`), `import/upload`, `import/url`, `settings` (all need `session.user.role` for in-route authorization). `withUser` injects only `userId`, so folding these in would have broken them. Their *body parsing* was still migrated to `readJsonBody` where applicable (`import/url`, `topup/create`, `settings`). This is the legitimate chokepoint exception noted in the scope section below.

**Excluded from `readJsonBody` (by design):** `billing/webhook/stripe` (raw body for signature), `characters/create` + `personas/[id]/avatar` + `import/upload` (multipart/form-data). A form-data validator is a separate effort.

**Verification:** `npx tsc --noEmit` exit 0 · `next lint` clean · grep invariants all green (0 leftover `requireUserIdApi`/`req.json()` in routes). DB-backed `test:*` suites were **not** run locally (no Postgres on `:55432`) — that gap is exactly what Priority 1's CI service container closes; run them in CI before merge.

**Error-contract preservation:** `topup/create` still returns `{ code: "invalid_amount" }` on bad input; `analytics/event` still 204s on any bad body; `admin/users` keeps its custom `expiresInDays`/self-ban messages — lenient schemas were used where a strict schema would have changed a response shape a client may depend on.

---

## Current state (verified 2026-06-24, 47 route files)

| Abstraction | Defined in | Adoption |
|---|---|---|
| `withUser(handler)` — wraps `requireUserIdApi()` + maps `Unauthorized`→401, passes `(req, ctx, userId)` | `src/lib/auth/current-user.ts:99` | **1 / 47** (`analytics/event`) |
| `readJsonBody(req, zodSchema)` — parse + `safeParse`, returns `{ok,data}` / `{ok:false,status,error}` | `src/lib/validation.ts:68` | **15** routes; **~13** hand-roll `req.json()` |

**Auth patterns in the wild:**
- `requireUserIdApi()` + bare `try/catch → 401`: **28 routes** — the dominant copy-pasted block.
- `getSession()` then `session.user.id`: **4 routes** (`billing/topup/create`, `import/upload`, `import/url`, `settings`) — identical to `requireUserIdApi` since `getUserId() === getSession()?.user?.id`.
- `requireAdminApi()` (returns `NextResponse|null`, 403): **11 admin routes** — no HOF exists.
- No user auth (intentional): `auth/[...all]`, `billing/webhook/stripe` (Stripe signature), `public-avatar/[id]`.

> Note: the dominant block is `catch { return 401 }` with a **bare catch** — it converts *any* thrown error into a 401. `withUser` is stricter (only `Unauthorized`→401, everything else rethrows to the framework). So this migration also closes a small masking-of-real-errors bug.

---

## Scope decision: also add `withAdmin`?

The ticket names only `withUser`. But the assessment's rationale — "a single chokepoint makes auth provably uniform" — applies just as much to the 11 admin routes hand-rolling `requireAdminApi()`. They're the same mechanical risk.

**Recommendation: yes, add a sibling `withAdmin` HOF in the same file and migrate the 11 admin routes in this pass.** It's ~5 lines, the same shape, and leaving admin out means we declare "auth is uniform" while 23% of routes still hand-roll it. Tracked below as an explicit, separable batch (Batch C) so it can be dropped if we want to keep the PR literally scoped to the ticket.

```ts
// src/lib/auth/current-user.ts — sibling to withUser
export function withAdmin<C extends RouteCtx = RouteCtx>(
  handler: (req: Request, ctx: C, userId: string) => Promise<Response> | Response,
) {
  return async (req: Request, ctx: C): Promise<Response> => {
    const session = await getSession();
    if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if ((session.user as { role?: string }).role !== "admin")
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    return handler(req, ctx, session.user.id);
  };
}
```
(Verify the 401-vs-redirect/403 bodies match what `requireAdminApi` currently returns so admin-client error handling doesn't shift.)

---

## Work plan

### Step 0 — Land Priority 1 first
Don't start until `npm run typecheck` + the chained `test:*` suites exist and pass on a clean tree. This migration touches ~40 files; the suites are the only thing proving no behavior changed.

### Step 1 — `withUser` migration (auth chokepoint)

**Batch A — `requireUserIdApi` → `withUser` (28 routes).** Pure find-and-replace of the shape:
```ts
export async function POST(req: Request, { params }: Ctx) {
  let userId: string;
  try { userId = await requireUserIdApi(); }
  catch { return NextResponse.json({ error: "Unauthorized" }, { status: 401 }); }
  /* body */
}
```
→
```ts
export const POST = withUser(async (req, { params }, userId) => {
  /* body */
});
```
Routes: `avatar/[id]`, `billing/balance`, `billing/ledger`, `char-models`, `characters/[id]`, `characters/create`, `chat-sessions/[chatId]`, `chat`, `chats/[characterId]`, `connection/active`, `connection/favorites`, `connection/key`, `connection/models`, `connection/oauth/openrouter`, `connection/test`, `lorebooks`, `lorebooks/[id]`, `lorebooks/[id]/entries`, `lorebooks/[id]/entries/[entryId]`, `onboarding`, `personas`, `personas/active`, `personas/[id]`, `personas/[id]/avatar`, `personas/avatar/[id]`, `tokens`, `tokens/context`, `usage`.

Per-route checklist:
- Convert `export async function GET/POST/...` → `export const GET/POST/... = withUser(async (req, ctx, userId) => {...})`.
- Drop the now-unused `requireUserIdApi` import; keep `NextResponse` (still used in handler bodies).
- Destructure `ctx` to `{ params }` only where the route uses params; otherwise name it `_ctx` (matches the `analytics/event` precedent).
- Multi-method files (e.g. `lorebooks/[id]` GET/PUT/DELETE) — wrap each export independently.
- Keep `export const runtime`/`dynamic` lines untouched.

**Batch B — `getSession()` → `withUser` (4 routes).** Same conversion; replace `const session = await getSession(); if (!session?.user) 401; const userId = session.user.id;` with the `withUser` wrapper's `userId` param. Routes: `billing/topup/create`, `import/upload`, `import/url`, `settings`.
- ⚠️ `import/upload` is **multipart/form-data** — only the auth changes here; do **not** touch body handling (see Step 2 exclusions).
- ⚠️ `billing/topup/create` returns a custom `{error, code}` on *invalid amount* (not on auth) — auth swap is clean, leave the amount-error path alone (it moves into Step 2).

**Out of scope for `withUser`:** `auth/[...all]`, `billing/webhook/stripe`, `public-avatar/[id]` — intentionally unauthenticated; leave them.

### Step 2 — `readJsonBody` + zod migration (validation chokepoint)

Convert hand-rolled `await req.json()` + bespoke try/catch into a zod schema + `readJsonBody`. Define the schema as a module-level `const` above the handler.
```ts
const BodySchema = z.object({ amountUsd: z.number().positive().max(MAX_TOPUP_USD) });
const parsed = await readJsonBody(req, BodySchema);
if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
const body = parsed.data;
```

Candidate routes (verify content-type per file first): `connection/key`, `connection/oauth/openrouter`, `import/url`, `onboarding`, `personas/active`, `settings`, `billing/topup/create`, plus the admin routes folded in via Batch C (`admin/billing`, `admin/billing/risk`, `admin/char-models/edit`, `admin/characters/[id]/metadata`, `admin/users`).

This is where the bounds the assessment called out (`amountUsd`, `expiresInDays`, ban `reason` length) become schema-enforced rather than hand-checked — author those constraints into the schemas (`.max()`, `.int()`, `.positive()`, `z.string().max(MAX_REASON_LEN)`).

**Hard exclusions (do NOT route through `readJsonBody`):**
- `billing/webhook/stripe` — needs the **raw request body** for signature verification. Leave its `await req.text()` path untouched.
- `characters/create`, `import/upload`, `personas/[id]/avatar` — **multipart/form-data** (avatar blobs), not JSON. Out of scope; a form-data validator is a separate effort.
- Keep any route-specific error *contract* intact: if a client branches on `code: "invalid_amount"`, preserve that response shape rather than emitting the generic `parsed.error` string.

### Step 3 — Verify
- `npm run typecheck` (the wrapper signature change ripples through every converted file — tsc is the first gate).
- `npm run test` / the chained `test:*` suites from Priority 1 — especially `connection`, `connection-picker`, billing/wallet, lorebooks, personas, settings, onboarding suites.
- Spot-check live: an authed request still 200s, a logged-out request 401s, a malformed body 400s with a useful message, an admin route 403s for a non-admin.
- `next lint`.

---

## Suggested PR structure

Three reviewable commits (or PRs) so a regression is easy to bisect:
1. `refactor(api): adopt withUser across requireUserIdApi/getSession routes` (Batches A+B, 32 routes — auth only, zero body changes).
2. `feat(auth): add withAdmin HOF; adopt across admin routes` (Batch C, 11 routes) — *optional/separable per scope decision*.
3. `refactor(api): route hand-rolled body parsing through readJsonBody + zod` (Step 2) — the schemas, with the bounds enforced.

Splitting auth from validation keeps each diff mechanical and each green-bar meaningful.

---

## Acceptance criteria
- [ ] Every `src/app/api/**/route.ts` user-auth handler is wrapped in `withUser` (or `withAdmin`); zero remaining `requireUserIdApi()` + bare-catch blocks. Verify: `grep -rL withUser src/app/api | xargs grep -l requireUserIdApi` returns nothing.
- [ ] No hand-rolled `await req.json()` outside the documented exclusions. Verify: `grep -rn 'req.json()\|request.json()' src/app/api` matches only excluded/multipart/webhook files.
- [ ] Every mutating JSON route has a module-level zod schema; previously-hand-checked bounds are schema-enforced.
- [ ] `typecheck`, `lint`, and the full `test:*` suite are green.
