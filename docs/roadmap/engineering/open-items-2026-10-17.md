# Open items — everything left to act on from the 2026-10-14 → 10-17 docs

A single reference for the work that the docs written between 2026-10-14 and
2026-10-17 left open. Each item was checked against the code and git history on
2026-10-17, not copied from the leftover notes: items the notes still list but the
code already fixes are marked **resolved** so they are not redone.

Source docs (read the linked section for the full evidence):

| Doc | What it is |
|---|---|
| `db-out-of-memory-root-causes-2026-10-15.md` | "database out of memory" investigation, 3 root causes |
| `background-tick-connect-timeout-2026-10-16.md` | background loops dying silently; pool listeners |
| `image-flow-attribution-audit.md` + `image-origin-execution-sessions.md` | which flow made which image; 3 unrun session prompts |
| `attention-moments-decisions-execution.md` §Session 8 leftovers | the phone QA pass; E1–E3 engineering findings; owner findings |
| `attention-moments-execution-sessions.md` §Leftover triage | moments Sessions 1–5 leftovers |
| `celebrations-execution-sessions.md` §Leftover triage | confetti + achievements leftovers |
| `../monetization/signup-credit-agent-prompts.md` §Prompt 1/2 status | $1 welcome credit leftovers |
| `docs/testing/device-checklist.md` rows 12–13 | the real-iPhone pass |

Ranking rule: what can hurt a real user or real money first, then cheapest fix
first. Section A is an evening's work; B–D are each their own session.

---

## A. Do first — small, affects production

### A1. Confirm prod can spend the $1 welcome credit (and is safe to turn on)

**Why.** `ensureSignupGrant` (`src/lib/billing/promo/signup-grant.ts`) now gives
every verified signup $1.00 of promo credit (14 days, $200 budget). The billing
audit (`docs/operations/billing-audit-2026-10-11.md` §1–2, live reads on
2026-10-11) found prod's `OPENROUTER_MANAGED_KEY` **empty**, so a new user would
get $1 they cannot spend on chat — the activation funnel does nothing. The same
audit found **~$540 of unpaid credit in 7 prod wallets**, minted by test-mode
Stripe events the webhook accepted (it never checked `livemode`). Setting the key
without zeroing those wallets funds that much real inference.

**Do.**
1. On the prod host: `docker exec char-app printenv OPENROUTER_MANAGED_KEY | wc -c`
   (`prod-server-ssh-access` memory for access). If 0–1 → still unset.
2. Before setting it, zero the 7 positive test-funded wallets (list and method in
   `billing-audit-2026-10-11.md` §"The phantom credit"); then add a `livemode`
   guard to the webhook, with a test. Verified 2026-10-17: the handler is
   `src/app/api/billing/webhook/stripe/route.ts` and NO app code checks
   `event.livemode` today — the only `livemode` check in the repo is
   `scripts/stripe-preflight.mjs:73`, which inspects the API KEY's mode at deploy
   time, not each event. A test-mode event posted to the prod URL still mints
   credit.
3. Set the key via `npm run env:edit -- .env.production.enc`, deploy, then
   `check:catalog` + a real managed turn on a throwaway account; confirm the
   debit row has `meta.promoFundedMicro` set.

**Done when.** A fresh prod signup can send one chat turn on the welcome credit and
`/admin/billing` shows it under "of which promo-funded".

### A2. ✅ Resolved 2026-10-17 — `init: true` on the Postgres service

