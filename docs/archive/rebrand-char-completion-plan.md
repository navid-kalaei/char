# Rebrand completion plan: finish "Char" everywhere

> **Context.** The mechanical `loob` → `char` rename is already done (see
> `docs/archive/rebranding-loob-to-char.md` — EXECUTED). Only **13 literal `loob`
> strings** remain repo-wide, all benign. The *real* remaining work is **brand
> quality**, not finding more `loob`: the blanket replace left the brand cased
> inconsistently (lowercase `char` reads like the plain word / a typo / the
> `{{char}}` macro), the icon/social-asset set is half-built, and the external
> domain cutover is untouched.
>
> **Decision locked (2026-06-26):** the brand is **"Char"** — a capitalized
> proper noun — **everywhere** a human reads it: wordmark, prose, emails,
> `EMAIL_FROM`, metadata. Lowercase `char` survives **only** as internal
> identifiers (see the ⛔ namespace rule below).

---

## ⛔ The one hard rule: `"char"` (lowercase) is a live identifier — never touch it

Just like `loob-` used to be, the lowercase token **`char`** is now a persisted
**data/state namespace** in several places. Capitalizing or renaming these
strands user data or resets state. A brand sweep MUST exclude them:

| Identifier | Where | Why it's load-bearing |
|---|---|---|
| Managed-provider source id `"char"` | `providers.ts:126` (`id: "char"`), and every `source === "char"` / `provider.id === "char"` / `provider: "char"` check (`settings.ts:159,301`, `prepare-chat-turn.ts:196`, `model-picker-sections.ts:165`, `api/chat/route.ts:330`, `chat-summarisation.ts:101`, `summariser.ts`, `use-model-sources.ts`, `connection/models/route.ts`) | Persisted in every user's `connection.source`. Rename → managed inference silently breaks for all users. |
| Managed-model ids `char-fast`, `char-smart`, etc. | `data/char-models.yaml`, `defaultModelId` | Persisted in saved connections + admin default. |
| ST account handle prefix `char-<slug>` | `auth/st-provision.ts` | Each user's ST account + `st/data/char-<slug>/` dir. |
| Managed-cred handle `char-cred-<name>` | `billing/managed.ts` | Managed-inference ST accounts. |
| chat-export format `char.chat-export` | `chat-export.ts:96,268` | Interchange magic value in already-exported files. |
| Browser keys `char_age`, `char:*`, etc. | `discord-funnel.ts:16,19`, discover/age-gate | Renaming = user state reset. |
| Docker volumes `char-pgdata`, `char-data` | `docker-compose*.yml` | Renaming points at empty volumes. |

> **Rule of thumb:** lowercase `char` inside quotes that is **compared, stored,
> or keyed on** = identifier, leave it. Lowercase `char` that a **human reads**
> = brand, capitalize it. The phases below list the brand strings explicitly so
> nothing in this table gets swept up.

---

## Phase 1 — Brand casing: lowercase `char` → `Char` in everything user-facing

Highest value, near-zero risk. All of these are display copy.

### 1a. Wordmark (the logo text — currently lowercase)
- `src/components/app-nav.tsx:257` — `<span>char</span>` → `Char`
- `src/components/app-footer.tsx:114` — `<span>char</span>` → `Char`
- `src/app/(public)/page.tsx:93` — landing wordmark `char` → `Char`

### 1b. Social-row + Discord labels
- `src/components/app-footer.tsx:31,32,33` — `"char on X"`, `"char on Reddit"`, `"char on GitHub"` → `Char on …`
- `src/components/app-footer.tsx:153`, `src/components/app-nav.tsx:234,306`,
  `src/app/(app)/settings/layout.tsx:48,57,65,74`, `src/app/(public)/page.tsx:101`,
  `src/components/discord-invite-modal.tsx:85,95` — every `"Join the char Discord"`,
  `"char on X/Reddit/GitHub"` → `Char`

### 1c. Emails (`src/lib/email/templates.ts`)
- `:39` `"Reset your char password"` → `Char`
- `:42` `"We received a request to reset your char password."` → `Char`
- `:133` `"Your char balance is running low"` → `Char`
- `:168` `"Verify your char email"` → `Char`
- `:172` `"Welcome to char! Confirm this email…"` → `Char`
- `:177` `"If you didn't create a char account…"` → `Char`
- (verify the welcome/top-up/low-balance bodies too — capitalize any remaining
  in-prose `char`)

### 1d. `EMAIL_FROM` display name
- `src/lib/email/send.ts:21` — default `"char <onboarding@resend.dev>"` → `"Char <onboarding@resend.dev>"`
- Set the deployed server `EMAIL_FROM` to `Char <noreply@char.chat>` (external checklist).

### 1e. Other user-facing strings
- `src/lib/billing/stripe.ts:149` — Stripe line-item `product_data.name: "char credit top-up"` → `"Char credit top-up"` (shows on receipts/statements)
- `src/lib/upstream-error.ts:48` — already `"Char couldn't reach…"` ✓ (spot-check the file for any lowercase siblings)
- `src/app/(app)/connection/connection-form.tsx:321` — already `"Pick a Char model…"` ✓

### 1f. Code comments (cosmetic, optional polish)
Lowercase `char` in comments (`settings.ts:269-301`, `prepare-chat-turn.ts:196`,
`chat-summarisation.ts:88`, `use-model-sources.ts:3`, `connection-form.tsx:52`,
etc.). No functional effect; capitalize the ones referring to the brand for
tidiness, leave the ones referring to the `"char"` source id. Low priority.

