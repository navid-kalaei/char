# Multi-User Authentication & Per-User Data Isolation

This document describes the authentication and data-isolation system added to char,
which took the app from **single-tenant (no auth)** to **multi-user with strict
per-user data isolation**.

> **The hard requirement:** a user must never be able to read or modify another
> user's data, by construction.

Branch: `feat/multiuser-auth` · ~49 files changed (+1,735 / −380).

---

## 1. The problem we started from

Before this work char was single-tenant with no concept of a user:

- The browser hit Next.js with **no authentication**.
- Next.js proxied to a localhost SillyTavern (ST) server as one implicit
  `default-user`.
- **Two global data stores** held everything:
  - char's own `data/` — chats, personas, lorebooks, settings, archive/trash
    registries (flat JSON).
  - ST's `data/default-user/` — character PNG cards + BYOK API keys.

Any request operated on all data. "Users can't see each other's data" was
violated by construction, because there were no users.

---

## 2. Architecture decisions

| Concern | Decision | Why |
| --- | --- | --- |
| Auth library | **Better Auth** (TypeScript, in-app) | Self-hosted, data in our own Postgres, agent-inspectable. Its admin plugin gives list/ban/role out of the box. |
| Auth storage | **Postgres** via Docker Compose (Colima) | Required by Better Auth anyway; queryable by the AI agent. |
| char app-data tenancy | **Filesystem namespacing** `data/users/<userId>/` | Keeps the battle-tested JSON storage + locking code; lowest-risk migration. **Superseded:** structured data now lives in Postgres, scoped by a `userId` column (§4.4). |
| ST tenancy | **One ST account per char user** | Reused ST's per-directory isolation for characters + secrets. **Superseded:** SillyTavern has been removed entirely (§4.5). |
| Registration policy | **First user = admin**, then open signup | Simple bootstrap; admin can disable accounts afterwards. |

### The single invariant that guarantees isolation

> **Identity is always derived server-side from the verified session — never from
> a request body, query param, or path.** Every data path is scoped by that
> server-derived `userId`. There is no code path where one user can name another
> user's id.

---

## 3. Trust boundaries

```
Browser ──(Better Auth session cookie)──► Next.js ──(server-side only)──► Postgres (userId-scoped)
            proxy.ts + per-handler guard                                └─► provider APIs (BYOK / managed)
```

1. **Browser → Next.js** — Better Auth session cookie. `proxy.ts` gate +
   per-handler `requireUserId()` / `withUser()` (defense in depth).
2. **char app data** — Postgres; every user-data read and mutation is scoped by
   the server-derived `userId` (child tables via an owned-parent subquery).
3. **Provider credentials** — BYOK keys live in char's own Postgres store,
   encrypted at rest (AES-256-GCM, `src/lib/connection/secrets.ts`). Inference calls are
   made server-side; the browser never holds a provider key.

---

## 4. What was built

### 4.1 Auth core (Better Auth + Postgres)

- **`docker-compose.yml`** — `postgres:16-alpine`, named volume, healthcheck,
  bound to **`127.0.0.1:55432`** (not exposed off-host).
- **`src/lib/auth/db.ts`** — shared `pg` Pool (hot-reload safe).
- **`src/lib/auth/auth.ts`** — the Better Auth instance:
  - email/password, `admin` plugin, `nextCookies()`.
  - cookie flags: `httpOnly`, `sameSite: "lax"`, `secure` in prod.
  - **rate limiting** on auth endpoints (Postgres-backed).
  - `databaseHooks.user.create.before` → **first user becomes admin**. This is
    the only user-create hook; a Discord signup flows through it too.
  - `trustedOrigins` — dev trusts localhost on any port; prod uses
    `BETTER_AUTH_TRUSTED_ORIGINS`.
- **`src/app/api/auth/[...all]/route.ts`** — all Better Auth endpoints.
- **`src/app/login`, `src/app/signup`** + **`src/components/auth-form.tsx`** +
  **`src/lib/auth/client.ts`** — the UI and browser client.

> **Dependency note:** better-auth 1.6.13's kysely-adapter imports
> `DEFAULT_MIGRATION_TABLE` from `kysely`, which kysely 0.29 dropped from its
> top-level export. Pinned via `"overrides": { "kysely": "0.28.17" }` in
> `package.json`.

### 4.2 Identity helpers — `src/lib/auth/current-user.ts`

- `getSession()` — resolves the session fresh per call (deliberately **not**
  wrapped in React `cache()`; see §6). It also carries the **ban gate**
  (community §5, slice 7a): after a session resolves — possibly from Better
  Auth's ≤5-min signed cookie cache, which never touches the database — the
  `user.banned` flag is re-read (one PK lookup) and a banned or deleted user
  row yields `null`. This is what makes a moderation ban effective on an OPEN
  tab immediately rather than after the cache TTL, and it covers every
  consumer at once: `withUser`, `withAdmin`, `requireUserId`, and the
  getSession-direct routes.
- `requireUserId()` — pages: returns `userId` or redirects to `/login`.
- `withUser()` — route handlers: passes the `userId` or returns 401.
- `requireAdmin()` / `withAdmin()` — admin-only (redirect / 403). These are also
  where **2FA enforcement** lives, so a hand-rolled `role === "admin"` check
  silently skips the 2FA gate (§12). Inside a `withUser` route, branch on
  `isActiveAdmin(user)`, never on the raw role.

Rule: every data-layer function takes `userId` as its **first parameter** —
explicit threading, so omissions are compile errors and the boundary is
greppable.

### 4.3 Middleware — `src/proxy.ts`

- Gates all routes except the `PUBLIC_PATHS` allowlist (`/login`, `/signup`,
  `/api/auth/*`, `/two-factor`, static assets). Making a route public is a
  deliberate edit to that single allowlist, and a public route must do its own
  verification.
- Optimistic session-cookie check (Edge-safe, no DB); redirect pages → `/login`,
  return 401 JSON for `/api/*`.
- **CSRF**: rejects cross-origin state-changing requests (Origin ≠ host → 403).

### 4.4 Per-user data tenancy

**Isolation is a data-layer property.** Every read and mutation of user data is
scoped by the server-derived `userId`:

- Structured data lives in **Postgres**, each row carrying a `userId`. Child
  tables without their own `userId` are scoped via an owned-parent subquery.
- `userId` is threaded through the data layer as the **first parameter** of every
  function, so an omission is a compile error and the boundary is greppable.
- A cross-user isolation test — not the auth wrapper — is what catches an IDOR.
  The one live bug of this class (`deleteLineage`) was found exactly that way.
- **`src/lib/user-paths.ts`** survives for the remaining on-disk artifacts
  (legacy avatar read-fallback, export staging), with a strict
  `^[A-Za-z0-9_-]+$` guard that kills traversal.

See `docs/architecture/storage-guarantees.md` for the locking and read-modify-write
rules that keep those writes correct across replicas.

### 4.4b Account lifecycle — what deletion actually erases

Deleting an account is **not** a single synchronous purge. Better Auth removes the
identity rows (`user`, `session`, `account`), then the `deleteUser.afterDelete` hook
`retireDeletedUser` (`src/lib/auth/account-cleanup.ts`) runs. Three tiers:

| Tier | Data | When it goes |
|---|---|---|
| **Immediate** | `llm_task_run` rows (raw prompt/response bodies) | synchronously in the hook — legal/ToS purge (R15b). Also queues erasure of the derived Langfuse trace copy. |
| **Deferred** | `chat`, `chat_message`, `message_swipe`, `chat_memory_entity`, `chat_scene_state`, `vector_memory`, and the chat registries | after `DELETED_ACCOUNT_RETENTION_DAYS` (30), by the daily retention sweep — `src/lib/auth/account-erasure.ts` |
| **Retained** | `deleted_account_audit` tombstone, billing rows (`wallet*`, `payment_*`, `usage_event`), `analytics_event` | indefinitely — audit record, financial records, content-free metadata |

