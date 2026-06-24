# Rebranding plan: `loob.chat` → `char.chat`

> **STATUS — EXECUTED (full rebrand, data-loss accepted).** All in-repo `loob` → `char`
> applied across 114 text files + file/dir renames (`char-catalog.ts`, `char-health.ts`,
> `char-models` API + admin routes, `char-models.yaml`). Includes the compat-sensitive
> bucket D: cookie prefix (`char` — logs everyone out), ST handle prefix (`char-` — old
> `st/data/loob-*` accounts orphaned, new logins provision `char-*`), managed-model ids
> (`char-prime`/`char-rp`/`char-saga`, `char-fast`/`char-smart`), chat-export format
> (`char.chat-export`), docker service/volume names, `CHAR_*` env vars. New favicon
> `src/app/icon.svg` + enriched metadata added. `tsc`, `next lint`, and the billing /
> catalog / connection-picker / chat-export / lorebook suites all pass.
>
> **NOT changed (deliberate):** the gitignored local `.env.local` (still points at the
> running `loob-postgres` + local ST, so local dev keeps working) and the 80 orphaned
> `st/data/loob-*` dirs. **Still required (out of repo):** the external cutover checklist
> below, and — if you want local dev on char naming too — recreate the local Postgres + ST
> with char names (wipes local DB/ST).


Goal: rename the platform from **loob** to **char** everywhere a human sees it —
UI, emails, the icon/wordmark, the domain, docs — while NOT renaming the internal
identifiers that, if touched, strand existing user data or break in-flight state.

Scope of the search: **~777 textual "loob" occurrences across 104 files** (excluding
`st/data/`, `node_modules/`, `data/`, `backups/`). They fall into four buckets with
very different risk profiles. The whole job is deciding which bucket each one is in.

---

## TL;DR — what's safe vs. what's dangerous

| Bucket | What | Risk | Action |
|---|---|---|---|
| **A. User-facing brand** | Wordmark "loob", "Loob — Character Chat", emails, error copy, age-gate, model display names | None | Rename freely |
| **B. Domain** | `loob.chat` in env/docs/docker/nginx, OAuth + Stripe + GlitchTip URLs | None in code; external coordination required | Rename + external checklist |
| **C. Internal identifiers (cosmetic)** | package name, code symbols, file/dir names, docker service names, npm scripts, comments | Low (build/dev only) | Rename in a separate pass |
| **D. Compat-sensitive identifiers** | **ST account handle prefix**, managed-cred handle, chat-export format string, localStorage/cookie keys, managed-model `id`s, docker **volume** names | **HIGH — data loss / state reset** | **DO NOT rename** (or migrate explicitly) |

The single most important finding: **`loob-` is a live data namespace, not just branding.**
See bucket D.

---

## Bucket A — User-facing brand strings (rename freely)

These are seen by users and carry zero data dependency.

**Wordmark + title**
- `src/app/layout.tsx:9` — `title: "Loob — Character Chat"` → `"Char — Character Chat"`
- `src/components/app-nav.tsx:254` — wordmark `<span>loob</span>` → `char`
- `src/components/app-footer.tsx:114` — wordmark `loob`; `:192` — `© 2026 loob`; `:117` blurb
- `src/app/(public)/page.tsx:92` — landing wordmark `loob`

**Social row labels** (`src/components/app-footer.tsx:31-33`)
- "loob on X" / "loob on Reddit" / "loob on GitHub" → "char on …"

**Discord copy** (community-facing)
- `app-footer.tsx:153`, `app-nav.tsx:231,303` — "Join the loob Discord"
- `discord-invite-modal.tsx:81,91,94` — "Join the loob Discord", "The community is where loob happens"
- `discord-showcase.tsx:47,51,81` — "in the loob Discord", "loob community"

**Emails** (`src/lib/email/templates.ts` — 16 refs, all display copy)
- Subjects: "Reset your loob password", "Verify your loob email", "Your loob top-up of …", "Your loob balance is running low"
- Bodies: "Welcome to loob!", "join the loob community on Discord", "your loob balance", etc.