**Verify Phase 1:** `npm run test:billing && npm run test:connection-picker`,
`tsc`, `next lint`. Then visually QA: landing, nav, footer, a triggered email
(reset/verify), Stripe checkout line item.

---

## Phase 2 — Complete the brand asset set (bucket E was only half-done)

Today only `src/app/icon.svg` exists (blue chat-bubble mark). Missing assets mean
no social preview card and a default apple-touch icon.

- [ ] `src/app/opengraph-image.png` (1200×630) — social/link-preview card. **None exists today** → links to char.chat render with no image.
- [ ] `src/app/twitter-image.png` (or reuse OG) + `twitter` block in `layout.tsx` metadata (`card: "summary_large_image"`).
- [ ] `src/app/apple-icon.png` (180×180) — currently falls back to default.
- [ ] `src/app/favicon.ico` — legacy/browser-tab fallback alongside the SVG.
- [ ] `src/app/manifest.webmanifest` (or `manifest.ts`) — `name: "Char"`, `short_name: "Char"`, theme color `hsl(217 91% 60%)`, icon refs; wire `manifest` into `layout.tsx` metadata.
- [ ] Optional: revisit whether the chat-bubble glyph IS the Char mark or whether to commission a real one — run `/design-shotgun` or `/design-consultation` if so. The in-app glyph lives at `app-nav.tsx:252`, `app-footer.tsx:112`, `(public)/page.tsx`.

> Metadata (`title`, `applicationName`, `appleWebApp.title`, `openGraph.siteName`,
> `metadataBase`) is already correct in `layout.tsx` — only the image assets +
> manifest + twitter block are missing.

---

## Phase 3 — Mop up the 13 literal `loob` leftovers

- `src/lib/chats.ts:875` — comment "every loob surface" → "every Char surface".
- `scripts/lineage-migration-tests.ts:31` — scratch DB `loob_lineage_mig_test` → `char_lineage_mig_test` (test-only throwaway DB; safe).
- `docs/README.md:57` — sentence describing the rebrand; reword or leave as history.
- `docs/operations/postgres-major-upgrade.md` (9 refs) — these name the **local dev** `loob-postgres` container + `loob_loob-pgdata` volume. They're correct *as long as local dev still runs loob-named infra* (see Phase 5). Update them only if/when local is recreated with char names; otherwise leave + add a note.

**Verify Phase 3:** `grep -rin "loob" . | grep -vE 'node_modules|\.next|\.git|st/data|/data/|backups|docs/archive'` returns only intentional keeps.

---

## Phase 4 — External / out-of-repo domain cutover (unchanged, still pending)

None of this is verifiable from the repo; it's the actual "go live as char.chat" work.

- [ ] Register `char.chat`; DNS A/AAAA → server (+ `glitchtip.char.chat` if used)
- [ ] TLS cert for `char.chat` (+ subdomain); update nginx `server_name` + cert paths
- [ ] **Discord** dev portal — add OAuth2 redirect `https://char.chat/api/auth/callback/discord` (keep old until cutover)
- [ ] **Stripe** — add webhook `https://char.chat/api/billing/webhook/stripe`, capture new `whsec_…`, update `STRIPE_WEBHOOK_SECRET`
- [ ] **Email** — verify `char.chat` sending domain (SPF/DKIM/DMARC); set `EMAIL_FROM=Char <noreply@char.chat>`
- [ ] **Server `.env`** — `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `EMAIL_FROM`, `GLITCHTIP_DOMAIN`/`FROM_EMAIL`, `NEXT_PUBLIC_SENTRY_DSN`
- [ ] **GlitchTip** — domain + from-email; re-issue DSN if origin changes
- [ ] **Social handles** — claim/redirect X / Reddit / GitHub; set `NEXT_PUBLIC_SOCIAL_*_URL`
- [ ] 301 redirect `loob.chat` → `char.chat` to preserve inbound links

---

## Phase 5 — Local dev rename (optional; data-loss locally)

The deliberate carve-out: `.env.local` still points at `loob-postgres` + local ST
with `loob-<slug>` handles, so local dev keeps working. To make local match
production naming you'd recreate the local Postgres + ST with char names — **this
wipes the local DB and ST data**. Only worth doing for cleanliness; skip unless
you want zero `loob` even in local infra. If done, update
`postgres-major-upgrade.md` (Phase 3) and `.env.local` in the same pass.

---

## Recommended order & PRs

1. **PR 1 — Phase 1 (brand casing).** Pure copy; highest visible payoff. QA emails + landing.
2. **PR 2 — Phase 2 (assets).** Design-led, independent. Adds OG/apple/favicon/manifest.
3. **PR 3 — Phase 3 (leftovers).** Trivial cleanup.
4. **Phase 4 — external cutover**, in tandem with the production deploy.
5. **Phase 5 — local rename**, only if desired.

### Guardrails
- Never blanket-replace `char` → `Char`; it would corrupt the ⛔ identifiers,
  `{{char}}` macros, and `character`/code variables. Edit the explicit lines listed above.
- After each PR: `tsc`, `next lint`, and the touched test suites
  (`test:billing`, `test:connection-picker`, `test:chat-export`).
