# char

Multi-user, self-hosted character-chat app. A self-contained Next.js app backed by
Postgres — inference, secrets, vector memory, and character storage are all char-native
(no external engine). Users chat with AI characters using their own provider key (BYOK)
or char's metered managed inference (prepaid wallet).

> **This README is written for AI coding/deploying agents.** It's a map: read the
> golden rules, then jump to the doc for your task. Don't infer process from code when a
> doc below states it.

---

## Start here (agent orientation)

**Your task → where to go:**

| If you're asked to… | Read / run |
| --- | --- |
| **Deploy to production** | **`docs/operations/deployment.md`** (authoritative, step-by-step). Validate first: `npm run check:env`. |
| Run/develop locally | "Local development" below + `docs/architecture/auth.md` (§8 Running it) |
| Understand billing/payments | `docs/architecture/payments-billing.md` + `npm run test:billing` |
| Change env / config | `.env.local.example` (dev) / `.env.production.example` (prod) — every var is documented inline |
| Back up / restore | `docs/operations/backups.md` + `docs/operations/deployment.md` §10 |

**Golden rules (violating these breaks things):**

1. **Before any prod deploy, run `npm run check:env`** and fix every `✗`. It is a hard
   gate — it rejects dev-only flags and bad/missing config.
2. **`NEXT_PUBLIC_*` vars are baked at image build time.** Changing one needs a
   **rebuild** (`up -d --build`), not just a restart. This is the #1 "feature didn't show
   up" bug. All other vars are runtime (`up -d`).
3. **Never set dev-only flags in production**: `CHAR_FAKE_INFERENCE`,
   `CHAR_PROMPT_INSPECTOR`, `CHAR_IMPORT_MODERATION=off`. `check:env` fails if they're present.
4. **Money source of truth is the `wallet_ledger` table.** The `usage_event` log is
   best-effort (can diverge) — reconcile billing from the ledger only.
5. **Don't `next build` against a running `next dev`** (shared `.next`). Verify with
   `npx tsc --noEmit` + `npm run lint` instead.
6. **Secrets live in `.env.local` / `.env.production` (gitignored).** Never commit them.
7. **The standard deploy is ONE compose file: `-f docker-compose.prod.yml`.** Error
   monitoring (GlitchTip) is a separate **opt-in overlay** — `docker-compose.glitchtip.yml`.
   Only touch it if you were explicitly asked to enable monitoring; then append
   `-f docker-compose.glitchtip.yml` to **every** `docker compose` command (deploy, updates,
   `ps`, `logs`). If monitoring wasn't requested, ignore that file completely — it is **not**
   part of a normal deploy and nothing breaks without it.
8. **The Langfuse trace platform is a second opt-in, off by default.** A separate compose
   project (`docker-compose.langfuse.yml`, `-p char-langfuse`) + the `CHAR_PROMPT_PLATFORM`
   switch. With the switch blank/`fake` the app makes **zero** Langfuse calls — leave it
   off unless explicitly asked to enable it, and never point it at `*.langfuse.com`
   (`check:env` fails the deploy). Full runbook: `docs/operations/deployment.md` §8.

---

## Architecture

```
client ──► host nginx (TLS) ──► char-app (Next.js, :3000) ──► char-postgres (auth + billing + usage + vectors, internal)
```

- **char-app** — Next.js (App Router). The only publicly exposed container, and the
  whole application: it runs inference directly against providers (Vercel AI SDK), holds
  the encrypted BYOK secret store, the content-addressed character store, and the local
  embedder for vector memory. Managed metered inference uses char's own OpenRouter key.
- **char-postgres** — Better Auth tables + billing/usage tables + pgvector vector memory.
  Internal only.
- **Per-user data**: encrypted BYOK secrets live on the filesystem under `data/`
  (+ instance config in `data/admin-settings.json`). Almost everything else —
  chats, personas, lorebooks, billing, usage, vector memory, the character store,
  and (since fragility audit #16) the **avatar image blobs** (`character_avatar` +
  `persona.avatar_blob`, Postgres `bytea`) — lives in Postgres. `data/` now holds
  mostly config/seed (pre-cutover avatar files linger only as a rollout read-fallback).

State lives in: Postgres (incl. avatars now) and the `char-data` volume — the
Postgres dump is the authoritative avatar backup. Back up both; see
`docs/operations/deployment.md` §10.

## Repo layout

