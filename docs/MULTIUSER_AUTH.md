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
| char app-data tenancy | **Filesystem namespacing** `data/users/<userId>/` | Keeps the battle-tested JSON storage + locking code; lowest-risk migration. |
| ST tenancy | **One ST account per char user** | Reuses ST's per-directory isolation for characters + secrets; ST stays a localhost engine. |
| Registration policy | **First user = admin**, then open signup | Simple bootstrap; admin can disable accounts afterwards. |

### The single invariant that guarantees isolation

> **Identity is always derived server-side from the verified session — never from
> a request body, query param, or path.** Every data path is scoped by that
> server-derived `userId`. There is no code path where one user can name another
> user's id.

---

## 3. Trust boundaries

```
Browser ──(Better Auth session cookie)──► Next.js ──(per-user ST login)──► SillyTavern (127.0.0.1)
            middleware + per-handler guard     data/users/<userId>/           data/<stHandle>/
```

1. **Browser → Next.js** — Better Auth session cookie. `middleware.ts` gate +
   per-handler `requireUserId()` (defense in depth).
2. **char app data** — filesystem namespace `data/users/<userId>/…`.
3. **ST data** — per-user ST account; per-handle session in `st.ts`; ST on
   loopback only.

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
  - `databaseHooks.user.create.before` → **first user becomes admin**.
  - `databaseHooks.user.create.after` → provisions the user's ST account.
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
  wrapped in React `cache()`; see §6).
- `requireUserId()` — pages: returns `userId` or redirects to `/login`.
- `requireUserIdApi()` / `withUser()` — route handlers: returns `userId` or 401.
- `requireAdmin()` / `requireAdminApi()` — admin-only (redirect / 403).

Rule: every data-layer function takes `userId` as its **first parameter** —
explicit threading, so omissions are compile errors and the boundary is
greppable.

### 4.3 Middleware — `src/middleware.ts`

- Gates all routes except `/login`, `/signup`, `/api/auth/*`, static assets.
- Optimistic session-cookie check (Edge-safe, no DB); redirect pages → `/login`,
  return 401 JSON for `/api/*`.
- **CSRF**: rejects cross-origin state-changing requests (Origin ≠ host → 403).

### 4.4 Per-user filesystem tenancy

- **`src/lib/user-paths.ts`** — `userDataDir(userId)` → `data/users/<userId>`,
  with a strict `^[A-Za-z0-9_-]+$` guard (kills traversal).
- Threaded `userId` through `chats.ts`, `settings.ts`, `personas.ts`,
  `lorebooks.ts`, and the `chat-archive` / `chat-trash` / `character-archive`
  registries — plus every route handler and server-component caller.
- In `chats.ts`, the per-key write-lock keys are **namespaced per user**
  (`lockKey(userId, …)`) so one tenant's locks can't collide with another's.

### 4.5 Per-user SillyTavern sessions

- **`src/lib/st.ts`** — reworked from one global session to a **per-handle
  session map**; real login per ST account (cookie + per-session CSRF).
  Exposes `stForUser(handle, password)` and `stAdmin()`.
- **`src/lib/auth/st-provision.ts`**:
  - `stHandle(userId)` = `char-<slug(userId)>`.
  - `stPassword(userId)` = `HMAC-SHA256(userId, ST_USER_SECRET)` — derived, never
    stored (char recomputes it to log in as the user).
  - `ensureStUser()` — idempotent admin provisioning (signup hook + lazy
    first-touch fallback).
  - `stForCurrentUser(userId)` — the user's bound ST client.
- All ST-touching code (`characters.ts`, `vector-memory.ts`, `summariser.ts`,
  `import.ts`, the connection/chat routes) now goes through the per-user client.
- **Removed** the `unstable_cache` in `characters.ts` — a process-global cache
  would have served one user's character list to another.
- ST runs with `enableUserAccounts: true`; ST's built-in passwordless
  `default-user` serves as the admin account char uses to provision.

### 4.6 Admin user management

- **`src/app/admin/`** — guarded by `requireAdmin()`; lists users (name, email,
  role, status, joined) with disable/enable buttons.
- **`src/app/api/admin/users/route.ts`** — `requireAdmin`-guarded; disable =
  Better Auth `banUser` **and** mirror `POST /api/users/disable` to ST; enable =
  the inverse.
- Better Auth is authoritative for identity/role/ban; ST disable is a mirrored
  side effect (belt-and-suspenders).