**Unspent credit (billing-open-gaps §B4, slice 1 shipped 2026-10-07).** The
delete dialog (`settings/account/account-form.tsx`) shows the wallet split
before the user confirms — `getRefundableSplit` (`lib/billing/refund-on-delete.ts`)
over the pure policy in `lib/billing/refund-policy.ts`: purchased (Stripe) credit
refunds to the ORIGINAL instrument, promo/bonus credit, admin comps and crypto
top-ups don't, bounded by the floor and the window. A Stripe top-up bonus the
user already spent comes off the refund, because the refund's `charge.refunded`
claws that bonus back in full (billing audit F7). A ticked "refund me" rides
to the hook as the `x-char-refund-requested` header (Better Auth's body schema
drops unknown keys), and the hook records `refundRequested` + the split on the
tombstone and posts `account-deletion-refund-requested` through
`alertPaymentAnomaly` (Discord/Sentry, keyed by user id). **Refunds are manual**:
the operator refunds in the Stripe dashboard by the tombstone's
`stripeCustomerRef`; the `charge.refunded` webhook then claws the surviving
wallet back. The Terms' "Prepaid credit" clause is the governing text. Suite:
`npm run test:account-refund`.

**Why a window rather than an immediate wipe:** an abuse report or a chargeback can
surface after the account is gone, and both need the conversation to investigate.
The window bounds that: it is a delay, not indefinite retention (fragility sweep #3).

**The tombstone is the queue.** No separate table: the sweep selects
`deleted_account_audit` docs whose `deletedAt` is past the cutoff and whose
`contentErasedAt` is null, erases, then stamps `contentErasedAt`. That stamp is both
the idempotency predicate and the retry contract — it is written **only** after every
delete for that account succeeded, so a crash mid-erase leaves the row unstamped and
the next tick retries it. Proven by an injected mid-erase failure in
`npm run test:account-erasure`.

**Two traps for anyone extending this:**
- **`vector_memory` has no FK to `chat`.** Its `collection_id` is a chatId by
  convention only, so the chat cascade does not reach it, and it holds raw message
  text. A cascade-only erasure leaves the conversation readable in the embedding store.
- **`character_card` and the character avatar blobs are content-addressed and SHARED** across
  users. Deleting them on account deletion corrupts other users' libraries and
  Discover. Delete the per-user *pointers*, never the cards. Likewise
  `published_character` is deliberately FK-free so the catalog survives a publisher's
  deletion.

Characters, personas and lorebooks are **not** currently erased — whether those
user-authored library assets should also expire is an open product question tracked in
`docs/archive/reviews/open-gaps-2026-07-19.md`.

### 4.4c Active sessions — list is ours, revoke is Better Auth's (fresh-gated)

`/settings/account` lists the caller's sessions through our own
`GET /api/account/sessions` (`withUser` → `listActiveSessions(userId)` in
`src/lib/auth/sessions.ts`: unexpired rows only, scoped by `userId`, ISO dates).
Better Auth's `list-sessions` sits behind `freshSessionMiddleware`, which 403s once
a session's `createdAt` is older than `session.freshAge` (1 day), and `updateAge`
only moves `expiresAt`, so from a session's second day the list never loaded
(VT-118). **Revoking** still goes through Better Auth's `revoke-session`, and
`freshAge` is deliberately unchanged, so revoking a session (and every other
sensitive action) still needs a fresh sign-in (owner decision, 2026-09-29). Cross-user
isolation: `npm run test:account-sessions` (in the CI DB suite list).

### 4.5 SillyTavern — removed

char originally ran a **SillyTavern instance per user** as its inference and
character engine, with an ST account per char user (`src/lib/st.ts`,
`src/lib/auth/st-provision.ts`, and an `ST_USER_SECRET`-derived password).

**None of that exists any more.** ST was fully decoupled: there is no `st`
service in either compose file, no ST module in `src/`, and zero ST HTTP calls.
Characters, secrets, and chats are char-native in Postgres, and inference goes
directly to the provider. The `ST_BASE_URL` / `ST_ADMIN_*` / `ST_USER_SECRET`
env vars are dead — nothing reads them; delete them from any old `.env.local`.

What survives is the **file format**, not the service: chat import/export is
still SillyTavern-JSONL-compatible, cards follow the V2/V3 card spec, and the
prompt templating deliberately mirrors ST's macro conventions.

Full record: `docs/archive/sillytavern-decoupling/decoupling-complete.md`.

### 4.6 Admin user management

- **`src/app/admin/`** — guarded by `requireAdmin()`; lists users (name, email,
  role, status, joined) with disable/enable buttons.
- **`src/app/api/admin/users/route.ts`** — `withAdmin`-guarded; banning a user
  calls Better Auth's `banUser` (ban flag + reason + expiry) **and**
  `revokeUserSessions`, so they are logged out immediately and blocked from
  signing in again. Unbanning is the inverse.
- Better Auth is the **sole** authority for identity, role, and ban — there is no
  second account system to mirror the change to. A banned user's data is retained.

### 4.7 Data migration (historical — completed, script removed)

The one-time pre-auth → multi-user data migration has run and its script
(`scripts/migrate-to-multiuser.mjs`) has been removed. It moved global data into
the first admin's namespaces (`data/*` → `data/users/<adminId>/*`, and ST
`data/default-user/*` → `data/<stHandle(adminId)>/*`), dry-run by default,
idempotent (`data/.migrated` marker), non-clobber. Note that the filesystem
`data/*` layout it targeted has itself since been superseded — structured data
now lives in Postgres (see `docs/README.md`), so this section is retained only as
a record of how the initial multi-user cutover happened.

---

## 5. Security hardening checklist

- ✅ `userId` only from the verified session — never client input.
- ✅ `proxy.ts` gate **plus** per-handler `withUser()` / `withAdmin()` (defense in
  depth). Enforced statically by `npm run test:route-guard`.
- ✅ Cross-tenant reads return **404, not 403/200** (no existence oracle) — falls
  out of `userId`-scoped queries.
- ✅ BYOK keys held in char's own Postgres store, **encrypted at rest**
  (AES-256-GCM, `src/lib/connection/secrets.ts`); still write-only over the wire
  (`redactSettingsForClient`) — the browser never receives a key.
- ✅ Postgres published to loopback only.
- ✅ Same-origin CSRF check on mutating requests + `SameSite=Lax` cookies.
- ✅ Login rate-limiting / lockout (Better Auth, Postgres-backed).
- ✅ Banning a user revokes their live sessions and blocks future logins; their
  data is retained.
- ✅ Two-factor authentication available to all users; **required for admins** —
  an admin without 2FA cannot reach any admin page or `withAdmin` API (§11).
- ✅ The second factor cannot be bypassed: a password-only sign-in for a 2FA
  user yields no usable session (proven by `npm run test:2fa`, §11).

---

## 6. A real bug the isolation tests caught

The cross-user isolation tests surfaced an **intermittent cross-tenant leak**:
under fresh signups, a new user occasionally saw another user's personas.