| Path | What |
| --- | --- |
| `src/app/` | Next.js routes — pages + `api/` route handlers |
| `src/lib/` | Core logic: `auth/`, `billing/` (wallet, stripe, pricing, rate limit), `usage-log.ts`, prompt composer, settings |
| `src/middleware.ts` | Auth gate + CSRF — the security perimeter; new public routes must be allowlisted here |
| `scripts/` | Dev/test/ops scripts (tests, `check-env.mjs`) |
| `docs/` | All long-form docs, grouped by status & topic — see [`docs/README.md`](docs/README.md) (operations, architecture, features, roadmap, characters, archive) |
| `docker-compose.prod.yml`, `Dockerfile` | Production stack |

## Local development

Requires Docker (for Postgres, on the `pgvector` image) and Node ≥ 20.

```bash
cp .env.local.example .env.local      # fill in secrets (see the file's inline docs)
docker compose up -d                  # Postgres (pgvector) on 127.0.0.1:55432
npm run db:setup                      # one-time: Better Auth tables, THEN Drizzle migrations (in order)
npm run dev                           # http://localhost:3000 — first signup = admin
```

All app tables — including billing/usage (`wallet`, `wallet_ledger`, `payment_*`,
`usage_event`, `clawback_review`, `chat_rate_hit`, …) — are owned by **Drizzle
migrations** in `migrations/`, applied by `db:setup` (and at boot, fail-fast).
See [docs/operations/db-migrations.md](docs/operations/db-migrations.md) for the
bootstrap order, rollback, and status commands.

## Quality gates & tests

```bash
npx tsc --noEmit          # typecheck
npm run lint              # eslint
npm run test:billing      # pricing (pure) + fake-inference + wallet-DB unit suites
npm run audit:billing     # live end-to-end billing audit (needs a configured running server)
npm run test:context      # prompt-composition tests
npm run test:personas     # persona suite
npm run check:env         # validate .env.production before deploy
```

`npm run audit:billing` and the `*-tests.mjs` HTTP suites need a running dev server and
specific env (see each script's header comment).

## Deployment (summary — full guide in `docs/operations/deployment.md`)

```bash
cp .env.production.example .env.production   # fill EVERY CHANGE_ME
npm run check:env                            # MUST pass (fix all ✗) before building
docker compose --env-file .env.production -f docker-compose.prod.yml up -d --build
# then: one-time auth migrate, point nginx at 127.0.0.1:3000, first signup = admin
```

The command above is the **complete** standard deploy — one compose file, no monitoring.
Error monitoring is optional and self-contained in `docs/operations/deployment.md` §8 (golden rule 7);
don't add it unless asked.

**If metered billing is on**, also: set a **hard monthly spend cap on the OpenRouter key**
(the wallet caps each user, not char's total bill), use **live** Stripe keys + enable
**Stripe Radar**, and review chargebacks/negative balances in `/admin/billing` → **Risk**.

## Key environment variables

Full inline docs in the `.example` files. Required for any deploy: `POSTGRES_PASSWORD`,
`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`. Notable optional ones:

| Var | Purpose |
| --- | --- |
| `CHAR_SECRETS_KEY` | Encrypts BYOK provider keys at rest (`openssl rand -hex 32`). Falls back to `BETTER_AUTH_SECRET`; keep stable or stored keys become undecryptable |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Wallet top-ups (live keys in prod) |
| `OPENROUTER_MANAGED_KEY` + admin "Metered billing" toggle | Managed metered inference |
| `CHAT_RATE_PER_MIN` / `CHAT_RATE_PER_DAY` | Per-user `/api/chat` rate limit (def 30 / 2000; admins exempt) |
| `TURNSTILE_*`, `RESEND_API_KEY` / `EMAIL_FROM`, `DISCORD_*`, `NEXT_PUBLIC_POSTHOG_*` | Bot protection, email, Discord login/funnel, analytics |
| `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN`, `GLITCHTIP_*` | Optional self-hosted error monitoring (GlitchTip overlay). Blank = off. See `docs/operations/deployment.md` §8 |
| `CHAR_PROMPT_PLATFORM`, `LANGFUSE_HOST` / `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` | Optional self-hosted Langfuse trace platform (server-only keys). Blank/`fake` = off. Host must be your own instance, never `*.langfuse.com`. See `docs/operations/deployment.md` §8 |

See `docs/` for everything else.