### 4.7 Data migration — `scripts/migrate-to-multiuser.mjs`

Moves the pre-auth global data into the first admin's namespaces:

- `data/*` → `data/users/<adminId>/*`
- ST `data/default-user/*` → `data/<stHandle(adminId)>/*` (merged)

Dry-run by default (`--apply` to execute), idempotent (`data/.migrated` marker),
non-clobber (never overwrites an existing target file). Resolves the admin from
the earliest Postgres `user` row, or `--admin-id`.

---

## 5. Security hardening checklist

- ✅ `userId` only from the verified session — never client input.
- ✅ Middleware gate **plus** per-handler `requireUserIdApi()` (defense in depth).
- ✅ Cross-tenant reads return **404, not 403/200** (no existence oracle) — falls
  out of filesystem scoping.
- ✅ BYOK keys isolated in each user's own ST secrets store; still write-only over
  the wire (`redactSettingsForClient`).
- ✅ ST bound to `127.0.0.1` (`listen: false`); Postgres published to loopback
  only.
- ✅ Same-origin CSRF check on mutating requests + `SameSite=Lax` cookies.
- ✅ Login rate-limiting / lockout (Better Auth, Postgres-backed).
- ✅ Disabling a user revokes their session, blocks login, and disables their ST
  account.

---

## 6. A real bug the isolation tests caught

`scripts/isolation-tests.mjs` surfaced an **intermittent cross-tenant leak**:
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
| `ST_ADMIN_HANDLE` / `ST_ADMIN_PASSWORD` | ST admin account char uses to provision users (dev: `default-user`). |
| `ST_USER_SECRET` | HMAC key to derive each user's ST password (`openssl rand -hex 32`). |
| `BETTER_AUTH_TRUSTED_ORIGINS` | (prod) comma-separated allowed origins. |

---

## 8. Running it

```bash
docker compose up -d                                          # Postgres on 127.0.0.1:55432
npx @better-auth/cli migrate --config src/lib/auth/auth.ts    # create auth tables
# Ensure ST runs with enableUserAccounts: true (set in st/config.yaml), on 127.0.0.1:9779
npm run dev                                                   # register the first account → admin
```

### Verification

```bash
node scripts/isolation-tests.mjs        # A-cannot-see-B assertions (needs app + ST up)
node scripts/migrate-to-multiuser.mjs   # dry-run the legacy-data migration
```

`scripts/test-auth.mjs` bootstraps an authenticated session for the
`context-tests` / `recall-benchmark` harnesses (they now require auth + a
`TEST_CHARACTER` in the test user's library).

---

## 9. Status & follow-ups

- The Postgres DB ships **empty**, so the **first registration becomes the
  admin**.
- The pre-auth single-user data is **preserved on disk** (chats, settings,
  personas, ST characters). Run `scripts/migrate-to-multiuser.mjs --apply`
  **after** registering the real first-admin account to import it.
- **Follow-up:** wire PostHog `identifyUser` to the session `userId` now that
  auth exists (the analytics provider already has the hook stub).

---

## 10. File map

**New**

- `docker-compose.yml`, `.env.local.example`
- `src/middleware.ts`
- `src/lib/user-paths.ts`
- `src/lib/auth/{auth.ts,db.ts,current-user.ts,st-provision.ts,client.ts}`
- `src/app/api/auth/[...all]/route.ts`
- `src/app/{login,signup}/page.tsx`
- `src/app/admin/{layout.tsx,page.tsx,admin-users-table.tsx}`
- `src/app/api/admin/users/route.ts`
- `src/components/{auth-form.tsx,sign-out-button.tsx}`
- `scripts/{migrate-to-multiuser.mjs,isolation-tests.mjs,test-auth.mjs}`

**Reworked**

- `src/lib/st.ts` — per-handle ST sessions (linchpin of ST isolation).
- `src/lib/chats.ts` — per-user paths + per-user lock keys.
- `src/lib/characters.ts` — per-user ST client; dropped the leaky cache.
- `src/lib/{settings,personas,lorebooks,chat-archive,chat-trash,character-archive,vector-memory,summariser,import}.ts`
  — `userId` threading; fresh-array ENOENT defaults.
- All `src/app/**` pages + `src/app/api/**` routes — resolve and thread `userId`.
- `scripts/{context-tests,recall-benchmark}.mjs` — authenticate via `test-auth.mjs`.