**Root cause:** `readStore` returned `{ ...DEFAULT_STORE }` on `ENOENT` — a
shallow copy that **shared the same `personas` array instance** as the
module-level `DEFAULT_STORE`. When a user created their first persona (their dir
didn't exist yet → ENOENT default), `createPersona`'s in-place `store.personas.push(...)`
**mutated that shared module-global array**. Every subsequent new user (no dir
yet) then inherited the polluted array. Harmless in single-user mode; a genuine
cross-tenant leak under multi-tenancy.

**Fix:** ENOENT defaults now return a fresh `{ …, personas: [] }` (own array)
every call, in both `personas.ts` and `lorebooks.ts`. Two related caches were
removed for the same class of reason:

- the React `cache()` wrapper on `getSession` (not reliably request-scoped in
  route handlers → could bleed sessions across requests), and
- the global `unstable_cache` in `characters.ts`.

Verified: 12/12 fresh-signup isolation runs pass after the fix.

---

## 7. Configuration

`.env.local` (gitignored; `.env.local.example` documents every var):

| Var | Purpose |
| --- | --- |
| `DATABASE_URL` | Postgres connection (matches docker-compose, port 55432). |
| `BETTER_AUTH_SECRET` | Session signing secret (`openssl rand -base64 32`). |
| `BETTER_AUTH_URL` | Public base URL (cookie domain / secure flags). |
| `BETTER_AUTH_TRUSTED_ORIGINS` | (prod) comma-separated allowed origins. |

> The `ST_BASE_URL` / `ST_ADMIN_HANDLE` / `ST_ADMIN_PASSWORD` / `ST_USER_SECRET`
> vars this table used to list are **dead** — nothing in `src/` reads them (§4.5).
> Remove them from any `.env.local` carried over from before the decoupling.

---

## 8. Running it

```bash
docker compose up -d      # Postgres on 127.0.0.1:55432
npm run db:setup          # Better Auth tables (@better-auth/cli migrate) + Drizzle migrations
npm run dev               # register the first account → admin
```

### Verification

```bash
npm run test:route-guard                # every route is auth-guarded (static)
npm run test:secrets                     # A-cannot-see-B secret isolation
npm run test:character-store             # cross-user character/lineage isolation
npm run test:characters-native          # tenancy at the route layer
```

(Historical: `scripts/test-auth.mjs`, which bootstrapped an authenticated
session for the `context-tests` / `recall-benchmark` harnesses, has since been
removed along with the filesystem-era test flow.)

---

## 9. Status & follow-ups

- The Postgres DB ships **empty**, so the **first registration becomes the
  admin**.
- The pre-auth single-user data cutover is **complete** (its one-time migration
  script has been removed — see §4.7); structured data now lives in Postgres.
- **Follow-up:** wire PostHog `identifyUser` to the session `userId` now that
  auth exists (the analytics provider already has the hook stub).

---

## 10. File map

**New**

- `docker-compose.yml`, `.env.local.example`
- `src/proxy.ts` (since renamed `src/proxy.ts`)
- `src/lib/user-paths.ts`
- `src/lib/auth/{auth.ts,db.ts,current-user.ts,st-provision.ts,client.ts}`
  (`st-provision.ts` since removed with the ST decoupling — §4.5)
- `src/app/api/auth/[...all]/route.ts`
- `src/app/{login,signup}/page.tsx`
- `src/app/admin/{layout.tsx,page.tsx,admin-users-table.tsx}`
- `src/app/api/admin/users/route.ts`
- `src/components/{auth-form.tsx,sign-out-button.tsx}`
- `scripts/{migrate-to-multiuser.mjs,isolation-tests.mjs,test-auth.mjs}` (all
  since removed — one-time migration done; tenancy assertions moved into the
  co-scoped store suites, e.g. `test:secrets` / `test:character-store`)

**Reworked**

- `src/lib/st.ts` — per-handle ST sessions (linchpin of ST isolation at the time;
  **since removed** — ST is gone, §4.5).
- `src/lib/chat/chats.ts` — per-user paths + per-user lock keys.
- `src/lib/characters/characters.ts` — per-user ST client (now char-native storage); dropped
  the leaky cache.
- `src/lib/{settings,personas,lorebooks,chat-archive,chat-trash,character-archive,vector-memory,summariser,import}.ts`
  — `userId` threading; fresh-array ENOENT defaults.
- All `src/app/**` pages + `src/app/api/**` routes — resolve and thread `userId`.
- `scripts/{context-tests,recall-benchmark}.mjs` — authenticated via the
  (since-removed) `test-auth.mjs`; both scripts have since been removed.

---

## 11. Two-factor authentication (2FA)

> **Status:** built on Better Auth's `twoFactor` plugin. Optional opt-in for every
> user; **required for admins**. Tested by `npm run test:2fa` (25 assertions over
> the real HTTP stack, including the security-critical ones).

### Methods

One plugin provides all three; once a user enables 2FA, **all** of them are
available at the challenge — they aren't mutually exclusive:

- **Authenticator app (TOTP)** — the primary method, set up at enroll time
  (`totpOptions`). Enrolling returns an `otpauth://` URI rendered as a QR.
- **Email code (OTP)** — fallback delivered through the existing Resend sender
  (`otpOptions.sendOTP` → `deliverTwoFactorOtp(...)` in `auth/auth-emails.ts`).
  Needs `RESEND_API_KEY`; TOTP and backup codes work without email configured. A
  send failure here is logged (raw detail server-side only) and re-thrown as a
  **generic** error — never the raw provider string. This is deliberately unlike
  the pre-auth reset/verification flows, which **swallow** a failure so the
  response shape can't distinguish a real address from a fake one (anti-
  enumeration); see `auth-emails.ts` and audit item #25.
- **Backup codes** — one-time recovery codes shown once at enroll time.

"Trust this device for 30 days" is offered on the challenge screen (Better Auth
trusted-device cookie).

### Flow

1. **Enroll** (`/settings/account` → `TwoFactorSection`): password (if the
   account has one) → `enable()` returns the TOTP URI + backup codes → scan QR →
   confirm one code (`verifyTotp`) → `twoFactorEnabled` flips true.
2. **Sign-in** (`auth-form.tsx`): on a correct password for a 2FA user, Better
   Auth **withholds the session** and returns `twoFactorRedirect`. The client
   plugin's `onTwoFactorRedirect` (`src/lib/auth/client.ts`) navigates to
   `/two-factor`. The form bails out of its own redirect so it can't race this.
3. **Challenge** (`/two-factor`, `TwoFactorChallenge`): TOTP, emailed code, or
   backup code completes the login and issues the real session.

### Storage

The `twoFactor` table (`secret`, `backupCodes`, `verified`, `userId`) and the
`user.twoFactorEnabled` column are **created by `@better-auth/cli migrate`**
(run via `npm run db:setup`), not by a Drizzle migration — Better Auth owns its
own tables (they're filtered out of drizzle-kit; see
`docs/operations/db-migrations.md`). The TOTP `secret` is encrypted at rest with
`BETTER_AUTH_SECRET`. Type mirrors live in `src/db/schema/auth.ts`.

### Enforcement — the chokepoint

All mandatory-2FA logic lives in **one predicate** in
`src/lib/auth/current-user.ts`:

```ts
// Who MUST have 2FA enrolled (vs. it being optional).
export function twoFactorRequired(user) {
  return user.role === "admin";
}
```

- `requireAdmin()` (pages) redirects an un-enrolled admin to
  `/settings/account?enroll=2fa`.
- `withAdmin()` (API) returns `403 { error: "TwoFactorRequired" }`.
- The enrollment endpoints (`/api/auth/two-factor/*`) are **not** behind
  `withAdmin`, so a blocked admin can still enroll.

> **Extending the requirement (e.g. the planned privacy bundle):** change
> `twoFactorRequired()` — that's the single place. **And** add the same
> `needsTwoFactorEnrollment` check to `requireUserId()` / `withUser()`, because
> those currently do **not** enforce 2FA (only the admin guards do). Without that
> second step, a non-admin mandatory cohort would not actually be gated.

### The Privacy pass cohort (private chats)

- **Buying or renewing the pass requires 2FA**: `purchaseOrRenewPass`
  (`src/lib/privacy/pass.ts`) answers `two_factor_required` (403) before the wallet is touched,
  reading `user.twoFactorEnabled` from the row, not the session cookie cache.
- **Disabling 2FA is refused** while the account holds an active/grace pass or owns any LIVE
  (not trashed, so a deleted chat does not pin 2FA forever) private chat:
  `twoFactorLockedByPrivate` (`src/lib/privacy/entitlement.ts`), called from the Better
  Auth `before` hook on `/two-factor/disable` in `src/lib/auth/auth.ts` (403). It stays refused
  after a lapse while a live private chat exists. Note a user's "Delete" of a private chat is a
  soft delete, which counts as trashed here.
- **`twoFactorRequired()` is unchanged** (still admins only): the pass cohort is gated at the
  purchase and at disable, not at sign-in, so a non-admin is never locked out of the app for
  lacking 2FA. The "second step" above (enforcing in `requireUserId`/`withUser`) was therefore
  not needed. Details: `docs/features/privacy-pass.md`.