Commit `2711458a3` (merged to `main` 2026-10-17) adds `init: true` to the `postgres` service in `docker-compose.yml`
and `docker-compose.prod.yml`. Root cause: a `docker exec … psql`/`pg_isready`
that exits 2 reparents to the postmaster, which treats it as a crashed backend
and crash-restarts the whole DB (PG 18 `postmaster.c`, "untracked child
process"). Session 8's E2 saw this twice.

**Still to do.** The fix applies only when the container is
recreated — `docker compose up -d postgres` on dev (data volume kept), next
`deploy.sh` on prod. `docker-compose.glitchtip.yml` runs its own `postgres:16`
without `init` — not covered by the investigation; harmless unless something
`exec`s into it.

### A3. ✅ DONE 2026-10-17 — every enabled image model declares a cost, and the deployed roster now follows git

The Prompt 1/2 leftover ("unpriced image debits hide the welcome credit's
spend") no longer applies. Checked 2026-10-17: every `enabled: true` image model
in `data/image-models.{production,staging}.enc.yaml` and `data/image-models.yaml`
has `costMicroPerImage` (prod/staging: `lustify-v8`, `wai-illustrious` at cost
$0.01 / price $0.03). The only cost-less models are the disabled Novita
failovers. The dev DB's 30 `image_generation` debits without `baseCostMicro` are
all from ≤ 2026-08-03. A boot warning already exists
(`src/lib/images/image-catalog.ts:266`, `[image-catalog] enabled model(s) …
declare no costMicroPerImage`).

The write path already REJECTS (not warns): `assertLiveCostsMeasured` in
`image-catalog.ts` throws on seed and on `--force` re-import for an enabled model
with no cost or one priced under the house margin. `check:catalog` itself still
only checks credentials.

**Gap found and closed 2026-10-17.** The check above read the git FILES, but a
running environment serves the `image_catalog` Postgres doc, which was seeded once
at boot and never again — `deploy.sh` force-re-imported only the CHAR catalog. A
roster edit in the enc file (e.g. `cc166a6dc`, disabling the runpod rows) never
reached a deployed DB without a manual `image-catalog:seed -- --force`. Fixed in
`cdd4a319d` (on `main`): `deploy.sh` now force-re-imports the image catalog right
after the char one, so the enc file is the roster for both. The seed command was
run once against the dev DB to prove it executes; the first real `deploy.sh` run
(next `staging` push) is the remaining proof — it fails closed on an uncosted or
under-margin enabled model, which is the intended behaviour. Nothing further to
do here while the platform has no real users.

---

## B. Real bugs on core flows

### B1. E1 — Back from a chat room to the `/c/` overlay is a full page reload

**Symptom** (Session 8, dev, 390 and 1280): Discover → character card → Start
chat → send ONE message → Back. Two `?_rsc` fetches, then a full document request
for `/c/<id>/<slug>` ~0.3 s later. Without a send, Back soft-navigates. Client
state is wiped (the moments store among it; moments still pass only because
Discover's own GET redelivers the toast).

**Suspect.** The room's post-stream `router.refresh()`. Candidates in
`src/app/chats/[id]/`: `chat-panel.tsx` (the stream owner — start here; its
`router.refresh()` calls are at `:379` and `:419`), `persona-picker.tsx`,
`publish-chat.tsx`, `chat-menu.tsx` (all four call `router.refresh()`).
Interaction with Next 16.2.9 (installed version confirmed) intercepting route +
`router.refresh()` + popstate.

**Do.**
1. Reproduce on a **production build** first (`next build` with its own
   `NEXT_DIST_DIR`, never the live `.next`). If prod soft-navigates, downgrade
   this to dev-only and stop.
2. If it reproduces: remove/relocate the `router.refresh()` after the stream
   (what does it refresh? If only the chat list, revalidate that path instead)
   and re-check Back with the network panel open.

**Done when.** Back after a send shows no document request, only RSC fetches.

### B2. ✅ DONE 2026-10-18 — Avatars were 11 GB of 2048 px PNGs in Postgres

**Why.** `character_avatar` holds 3 189 rows, 11 GB total, avg 3.5 MB, max
5.9 MB (dev DB, re-measured 2026-10-17; the 10-15 investigation saw 3 069 rows /
10 GB — it grows with every creator build), because `putAvatar` (`src/lib/characters/character-store.ts:64`) stores
what the general image seam produces (`MAX_OUTPUT_EDGE = 2048` in
`src/lib/image-validation.ts:55`, PNG level 9). Shown at a few hundred px (Discover
tile) or 32×40 (peek). 96.7 % of all disk reads; 30 avatars evict the entire
160 MB `shared_buffers`; 11 GB in every `pg_dump` / pre-deploy backup. Served by
`src/app/api/avatars/[cardId]/route.ts` and `api/public-avatars/[cardId]` with
`Cache-Control: max-age=3600`, re-pulled hourly. (Did NOT cause the V8 OOMs —
bytes are off-heap.) Detail: `db-out-of-memory-root-causes-2026-10-15.md` §Root
cause 3.

**Done (2026-10-18)** — see
[`image-storage-format-and-avatar-store-2026-10-18.md`](./image-storage-format-and-avatar-store-2026-10-18.md)
§5.1 and [`avatars-to-r2-prompts-2026-10-18.md`](./avatars-to-r2-prompts-2026-10-18.md).
Not the "Do" list that was here: re-encoding to 512 px and re-keying the cards
would have broken the §10.2 provenance gate for every creator avatar (design
§1.4). Instead the bytes moved, unchanged and keyed by the same SOURCE hash, to
the blob store (`<hash>.avatar` in R2 / `data/blobs`) through a verified copy →
prune → guarded drop (migration `0106_drop_character_avatar`). The signed-in
route is `immutable`; the public one keeps a bounded day TTL (moderation).

Dev DB, measured: before — `character_avatar` 3 494 rows, 12 GB
(13 335 363 584 B); `pg_database_size` 13 605 045 951 B. After the prune and
the drop — table gone, `pg_database_size` **269 715 135 B (257 MB)**. Staging
and prod still have to be copied, verified and pruned before the drop deploys
there (§Rollout order of the prompts file). Smaller derivatives are Session 2
of the design doc, not this item.

---

## C. Things that make later work trustworthy

### C1. Image-origin Sessions 1–3 — not started

`image-origin-execution-sessions.md` holds three paste-able prompts, status board
all ⬜. Nothing has been built: no flow-origin union exists at the `generateImage`
seam. **Naming trap (found 2026-10-17):** a type called `ImageOrigin` ALREADY
exists in `src/lib/community/types.ts:485` — it is the public image page's
`?from=` filmstrip-navigation vocabulary (`parseImageOrigin` in `validators.ts`),
unrelated to which flow rendered the image. Session 1 must pick another name
(e.g. `ImageFlowOrigin`) or the two will be confused in every import.

**Why.** The audit's five callers of `generateImage` — the Studio turn
(`lib/studio/turns.ts`), chat image mode + the composer (`POST /api/images`),
the creator first portrait and the creator portrait batch (both
`creator-build.ts`), and the card portrait (`lib/images/card-portrait.ts`) — are
only distinguishable today by trace labels (`sessionId`/`flowName`), which two
product features read as facts: `first_image` unlocks on `ctx.sessionId`
(`src/lib/images/deliver.ts:182`) and the spend category becomes `studio_images`
the same way (`src/lib/billing/spend-categories.ts:94`). Result: a creator build
portrait fires the "Picture this" achievement (Session 8 owner finding 4) and
no dashboard can say which flow spends what.

**Plan** (audit §5): one `ImageOrigin` union, `origin` **required** on
`GenerateImageInput`, nullable `generated_image.origin` column with a CHECK,
derive `first_image` and `spend_category` from it, carry it on `image_generated`
props + PostHog job event, one `/admin/analytics` images-by-origin query. **No
backfill** (owner call 2026-10-16; legacy rows show as "before origin was
recorded").

**Do.** Run Session 1 (plan mode → `/feature`), then Session 2, then Session 3
(`/qa`) — each in a fresh session, pasting the prompt from the doc; tick the
board after each.

### C2. Visual-regression baselines — gate is currently blind

`npm run test:visual` on a Mac: 691 failed / 46 passed. Diffs are renderer
drift (baselines are x86) plus fixture drift on `rich characters`,
`characters-az`, `rich idea-cast`, `admin-moderation-item`. Two rows have **no
committed baseline at all**: `achievements` (empty + rich) and
`start-images-guest` (`tests/visual/crawl.urls.ts:174`, `:117`) — Playwright
wrote Mac PNGs which were deleted, not committed.

**Do** on the x86 host (staging runner): `npm run seed:visual`, then
`npm run test:visual:update -- --grep "achievements|start-images-guest"` for the
missing rows; review the fixture-drift rows by eye before `--update` on them.
Docs: `docs/testing/visual-regression.md`, `visual-triage.md`.

---

## D. Later — cheap, or not live yet

### D1. Change-email re-earns once-per-person grants (latent)

Better Auth runs `afterEmailVerification` on a **change-email** verification too;
a new address = a new promo dedupe key. Checked 2026-10-17:
- `studio-free-grant.ts:106` — looks up `dedupe_key IN (key, legacy)` only →
  **would re-earn**.
- `promo.ts:149` (code redeem) — legacy key + `ON CONFLICT (campaign_id,
  dedupe_key)` only → **would re-earn** a code already redeemed under the old
  email.
- `promo.ts:417` (first-top-up bonus) — already has `AND user_id = $userId` →
  appears covered; confirm in `test:billing:promo`.
- Welcome credit — blocks by `user_id` → safe.

Not live: change-email is not enabled in `src/lib/auth/auth.ts`. **Fix before
anyone enables it**: add `OR user_id = ${userId}` to the two prior-checks, plus a
test per grant that "same user, new email" is refused.

### D2. `listCharacters` is unbounded on hot pages

`listCharacters(userId)` (`src/lib/characters/characters.ts:626`) loads every
lineage's current card. Callers: Discover `(public)/(discover)/page.tsx`, library
`(app)/characters/(index)/page.tsx`, `(app)/lorebooks/[id]/page.tsx`,
`(app)/settings/usage/page.tsx`. The dev admin (2 853 lineages) pulls ≈ 8 MB of
card JSON per render; a real user is far below that. Page it, or select only the
columns each caller needs (`usePagedQuery` + `ShowMore` is the existing pattern
— `server-paged-personal-lists` memory). `db:explain` at 200k rows before
shipping (hygiene rule 14).

### D3. `wallet_ledger` windowed totals seq-scan

The platform-total cards on `/admin/billing` filter by `created_at` with no
`user_id`, so the existing `wallet_ledger_user_idx (user_id, created_at desc)`
(`src/db/schema/billing.ts:85`) does not apply. EXPLAIN at 200k rows: Seq Scan,
3 742 buffers, ~310 ms. Add a plain `created_at` index via a Drizzle migration
when the ledger grows; re-EXPLAIN with `npm run db:explain`.

### D4. Housekeeping
- **E3** `CHAR_FAKE_EMAIL_LOG` is a FILE PATH (`src/lib/email/send.ts:37`), not a
  flag: `=1` writes a file named `1` in the repo root. Either accept and fix the
  memory/docs wording, or make `send.ts` refuse a bare `1`/`true`.
- `background-tick-connect-timeout-2026-10-16.md` §Checklist: "Commit
  `pool.on("connect")`" is still unticked but shipped in `05f8a797f`. Tick it.
- `npm run langfuse:down` when not running `test:langfuse` (host RAM; root cause 1
  of both DB investigations).
- `message-row.tsx` (`src/app/chats/[id]/`, the `ActionSheet` at `:202`) and
  `src/components/memory-drawer.tsx` mount `BottomSheet` from `ui/drawer` with
  no `dialog-stack` import at all (confirmed 2026-10-17). `ui/drawer` is
  deliberately non-modal with Escape cancelled so the CALLER's layer owns
  Escape — with no layer registered, Escape on these two sheets falls through to
  whatever is beneath (hygiene rule 17) — next chat-room session.
- `discord_modal_shown` `trigger` prop (`first_visit` / `re_ask`) — only if
  analytics asks.

---

## E. Owner decisions (no code until decided)

| # | Decision | Where it lands | Default if undecided |
|---|---|---|---|
| E1 | Does a **build portrait** count as a "picture"? If no, `first_image` stops unlocking from portrait batches — halves the two-toast pile-up on the cast page (Session 8 finding 4: toast covered "Start chat") | falls out of C1 Session 1 (`origin === "studio"`) | C1 implements "no" |
| E2 | Discord ask re-show: `ASK_MAX_SHOWS` (`src/lib/moments/keys.ts:26`) is **2** (one re-show after 7 days). Prefer never? → set 1 | one constant | keep 2 |
| E3 | A **publish door on the character editor** (today only the library ⋯ menu) | new UI | none |
| E4 | **Streaks**: day boundary + timezone; the `streak` confetti preset exists (`src/components/celebrations/celebrate.ts`), nothing else does | own feature session | not built |
| E5 | **Backfill achievements** for existing users (one-off SQL from the source tables listed in `celebrations-execution-sessions.md` Session 2) | one-off script | no backfill |
| E6 | Welcome card over the first Discover card at 360 px for 9 s (covers the name row/pill) | — | accept (Session 8 rec.) |

---

## F. Before a release (device / environment)

- **Real iPhone pass** — `docs/testing/device-checklist.md` rows 12–13: safe-area
  inset with the URL bar collapsed/expanded, soft keyboard vs the ask/toast card
  and the editor name field, Reduce Motion (no paper, no slide), the confetti
  chunk on a **production build** over a phone network.
- **Discord bot on staging**: set `DISCORD_BOT_TOKEN` + `DISCORD_GUILD_ID` in
  `.env.staging.enc` (`npm run env:edit`), bot invited to the real guild;
  `check:env` + the Discord preflight's 200 path has never run against a live
  token (`attention-moments-execution-sessions.md` §Session 3 leftovers).
- Untested paths from Session 8: a managed-model creator build (fake only), a
  successful chat **update** publish in a browser (unit test pins "no GET"),
  `first_publish` in a browser (needs an email-verified account — the
  `seed:visual` fixture).

---

*Written 2026-10-17. Every "resolved" mark and file:line above was verified against
`main` @ `e453823c7` (+ `2711458a3` on `fix/postgres-init-reaper`) on that date,
and re-verified claim by claim against `main` @ `d4cfd8c8d` later the same day
(corrections: the webhook path and the missing `livemode` guard in A1, the
`ImageOrigin` name collision and the five-caller list in C1, refreshed avatar
figures in B2).*