**Error / product copy**
- `src/lib/upstream-error.ts:48,49` — "Loob couldn't reach the model service…"
- `src/components/discover/age-gate-modal.tsx:61` — "Some characters on Loob are made for adults…"
- `src/app/(app)/connection/page.tsx:40` — "Loob keeps your key server-side…"
- `connection-form.tsx` — "(Loob)" key labels, "minted for Loob", catalog copy

**Managed-model DISPLAY names** (safe — these are labels, not ids)
- `data/loob-models.yaml` + `.example.yaml`: `name: Loob Fast` → `Char Fast`, `name: Loob Smart` → `Char Smart`
- Provider label `src/lib/providers.ts:127` — `label: "Loob"` → `"Char"`
- `providers.ts:93` — `"X-Title: Loob"` (OpenRouter attribution header) → `"Char"`
- `model-picker-dialog.tsx:261` — `label: "Loob — managed"` → `"Char — managed"`
- Admin "Loob models" tab heading (`admin/loob-models/loob-models-view.tsx`, `admin-tabs.tsx`)

> ⚠️ Do **not** change the model **`id`** fields (`loob-fast`, `loob-smart`) — those are
> persisted in each user's saved connection/settings. See bucket D.

---

## Bucket B — The domain (`loob.chat` → `char.chat`)