### Public reachability

`/two-factor` is in `PUBLIC_PATHS` in `src/proxy.ts` on purpose: at the challenge
step only a short-lived two-factor cookie exists, not a full session, so the auth
gate would otherwise bounce it to `/login` and dead-end the sign-in.

---

## 12. Security invariants for new features — read before adding a route

These are the rules that keep auth and 2FA from being silently bypassed as the
app grows. **A new feature that ignores them creates a hole even though the core
system is correct.**

1. **Never read identity from the request.** `userId` comes only from the
   verified session via the helpers below — never from a body field, query param,
   or path segment (§2 invariant).

2. **Every API route handler is wrapped in `withUser` or `withAdmin`.** Do not
   roll your own session check inside a handler, and do not export a bare
   `GET/POST`. The wrappers pass the verified `userId` as the third arg.

   ```ts
   export const POST = withUser(async (req, ctx, userId) => { ... });   // any signed-in user
   export const GET  = withAdmin(async (req, ctx, userId) => { ... });  // admin + 2FA-enrolled
   ```

3. **Every protected page calls `requireUserId()` (or `requireAdmin()`)** at the
   top — server-side, before rendering anything user-specific.

4. **Admin surfaces go through `requireAdmin` / `withAdmin` only.** Do not check
   `session.user.role === "admin"` by hand: those two helpers are also where 2FA
   enforcement lives, so a hand-rolled role check **silently skips the 2FA gate**.
   - **Admin elevation on a non-admin route:** if an otherwise user-facing `withUser`/`getSession` route has an admin-only branch (e.g. writing an admin setting key, unsafe-format import), gate it with `isActiveAdmin(user)` from `current-user.ts` (admin AND 2FA-satisfied), NOT a raw `role === "admin"` check — `withUser`/`getSession` don't enforce 2FA, so a raw check lets an un-enrolled admin keep the power. Current call sites: `api/settings` (PUT), `api/import/{url,upload}`, `prepare-chat-turn.ts` (rate-limit exemption).
   - **`role`/`twoFactorEnabled` are already typed on `session.user` — never hand-cast them.** The Better Auth `admin` plugin types `role` (`string | null | undefined`) and the `twoFactor` plugin types `twoFactorEnabled` (`boolean | null | undefined`) directly on the session user; `birthdate`/`gender` come from `additionalFields`. Read `session.user.role` **with no cast**. A `session.user as { role?: string }` cast is a bug: it type-checks a typo *and* narrows away `twoFactorEnabled`, so the code can no longer see the 2FA gate (audit item #19). `role` is **`input:false` by construction** (plugin-managed, not an `additionalField`), so it is not user-writable via signup/`updateUser` — do NOT add `role` to `additionalFields` (double-declaration clash). Regression: `two-factor-tests.mjs` §7.

5. **Making something public is a deliberate edit to `src/proxy.ts`.** Add the
   path to `PUBLIC_PATHS` (or an `isPublic` prefix) with a comment saying why.
   That file is the single allowlist; nothing else should "open up" a route.

6. **Validate every request body with zod** via `readJsonBody` before use (see
   `docs/architecture/zod-validation.md`). Auth wrappers gate *who*; zod gates
   *what*. An uploaded IMAGE goes through `readValidatedImage`
   (`src/lib/image-validation.ts`): size cap, magic-byte allowlist, then a full
   sharp decode + re-encode — the route stores its `.bytes`, never the File, so
   a polyglot upload or EXIF/GPS never reaches storage. Bytes this user generated
   on Char are the one verbatim exception (the §10.2 provenance hash must
   survive the creator's multipart apply). The same call then runs the CSAM
   hash screen (`src/lib/images/csam-screen.ts`, L19) — fail-closed: a match is
   quarantined and refused with a generic 422, an outage or misconfigured
   provider refuses with a 503. Card import (`characters/import.ts`) is the only
   other door onto that screen; `npm run test:upload-seam` fails when a
   `formData()` route reaches storage through neither.

7. **To change who must use 2FA, edit `twoFactorRequired()`** (§11) — and gate
   `requireUserId`/`withUser` too if the new cohort isn't admins.

8. **After touching the auth/2FA flow, run `npm run test:2fa`** (and, for
   tenancy, the cross-user store suites: `npm run test:secrets`,
   `test:character-store`, `test:chat-export`, `test:characters-native`). The 2FA suite asserts no
   bypass, single-use backup codes, the admin gate, the email path, and
   trust-device.

9. **`npm run test:route-guard` enforces rules 2 and 4 statically** — it scans
   **`src/app/**/route.ts`** (every route handler, not just `api/` — one can live
   anywhere under `app/`, e.g. `/img/[hash]`) and fails if an admin route handler isn't wrapped in
   `withAdmin`, or if any route exports a handler without referencing an auth
   check (`withUser`/`withAdmin`/`getSession`) and isn't in the explicit public
   allowlist. This is the backstop that keeps a newly-added route from silently
   skipping the gate. A genuinely public new route is added to both that
   allowlist and `PUBLIC_PATHS` in `src/proxy.ts`.

10. **A URL the server will fetch on a user's behalf goes through `src/lib/ssrf.ts`.**
    That is import-by-URL (`safeFetch`) AND the BYOK connection fields a user can
    type — `reverseProxy`, `customUrl`, `azureBaseUrl` (the ONE list:
    `lib/connection/byok-urls.ts`). They are vetted on save (`PUT /api/settings`,
    `POST /api/connection/test` → 400) and again at the inference seam before every
    non-managed call (`assertByokRouting` in `inference/provider.ts`). `managed: true`
    is the only exemption — a catalog credential is operator-configured. Until
    2026-10-07 BYOK was exempt wholesale ("inference legitimately targets localhost",
    the single-user SillyTavern posture), so any user could stream Postgres, GlitchTip
    or the cloud metadata endpoint back through the chat. Local Ollama/LM Studio in
    development: `CHAR_ALLOW_PRIVATE_BYOK=1` (`check:env` refuses it in staging/prod).
    Suites: `ssrf.test.ts`, `byok-urls.test.ts`, `npm run test:inference`.

If you add a route that genuinely must be unauthenticated (a webhook, a health
probe), it still goes through `PUBLIC_PATHS` and must do its own verification
(e.g. signature check) — see the Stripe webhook and `/api/health` precedents in
`src/proxy.ts`.

---

## 13. Gate architecture — every authenticated entry point (and the trap)

> **Why this section exists:** an access-control bug shipped where freshly
> signed-up users skipped the /onboarding age gate. The root cause was structural,
> not a typo: **gates are bound to LAYOUTS / route groups, not to "being
> authenticated."** A route placed outside a gated group inherits no gate. The same
> hole existed in three routes at once (`/`, `/chat`, `/start`). This documents the
> layers so the next route is gated on purpose.

### The layers (defense in depth)

| Layer | File | Enforces | Notes |
| --- | --- | --- | --- |
| Edge | `src/proxy.ts` | session-cookie **presence**; CSRF (same-origin on mutations) | Cookie presence only — NOT validity, NOT onboarding. `PUBLIC_PATHS` bypass it entirely. |
| Group layout | `(app)/layout.tsx` | auth (redirect /login) + 18+ lockout + onboarding + accent theme (gender mapping parked — house blue for all) | Covers all `(app)/*` routes — including `/favorites` (slice 6a) and `/inbox` (slice 6b), which is why those pages needed no gate of their own. |
| Group layout | `(public)/layout.tsx` | 18+ lockout + onboarding (logged-in only) | `/` (Discover), `/u/[handle]` (public profile, slice 1b), `/p/[id]` (persona page, slice 3a), `/s/[id]` (published chat, slice 4a) AND `/c/[id]` (character page, slice 5a) are public for logged-out, gated for un-onboarded logged-in. New public community pages join this group — never a fifth gate mount. |
| Group layout | `chat/layout.tsx` | 18+ lockout + onboarding | Auth itself is enforced downstream by `ChatRoom` (`requireUserId`) + proxy. |
| Page (self-gate) | `start/[id]/page.tsx` | auth + 18+ lockout + onboarding | `/start` is in `PUBLIC_PATHS`, so it MUST self-gate. One logged-out branch renders instead of bouncing: `?to=images` for a LIVE catalog id shows the guest studio (public card + public gallery + the composer; `components/studio/guest-studio.tsx`), reading only what `/c/[id]` already shows logged-out. It never clones, generates or touches a user row — the send navigates to `/login?next=<this URL + ?prompt=>`, and every gate above still runs on the way back. Suite: `test:community-images` "guest studio". |
| Route handler (self-gate) | `img/[hash]/route.ts` | per-image ownership + 18+ lockout; public branch per hash | `/img/*` is in `PUBLIC_PATHS` (it must serve logged-out visitors + OG scrapers), so authorization is PER IMAGE: owner of a non-refused `generated_image` row → private bytes; a hash that is some non-banned user's CURRENT profile avatar (slice 3a, provenance re-verified per request) → public bytes; **everything else is the same 404**. NOT `withUser` — a wrapper would 401 the logged-out reader the route exists for. Slice 5 extends the public branch to `published_image`. `?tile=1` (2026-09-03) and `?view=1` (2026-10-18) select a WebP derivative (`lib/images/derivatives.ts`, written at delivery) and change ONLY which object is streamed — every branch above is identical, and a missing derivative falls back to the master (WebP since 2026-10-27). |
| Route handler (self-gate) | `og/[kind]/[id]/route.tsx` | per-subject liveness; never explicit imagery | The OG link-preview card (community slice 8). `/og/*` is in `PUBLIC_PATHS` because an OG scraper carries **no cookie** and a 307-to-`/login` would unfurl every shared link as a broken image. It renders only LIVE public subjects — unknown, tombstoned and admin-archived all resolve to `null` → **404**, so a taken-down page previews the site default, never what it used to be. It leaks nothing a logged-out visitor cannot already read on the page, and an explicit-flagged subject renders the BLURRED variant (decision 16), decided from stored classification, never from the request. |
| Static (crawler plumbing) | `sitemap.ts`, `robots.ts` | live public pages only | `/sitemap.xml` + `/robots.txt` are in `PUBLIC_PATHS` (slice 8). The sitemap lists only pages a logged-out visitor can read: tombstoned/archived rows are excluded at the query, banned users' profiles are excluded (a ban is the §5 account tombstone, so the profile 404s), the `/i` gallery index appears only while `CHAR_GALLERY` is on (its `/i/<id>` image pages are listed regardless), and no signed-in surface is listed. |
| Route handler (self-gate) | `api/public-avatars/personas/[id]/[seq]/route.ts` | per-row publication state | Published-persona version avatars (slice 3a): a frozen byte copy on the version row, served logged-out. Unknown id/seq, avatar-less versions, and MODERATION-removed personas are the same 404; author tombstones keep serving (pinned snapshots in published chats must keep rendering). Rides the already-public `/api/public-avatars/` prefix. |
| Admin layout | `(app)/admin/layout.tsx` | admin role | Plus `withAdmin` on every admin API. |
| Per-route | `requireUserId` / `requireAdmin` (pages), `withUser` / `withAdmin` (APIs) | auth + 18+ lockout + (admin) + 2FA-for-admins | The real per-request enforcement; APIs re-validate the session. |
| Client overlay | `ConsentGate` in `src/app/layout.tsx` | per-visit 18+ consent modal (session cookie `char_consent`) | Consent UX, NOT a security boundary — covers every route incl. logged-out; exempts `/terms` + `/eighteen-plus`. |

### The 18+ platform invariant (Char is adults-only)

Every account is 18+ **by construction**; there is no conditional "minor mode":

- **Write paths:** `validateBirthdate` (`src/lib/auth/demographics.ts`) rejects
  under-18 dates and is enforced at `/api/onboarding` AND — via the field
  `validator.input` on `birthdate` in `src/lib/auth/auth.ts` — inside Better
  Auth's own `parseUserInput`, which covers the generic
  `POST /api/auth/update-user` endpoint and sign-up field smuggling. Without the
  field validator, any logged-in client could write an arbitrary birthdate
  (this was a real, verified bypass).
- **Immutability:** a `databaseHooks.user.update.before` hook (path-gated to
  `/update-user`) rejects CHANGING a stored birthdate, so a legacy minor can't
  self-age-up. The hook must **throw**, never `return false` — a false return
  makes update-user fall back to `{...session.user, ...input}` when refreshing
  the session cookie, poisoning the cookie cache with the rejected value.
- **Legacy minors:** accounts with a stored under-18 birthdate are locked out via
  `isMinor(user)` — pages 307 to `/eighteen-plus` (proxy-public exit page, no
  user data), APIs 403 `{code:"age_restricted"}` from `withUser`/`withAdmin`
  (plus the same check beside the 401 in the getSession-direct routes:
  settings, import ×2, topup-create). `isMinor` is checked BEFORE
  `needsOnboarding` (a minor missing gender must exit, not see the form).
### The permanent `@handle` (community identity — has ONE writer)

The public `user.handle` (migration 0024) is set-once and has no rename path
anywhere, including admin. Two independent mechanisms, both structural:

- **No client write path at all.** `handle` is declared in
  `user.additionalFields` with **`input: false`**, so Better Auth's
  `parseInputData` *rejects* the field ("handle is not allowed to be set") on
  `POST /api/auth/update-user` and on sign-up field smuggling alike. This is
  deliberately stricter than birthdate's validator + immutability-hook pair —
  there is nothing to validate, because there is nothing to write. Declaring it
  is what puts `handle` on `session.user` (read-only), which is what lets the
  gate predicate stay synchronous.
- **Set-once at the DB.** The single writer is `claimHandle()`
  (`src/lib/community/handles.ts`), called only by
  `POST /api/community/handle` (`withUser` + zod): its `UPDATE … WHERE id = $userId
  AND handle IS NULL` matches zero rows on a second claim (→ 409), and a
  `UNIQUE INDEX ON lower(handle) WHERE handle IS NOT NULL` arbitrates concurrent
  claims (23505 → 409 "taken"). Case-insensitive, so `@Yuki` and `@yuki` are one
  identity. **Read it with `lower(handle)`** — the index is functional, so a bare
  `handle = $1` seq-scans every user (`src/lib/community/handles.ts` has the
  EXPLAIN notes; it is also why availability + suggestions are ONE query).
- **Making `handle` `input: true` would open a write path around the syntax /
  reserved-word / set-once checks.** Don't.
- **After a claim the route expires Better Auth's cached-session cookie**
  (`authCookies.sessionData.name`). Without that, `session.cookieCache` (5 min)
  keeps serving `handle: null` and the onboarding gate bounces the user back for
  minutes after a successful claim.

- **There is no NSFW gate or filter anywhere.** The old `viewerIsAdult()` /
  `nsfw-gate.ts` branches, the After Dark toggle, the reserved `nsfw` tag
  marker and the per-user NSFW prompt addendum are all deleted (2026-09-12).
  The per-visit consent modal is the attestation; declining it exits the
  platform. The only remaining explicit-content label is the image `explicit`
  flag, which drives blurred OG cards and gallery blur for off-platform unfurls.

### The 18+/onboarding gate is enforced in FIVE places

`(app)/layout.tsx`, `(public)/layout.tsx`, `chats/layout.tsx`,
`images/layout.tsx` (the `/images` tree — My images + the private image
viewer — lives outside `(app)` because the viewer needs the rail shell; the
`/chats` shape), and `start/[id]/page.tsx` — via the predicates `isMinor(user)` then
`needsOnboarding(user)` in `src/lib/auth/demographics.ts`. There is **no single
choke point** for pages, so:

> **Every gate redirect carries `?next=<the page asked for>`** (2026-10-11).
> `lib/auth/gate-redirects.ts` is the ONE builder: `loginPath()` for a missing
> or INVALID session (`requireUserId`, `requireAdmin`, the layouts and the
> hand-checked pages — the proxy only checks cookie presence, so an expired
> cookie used to reach a bare `redirect("/login")` and lose the page) and
> `onboardingPath()` for a user who still owes onboarding; `start/[id]` passes
> its own `here` (it carries `?to=&prompt=`), `onboarding/page.tsx` uses the
> pure `returnTo()` for its handle-step self-return. A layout has no URL, so
> `proxy.ts` stamps path + query into the `PATHNAME_HEADER` request header on
> every pass-through — `set`, so a client-sent value is overwritten — and its
> own login bounce builds the same form. The value only ever reaches
> `safeNextPath` on the receiving page. Without this a guest who clicked a
> sidebar feature link, signed up and finished onboarding landed on Discover
> (`/onboarding` defaults `next` to `/`). The login/signup cards also say what
> the sign-in is FOR when `next` names a feature page (`lib/auth/auth-intro.ts`;
> drift guard in `app-nav.test.tsx` — every guest teaser must have copy).
> Suite: `test:onboarding` (`…and carries ?next=`, forged-header, expired-cookie
> and query-preserving probes); `gate-redirects.test.ts`.

> **`needsOnboarding()` now covers THREE facts**: `!birthdate || !gender ||
> !handle`. The community `@handle` joined the existing predicate rather than
> getting a gate of its own — extending the one predicate makes the one-time
> handle prompt inherit all four mounts, so there is no fifth place to forget
> (community architecture §2). `/onboarding` then picks the step server-side:
> demographics first (a stored minor must be locked out before being handed a
> public identity), then the handle. Adding a fourth fact = edit this one
> predicate + add a step branch to `onboarding/page.tsx`; touch nothing else.

- **Adding a new top-level route or route group is the dangerous moment.** Decide
  explicitly: does it need auth? 18+ lockout/onboarding? admin? consent-modal
  exemption? Then wire each gate.
- **Enforce gates in a LAYOUT, not a page.** `redirect()` from a layout emits a
  clean HTTP 307; from a `force-dynamic` page it degrades to a 1-second
  `<meta http-equiv="refresh">` (flashable, unreliable). The one self-gating page
  (`/start`) is a pure redirect pass-through, so the mechanism is moot there.
- **APIs gate auth + the 18+ lockout, not onboarding** — an un-onboarded user
  calling `/api/personas` sees only their own (empty) data, but a stored minor
  gets 403 everywhere (the lockout IS an API concern; onboarding isn't).

### Verified gate matrix (runtime, not code reading)

| State | `/` | `/u/[handle]`, `/p/[id]`, `/s/[id]`, `/c/[id]`, `/i`, `/i/[id]`, `/t/[tag]` | `/characters`, `/settings` | `/chats/*`, `/start/*` | `/admin` | `/api/*` (user) | `/api/admin/*` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Logged out | 200 (Discover) | 200 (public page) | 307 → /login | 307 → /login (`/start/*?to=images` with a live id: 200 guest studio) | 307 → /login | 401 | 401 |
| Authed, not onboarded | 307 → /onboarding | 307 → /onboarding | 307 → /onboarding | 307 → /onboarding | 307 → /onboarding | 200 (own data) | 403 |
| Authed, demographics done, **no handle** | 307 → /onboarding | 307 → /onboarding | 307 → /onboarding | 307 → /onboarding | 307 → /onboarding | 200 (own data) | 403 |
| Stored minor (legacy) | 307 → /eighteen-plus | 307 → /eighteen-plus | 307 → /eighteen-plus | 307 → /eighteen-plus | 307 → /eighteen-plus | 403 age_restricted | 403 |
| Onboarded, non-admin | 200 | 200 | 200 | (200 / notFound) | 307 → / | 200 | 403 Forbidden |
| Admin, no 2FA | 200 | 200 | 200 | 200 | 307 → /settings/account?enroll=2fa | 200 | 403 TwoFactorRequired |
| Admin, 2FA enrolled | 200 | 200 | 200 | 200 | 200 | 200 | 200 |

The `/admin` column covers the whole subtree, `/admin/moderation` (slice 7b)
included — it adds no new gate, and its action route sits under `/api/admin/*`.
Re-probed for that slice across all four relevant states (`npm run
test:moderation-queue` §A).

> ### ⚠ `loading.tsx` above a page destroys that page's HTTP status
> A `loading.tsx` puts its **entire subtree** in a Suspense boundary, so the
> response starts streaming before the page body runs and Next can no longer set
> a status: `notFound()` arrives as **HTTP 200** carrying the not-found body,
> `redirect()` as a 200 plus a client-side navigation. It is not a gate bypass —
> `requireAdmin`/`requireUserId` still run, and refusing a foreign ref stays
> byte-identical to refusing an absent one (§10 A10 holds) — but it is a lie
> about the resource, it breaks crawlers and link checkers, and it silently
> invalidates every HTTP status assertion a suite makes about the page.
>
> This shipped **three** times. `(app)/admin/loading.tsx` was the first (deleted;
> ui-url-inventory §7). `studio/[characterRef]/loading.tsx` and
> `ideas/[ideaRef]/cast/loading.tsx` were the next two, found on 2026-08-22 when
> `test:canonical-parent` could not get a 307 or 308 out of the studio at all —
> and the sweep that followed showed `/characters/<unknown>`,
> `/ideas/<unknown>`, `/personas/<unknown>` and `/lorebooks/<unknown>` had all
> been answering **200** instead of 404 for the same reason.
>
> **`npm run test:route-guard` now fails on it** (invariant 3): no `loading.tsx`
> at or above a page that calls `notFound`/`redirect`/`permanentRedirect`. The
> allowlist takes exact `loading.tsx shadows page.tsx` PAIRS, and the only
> sanctioned reason is a page whose sole navigation call is the unreachable
> `loginPath()` backstop.
>
> **Keeping a skeleton AND a real status: use an `(index)` route group.** A
> group is URL-invisible but a real segment, so a `loading.tsx` inside it covers
> the index and nothing else; the `[id]` sibling sits outside the boundary and
> keeps its 404. `chats/(index)/` and `(public)/(discover)/` already had this
> shape; `characters`, `personas` and `lorebooks` were converted to it on
> 2026-08-22 and kept their skeletons. Adding a route group is a gating moment
> (§13's trap) — these sit inside `(app)`, inherit its gates unchanged, and that
> was re-verified at runtime with `test:onboarding`'s un-onboarded probes rather
> than by reading the tree.
>
> Two cases the group does NOT solve, both worth recognizing:
> - **An index that cannot suspend.** `/ideas` renders a sync server component
>   around a `"use client"` child that fetches for itself, so a `loading.tsx`
>   there would never render. Its old one only ever painted over the
>   `[ideaRef]` pages. Correct answer: no boundary at all.
> - **A boundary whose own children 404** (`ideas/[ideaRef]/cast`). No grouping
>   helps; restoring that skeleton needs an in-page `<Suspense>` around the data,
>   placed after the redirect/404 decisions have run.
>
> Enforce gates in a **layout**, which runs before streaming starts. An admin
> page whose lookup can miss should still prefer its own honest empty state over
> a throw — `/admin/moderation/item`'s "Not in the queue" is the pattern.

`/terms` and `/eighteen-plus` are proxy-public and consent-exempt in every state.
`/u/[handle]` 404s for unknown/invalid/reserved handles and **banned** users (§5
tombstone treatment), resolves case-insensitively with a lowercase canonical, and
serves crawlers the full server-rendered page under the consent overlay (community
architecture §8.1). ⚠ A public content page must have NO loading.tsx/Suspense
boundary above its data lookup — streaming flushes HTTP 200 before `notFound()`
can set the status (that's why Discover's skeleton lives in the nested
`(public)/(discover)/` group).

`/p/[id]` (persona page, slice 3a) shares the `/u/[handle]` column exactly — same
group layout, same seven states, probed by `npm run test:persona-publish`. Its
specifics: resolution is by id only (`[[...slug]]` is decorative — bare/stale
slugs 308 to the canonical, §7.1), `?v=N` renders an old frozen version
read-only, unknown/invalid ids 404, and a TOMBSTONED persona renders its stub at
200 with `noindex` (author/account removals keep the attribution chip; a
moderation removal scrubs it, §5).

`/s/[id]` (published-chat "story" page, slice 4a) shares the same column, probed
by `npm run test:chat-publish`. Its specifics: same decorative-slug 308s (a
title EDIT moves the canonical — decision 20 keeps title/description mutable
while the transcript is frozen), a tombstoned story renders its stub at 200 +
`noindex` (author/account keep attribution — unless the story was published
ANONYMOUSLY, which the tombstone preserves; moderation scrubs), and its
mutations live at `POST /api/community/chats` (publish; `withUser` +
`emailVerifiedGate` + `chat_publish` rate bucket + the B1 gates + the §10.1
chunked screen) and `PATCH|DELETE /api/community/chats/[id]` (meta edit —
re-screened; author tombstone). Per-message reactions/reports use target ids
`publicId:seq` resolved by `community/targets.ts` (tombstoned parent → 404).

`/c/[id]` (character page, slice 5a) shares the same column, probed by
`npm run test:character-publish`. It is the ANCHOR surface — every share link,
search result and internal link about a public character lands here — so the
whole page is server-rendered under the consent overlay (§8.1). Its specifics:
the same decorative-slug 308s (a RENAME moves the canonical, and the `?t=`/`?c=`
sort params ride through the redirect), a tombstoned character renders its stub
at 200 + `noindex`, and — unlike the other three — an **admin-ARCHIVED** row
404s rather than rendering a stub: `archived_at` is the retired unpublish action
(community §3.1), which predates the tombstone contract and was never announced
to anyone, so there is no chain to keep a link in. Reads honour BOTH halves of
`live = archived_at IS NULL AND removed_at IS NULL`.

Its mutation is `POST /api/community/characters/[id]/publish` (`withUser` + zod +
`emailVerifiedGate` + the `character_publish` rate bucket), where `[id]` is the
LINEAGE id and everything that becomes public is re-derived server-side — the
body is empty by design, so there is nothing a client could assert. Gate order:
ownership (a foreign lineage is the same 404 as an unknown one) → tombstoned-
forever 409 → already-public-elsewhere 422 → the §10.2 avatar-provenance gate
422 → the §10.1 MULTIMODAL screen (card text + the avatar in one call,
fail-closed 503). **The admin door (`POST /api/admin/community/characters`, `withAdmin`)
runs the same core**, waiving only the §10.2 provenance gate (grandfathered
curation, §10.2) — never the screen. The same route's **`PATCH`** (also
`withAdmin` + zod) is Discover curation: it features/un-features a live catalog
entry by its PUBLIC id — deliberately not the lineage id the POST/DELETE take,
since an admin curates characters they did not publish.

**Slice 5c added a VIEW; the 2026-08-21 URL cutover promoted it to a ROUTE.**
The image page is `/i/[id]` (it was `/c/[id]?img=<id>`)
— there is no `/i/[id]` and no new `PUBLIC_PATHS` entry — so it inherits the
character page's whole column: the same gates, the same slug 308 (`img` rides
through with `t`/`c`/`h`), the same consent overlay. Its own rules: an image id
that isn't one of THIS character's 404s (a bad share link must say so, not
silently show the character page), a tombstoned publication renders a 200 stub +
`noindex`, and it carries its own `alternates.canonical` so a shared image URL
does not declare the character page as its canonical. Its mutations are `POST
/api/community/images` (`withUser` + zod + `emailVerifiedGate` + the
`image_publish` bucket — the target character is resolved SERVER-side from the
image's subject, never named by the client) and `PATCH|DELETE
/api/community/images/[id]`: PATCH is the character CREATOR's hide (scoped
inside the helper — the publisher and any stranger get the same 404), DELETE is
the PUBLISHER's tombstone and is deliberately NOT behind `emailVerifiedGate`
(removing your own content must never need verification — the comment DELETE's
rule). `/img/[hash]` gained its second public branch: a LIVE `published_image`
hash serves to anyone with `public, max-age=86400`; a tombstoned one is the same
404, and the removal purges the edge.

Slice 5b added the page's second mutation, `POST /api/community/remix`
(`withUser` + zod + `emailVerifiedGate` + the `character_remix` bucket): the body
names the ORIGINAL's public id and everything else — which version is pinned,
whose library the copy lands in — is derived from the session and the live
catalog, so a tombstoned or archived source is the same 404 as an unknown one.
Its 401 is the same load-bearing UX as the fork's (the page's in-place sign-in
prompt). The rename that used to sit beside it (`PATCH /api/characters/[id]`
`{ name }`, `withUser` + zod, foreign/unknown = the same 404) is no longer a
publish resolution: since 2026-09-15 the name is not a distinctness axis, and the
modal hands off to the editor instead. **The H2 distinctness gate lives in the
publish core**, so both publish doors run it; its 422 carries the original and a
rename suggestion because that refusal is meant to be resolved in place.

**Slice 6a adds one signed-in page and one public-page side effect.**
`/favorites` lives in the `(app)` group, so it inherits that layout's whole
column — logged out is a 307 to `/login`, a stored minor hits `/eighteen-plus`,
an un-onboarded user `/onboarding` — and adds `requireUserId()` on top, which is
what scopes the read. It is `robots: noindex` and is NOT in `PUBLIC_PATHS`. Its
mutation is `POST /api/community/favorites` (`withUser` + zod + the `favorite`
rate bucket + the live-target check) and it is **the one community mutation
deliberately NOT behind `emailVerifiedGate`** — §9 exempts favorites, because
they expose no count, notify nobody and feed no ranking. Its response is
`{ favorited }` and nothing else: an API that never sends a total is one nobody
can build a public count on.

The side effect is **view counting**: the four public pages record a view during
their own render (`recordView` in `community/views.ts`), not from a client
beacon — so no new public mutation endpoint exists and views count with
JavaScript off. One view per (viewer, target) per 24 h, keyed by userId or a
SALTED IP hash (`hashIp`, never a raw IP), the author's own views excluded, and
announced crawlers skipped by user agent so `/c/[id]`'s deliberate indexability
(§8.1) doesn't inflate the ranking currency. Probed by
`npm run test:community-favorites`.

**Slice 6b adds one signed-in page and no new API route at all.** `/inbox`
lives in the `(app)` group like `/favorites`, so it inherits that layout's whole
column (logged out → 307 `/login`, stored minor → `/eighteen-plus`, un-onboarded
→ `/onboarding`) and adds `requireUserId()`, which is what scopes the read. It
is `robots: noindex` and NOT in `PUBLIC_PATHS`. There is no mutation endpoint
because **reading is a side effect of the page's own render** (`markAllRead`,
after the list is read) — the same posture as 6a's view counter, so nothing new
can be POSTed at, and the inbox clears with JavaScript off. The notification
WRITES are all server-side, inside the existing slice 3–5 actions; every one of
them already runs behind its own `withUser` + zod + rate-limited route.

Two things to keep true when touching notifications: every read in
`community/notifications.ts` is `user_id`-scoped (a notification is private user
data pointing at a public id), and the ACTOR is dropped for `reacted`
(decision 17) and for an anonymous publisher — both centrally in `notify()`, not
at the call sites, so a new call site cannot leak an identity by passing one.
Probed by `npm run test:community-notifications`.

**Slice 6c adds two PUBLIC pages and, again, no API route.** The gallery (`/i`
since the URL cutover; `/gallery` before it) and
`/t/[tag]` join the public column above — same `(public)` group, same six states,
probed by `npm run test:community-browse`. Both are pure reads with no mutation
of their own, so the only new wiring is two `PUBLIC_PATHS` prefixes (each with
its rationale comment) and, for the gallery, one extra gate:

- **The `/i` gallery is additionally behind the `CHAR_GALLERY` launch flag** (default
  OFF), enforced by the PAGE as a plain `notFound()`. It is deliberately NOT
  enforced in `proxy.ts`: that file is the public/private allowlist, not a
  feature-flag registry, and bouncing to `/login` would tell a visitor the
  surface exists. Off means indistinguishable from a route that never shipped —
  asserted by a second server boot in the suite, since the flag is environment.
- **`/t/[tag]` is NOT flag-gated**, on purpose: every tag chip on the platform
  links there, and a flag that turned those into dead links would be worse than
  no flag. A tag that normalizes to nothing (`/t/---`) or a malformed segment is
  a 404; an empty but well-formed tag is a **200** with its own empty state plus
  `noindex` (§8.1's thin-content rule — never a content-rating one), and any
  non-canonical spelling 308s to `tagKey()`'s form.
- The **sidebar entry** is a third, independent gate: the flag AND 24 live
  published images. It is resolved server-side per AppNav mount (all three) and
  passed as a prop, exactly like 6b's unread count — a shell change made in one
  mount only is how the three silently diverge.

One content rule worth keeping straight when touching the gallery: an image
HIDDEN by the character's creator is still in the GLOBAL gallery (decision 19's
hide is page curation, not removal); only `removed_at` excludes. And liveness of
the owning character is an INNER JOIN in the feed query, not a filter against the
cached Discover payload — an archived character's images must stop tiling
immediately, not after a cache window, because the tile's only destination is
that character's page.

Two page-adjacent gates worth re-probing when touching this area:
`/start/[id]?v=N` clones a specific published VERSION (decision 18), and an
out-of-range or tombstoned version is a 404, never a silent fall back to the
latest; and `/api/public-avatars/[cardId]` now serves ANY published version's card
(the timeline renders old avatars and old versions stay chattable), so its gate
is the same widened predicate the chat-publish B1 gate uses —
`publishedCharacterForCard()` in `characters/published-catalog.ts`, the single
source both call.

Slice 4b added two more mutations reachable from that same page, both
`withUser` + zod + `emailVerifiedGate` + their own rate bucket:
`POST /api/community/chats/[id]/fork` (fork bucket) and
`POST /api/community/comments` / `DELETE /api/community/comments/[id]`
(comment bucket; the DELETE is deliberately NOT email-gated — removing your own
content must never need verification). A **401 on either is load-bearing UX**,
not just a rejection: it is what makes the page's in-place sign-in prompt appear
(§8's "no anonymous mutations"), so a change that turned it into a redirect would
break the logged-out reader's only way forward. The `comment` report target kind
resolves THROUGH its parent (a comment on a tombstoned story is not reportable),
one level only — `COMMENT_TARGET_KINDS` excludes `comment`, so the recursion in
`targets.ts` is bounded by the union rather than by a depth counter. The fork
writes a PRIVATE chat, so the room it lands in inherits `chat/layout.tsx`'s gates
like any other chat, and the provenance banner is a `userId`-scoped read
(another account's chat id resolves to nothing).

`/img/[hash]` (community slice 2a) is proxy-public and self-authorizing, so it is
not a column above: the owner of the image gets 200 in every signed-in state
except **stored minor** (404 — the 18+ invariant holds for private bytes), and —
since slice 3a — a hash that is some user's current, provenance-verified profile
avatar serves 200 to EVERYONE (public imagery, `public, max-age=86400`); every
other case 404s, including logged out. The one thing to re-probe when
touching it: a cookie-less request must REACH the route (404/200) and never 307 to
`/login` — that redirect would mean the `PUBLIC_PATHS` entry regressed and every
public image + OG scrape would break.

Regression coverage: `npm run test:onboarding` (the gate across routes + states,
the 18+ write-path floor incl. the update-user bypass + immutability + sign-up
smuggle, the minor lockout, the consent-modal SSR marker, and the whole `@handle`
story — gate mounts while `handle IS NULL`, set-once + case-insensitive
uniqueness, cross-user isolation, no Better-Auth write path, cookie-cache
invalidation),
`npm run test:profile` (the whole `/u/[handle]` column: all seven states, the
404s incl. banned + malformed encoding, zero-private-data, crawlability +
adult self-labels, the display-name edit route incl. its cookie-cache expiry,
and Discover creator attribution),
`npm run test:images` (the `/img/[hash]` 404 family + the logged-out
reachability proof + the provenance gate),
`npm run test:persona-publish` (the `/p/[id]` column across all seven states,
the publish route's gates — 401/403-unverified/404-foreign/422s/409/503 —
version immutability, tombstone rendering, the §10.2 avatar + profile-avatar
gates, and the `/img` public profile-avatar branch),
`npm run test:chat-publish` (the `/s/[id]` column across all seven states, the
chat publish gates, transcript freeze/no-leak, anonymity incl. the unlinked
persona chip, chunked-screen coverage, and the tombstone family),
`npm run test:character-publish` (the `/c/[id]` column across all seven states,
the publish route's gates — 401/403-unverified/404-foreign/422-avatar-gate/
422-already-public/422-screen-refused/409-no-changes/409-removed/503 — the §10.2
provenance matrix incl. a refused or foreign generated image, version
chattability via `/start?v=`, the widened B1 chat-publish gate, archived-vs-
tombstoned reads, the migration backfill's idempotency, and character reactions
+ comments),
`npm run test:community-images` (the image-publish gates —
401/403-unverified/404-foreign-or-refused/422-character-not-public/409-duplicate/
409-removed-forever — `/img`'s published branch, creator-hide scoping, the
delete→tombstone byte matrix, and the §10.4 offer-never-push invariant),
`npm run test:chat-fork` (the fork + comment mutations' gates —
401/403-unverified/400-bad-branch/404-tombstoned-source/422-character-gone —
fork version pinning, branch-point truncation, the comment one-level rule, the
removed placeholders, and cross-user isolation of a fork's provenance),
`npm run test:route-guard` (every API auth-guarded), `npm run test:2fa` (the 2FA
+ admin gates), and `safe-redirect.test.ts` (open-redirect). Re-probe this matrix
at runtime whenever a route group is added.

---

## 14. Patch posture & known CVEs

The edge gate (`src/proxy.ts`) is **never the sole gate** — every route handler
re-validates independently (`requireUserId` / `withUser` / `withAdmin`; APIs
resolve identity from the verified session). This defense-in-depth is what makes
edge-layer CVEs non-catastrophic here: even if the proxy were bypassed, a request
still hits the per-handler guard and is rejected before touching data. Keep it
that way (it's a `CLAUDE.md` invariant, enforced by `npm run test:route-guard`),
and keep Next.js on a current patch release.

### CVE-2025-29927 — Next.js middleware authorization bypass — NOT AFFECTED

A crafted `x-middleware-subrequest` header could skip middleware/proxy execution
on unpatched Next.js. Affected: `<12.3.5`, `<13.5.9`, `<14.2.25`, `<15.2.3`
(fixed by validating the header against a per-build random value).

- **This app runs Next.js 16.2.9** — well past the patch.
- **Verified at runtime:** every exploit payload (`middleware`, `src/middleware`,
  `src/proxy`, `pages/_middleware`, repeated-segment form) sent at `/characters`,
  `/api/personas`, `/api/admin/users` stayed gated (307 → /login, 401) —
  identical to the no-header control. No bypass.
- **Even if it weren't patched**, the per-handler guards above would still block
  data access — the proxy is an optimistic first check, not the only one.

Refs: [NVD CVE-2025-29927](https://nvd.nist.gov/vuln/detail/CVE-2025-29927) ·
[Vercel postmortem](https://vercel.com/blog/postmortem-on-next-js-middleware-bypass).

To re-check after a Next.js upgrade, re-run the exploit probe:

```bash
for p in middleware src/middleware src/proxy pages/_middleware; do
  curl -s -o /dev/null -w "%{http_code}\n" -H "x-middleware-subrequest: $p" \
    http://localhost:3000/api/personas   # expect 401 (not 200)
done
```