In-repo (safe to edit; they're examples/defaults):
- `.env.production.example` — `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `EMAIL_FROM=loob <noreply@loob.chat>`, Discord callback comment, GlitchTip domain
- `docker-compose.prod.yml` — `BETTER_AUTH_URL`/`TRUSTED_ORIGINS` defaults, header comments
- `docker-compose.glitchtip.yml` — `GLITCHTIP_DOMAIN`, `DEFAULT_FROM_EMAIL`
- `docs/operations/DEPLOYMENT.md` — ~20 refs: nginx `server_name`, cert paths, callback/webhook URLs, examples

**`EMAIL_FROM`**: also flip the display name — `loob <noreply@loob.chat>` → `char <noreply@char.chat>` (`src/lib/email/send.ts` reads this env; default fallback there too).

Out-of-repo coordination — see the external checklist at the bottom. The domain change is
**not done** until DNS, TLS, OAuth redirect URIs, and the Stripe webhook endpoint are updated.

---

## Bucket C — Internal identifiers (cosmetic; rename in a separate, lower-priority pass)

Invisible to users; only affect devs/ops. Safe to rename **as long as you do it atomically**
(rename the file/symbol/service AND every reference in the same change).

- **package name** — `package.json:2` `"name": "loob"` → `"char"`
- **npm script** — `health:loob` → `health:char` (+ rename `scripts/loob-health.ts`)
- **Source files / dirs** (rename + update imports):
  - `src/lib/billing/loob-catalog.ts` → `char-catalog.ts`
  - `src/lib/billing/loob-health.ts` → `char-health.ts`
  - `scripts/loob-health.ts` → `char-health.ts`
  - `src/app/(app)/admin/loob-models/` → `admin/char-models/` (route path — changes the admin URL `/admin/loob-models`; fine, admin-only)
  - `src/app/api/loob-models/` and `src/app/api/admin/loob-models/` → `…/char-models/` (these are **internal API routes** called by our own client — rename both ends together)
- **Code symbols** — `loobModel*`, `loobConfig`, `loobBackend`, `loobCredential`, `loobPgPool` → `char*` (type/var renames; tsc will catch misses)
- **Docker service / container names** — `loob-app`, `loob-postgres`, `loob-st`, `loob-glitchtip` → `char-*` (service names are safe; **volumes are NOT — see D**)
- **`LOOB_*` env vars** — `LOOB_FAKE_INFERENCE`, `LOOB_PROMPT_INSPECTOR`, `LOOB_ADMIN_EMAIL/PASSWORD`, `LOOB_IMPORT_MODERATION`, `LOOB_MODELS_CONFIG`, `LOOB_MODELS_RELOAD_TTL_MS`, `LOOB_TEST_*`, `LOOB_BASE/FINAL/ERROR/HEALTH_STATUS`
  - These can become `CHAR_*`, but **must be changed in lockstep with the deployed `.env` on the server and any CI**, or features silently flip off. Lower priority — consider deferring or keeping the `LOOB_` prefix. Decision needed (see open questions).
- **Comments / docstrings** — the bulk of the 777 count. Pure search-replace; no functional effect.
- **Docs** — `README.md`, all of `docs/*.md` (ST-DECOUPLING, BACKUPS, MULTIUSER_AUTH, etc.), `data/loob-models.example.yaml` comments.

---

## Bucket D — DO NOT rename (data loss / state reset) ⚠️

These contain the literal token `loob` but are **identity / storage keys**, not branding.
Renaming them strands existing data or resets user state. Default recommendation: **leave them.**
They are invisible to users — keeping an internal `loob-` namespace costs nothing.

1. **ST account handle prefix** — `src/lib/auth/st-provision.ts:18` `return \`loob-${slug}\``
   - Every user's SillyTavern account is `loob-<slug>` and their characters/BYOK secrets live in `st/data/loob-<slug>/` (87 such dirs on disk now). loob logs in by this exact handle.
   - Change it → loob looks for `char-<slug>`, finds nothing, **provisions a new empty account**. All existing characters/keys stranded.
   - **Keep as-is**, OR write an explicit migration: rename every ST account handle + `st/data/` dir, before first boot of the renamed build. High risk; not worth it for an invisible string.

2. **Managed credential handle** — `src/lib/billing/managed.ts:29` `loob-cred-<name>` — same class of problem for the managed-inference ST accounts. Keep.

3. **Managed-model `id`s** — `loob-fast`, `loob-smart` (and `defaultModelId: loob-fast`) in `data/loob-models.yaml`. Persisted in users' saved connection + the admin default. Renaming the id orphans every saved selection and the default. **Keep the ids; rename only the `name:` labels** (bucket A).

4. **chat-export format string** — `src/lib/chat-export.ts:96,255` `format: "loob.chat-export"`. This is the interchange-format magic value; previously exported files carry it. If you rename it, the importer must still **accept the old value** for backward compat. Recommend: keep emitting `loob.chat-export`, or emit `char.chat-export` while accepting both.

5. **Docker volume names** — `loob-pgdata`, `loob-data`, `loob-st-data`, `loob-st-plugins`, `loob-st-extensions` (`docker-compose*.yml`). Renaming a named volume points the service at a **fresh empty volume** — the Postgres DB and all ST data appear to vanish. **Keep volume names** (or do a documented `docker volume` rename/migrate during the deploy).

6. **Browser storage keys** (renaming = user state reset, not data loss):
   - `loob_age` cookie — `discover-browser.tsx:88`, `(public)/page.tsx:333` → renaming re-prompts age gate for everyone
   - `loob:show-nsfw`, `loob:age-confirmed-18`, `loob:discover-feed-count` (`discover-browser.tsx`)
   - `loob_openrouter_code_verifier` (`connection-form.tsx:50` — transient OAuth, safe)
   - Recommend: keep, or rename + one-time migration read of old key. Low stakes; bundle into bucket C only if desired.

7. **Export download filename** — `loob-chats-<id>.json` (`chat-export.ts:277`, `admin-user-actions.tsx:70`) — cosmetic; safe to change to `char-chats-…`. (Not dangerous — listed here only because it shares the prefix.)

---

## Bucket E — The icon (net-new work, not a rename)

Finding: **there is no icon today.** No `public/` directory, no `favicon.ico`,
no `src/app/icon.*`, no `apple-icon`, no `opengraph-image`. The "brand mark" is just the
lucide `MessagesSquare` glyph in a gradient square next to the wordmark
(`app-nav.tsx:252`, `app-footer.tsx:112`, `(public)/page.tsx`). So the site currently
ships the Next.js default favicon.

Rebranding the icon = **creating a real one** (an opportunity, not a find/replace):
- Design a `char` mark (could keep MessagesSquare, or commission a wordmark "C").
- Add Next App-Router metadata assets: `src/app/icon.svg` (or `.png`), `src/app/apple-icon.png`, `src/app/favicon.ico`, and `src/app/opengraph-image.png` (currently no OG/social card at all).
- Add `applicationName: "Char"`, `appleWebApp.title`, `openGraph.siteName`, and `metadataBase` to `layout.tsx` metadata (none set today).
- Swap the in-app glyph in the three wordmark spots if the mark changes.

> Consider running `/design-consultation` or `/design-shotgun` to produce the mark + favicon set rather than hand-rolling.

---

## Recommended execution order

1. **Decide the open questions below** (esp. env-var prefix + storage keys).
2. **PR 1 — User-facing brand (bucket A) + domain in-repo (bucket B).** Highest value, zero risk. Ship and visually QA.
3. **PR 2 — Icon/OG assets (bucket E).** Design-led; independent of the rename.
4. **PR 3 — Internal identifiers (bucket C).** Mechanical but touches files/routes/symbols; do atomically, lean on `tsc` + the test suites (`npm run test:billing`, `test:connection-picker`, `test:chat-export`, etc.) to catch misses.
5. **Bucket D — leave alone** (documented above). Only revisit if a true zero-loob namespace is required, and only with the migrations spelled out.
6. **External checklist** (below) — done in tandem with the production deploy of PR 1.

### Mechanical replacement guidance
- `loob` is a unique token (never a substring of real English or of "character"), so scoped `sed`/`grep -rl` replacement is safe **per bucket** — but never run a blanket repo-wide replace, because buckets C/D share the token. Replace by explicit file list, excluding `st/`, `data/`, `backups/`, `node_modules/`.
- Verify after each PR: `grep -rniE "\bloob\b|loob\.chat" src/ docs/ *.yml *.json Dockerfile* .env.*example` and confirm every remaining hit is an intentional bucket-D keep.

---

## External / out-of-repo checklist (domain cutover)

- [ ] Register `char.chat`; set DNS A/AAAA → server (and `glitchtip.char.chat` if used)
- [ ] Issue TLS cert for `char.chat` (+ subdomain); update nginx `server_name` + cert paths
- [ ] **Discord developer portal** — add OAuth2 redirect URI `https://char.chat/api/auth/callback/discord` (keep the old one until cutover; the build flag `NEXT_PUBLIC_DISCORD_AUTH_ENABLED` + client id/secret are unchanged)
- [ ] **Stripe** — add webhook endpoint `https://char.chat/api/billing/webhook/stripe`, capture new `whsec_…`, update `STRIPE_WEBHOOK_SECRET`
- [ ] **Email** — verify `char.chat` sending domain (SPF/DKIM/DMARC) with the provider; update `EMAIL_FROM`
- [ ] **Server `.env`** — `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `EMAIL_FROM`, `GLITCHTIP_DOMAIN`/`FROM_EMAIL`, `NEXT_PUBLIC_SENTRY_DSN` (if subdomain moves), and any renamed `CHAR_*` vars from bucket C
- [ ] **GlitchTip** — `GLITCHTIP_DOMAIN`/`DEFAULT_FROM_EMAIL`; re-issue DSN if the public origin changes
- [ ] **Social handles** — claim/redirect X / Reddit / GitHub to char; update `NEXT_PUBLIC_SOCIAL_*_URL`
- [ ] Optional: 301 redirect `loob.chat` → `char.chat` to preserve inbound links

---

## Open questions (need a decision before PR 3 / cutover)

1. **`LOOB_*` env vars** — rename to `CHAR_*` (cleaner, but must update server `.env`/CI in lockstep) or keep? Recommendation: defer; low value, real ops risk.
2. **Browser storage keys + `loob_age` cookie** — keep (no user disruption) or rename with a one-time migration? Recommendation: keep.
3. **chat-export format string** — keep `loob.chat-export`, switch to `char.chat-export` with dual-accept, or hard switch? Recommendation: dual-accept.
4. **The mark itself** — keep MessagesSquare glyph, or design a new `char` mark? (Drives bucket E.)
5. **`/admin/loob-models` route URL** — rename to `/admin/char-models` (admin-only, safe) or leave?
