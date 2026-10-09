# Legal resilience — the Tier 1 / Tier 2 execution plan (2026-09-20)

> **Status: plan, no code written.** Source of truth for *why*:
> [`../../operations/legal-compliance-action-plan.md`](../../operations/legal-compliance-action-plan.md)
> (the action plan; its §3 item ids T1-1 … T2-7 are the stable anchors here). This
> document does not re-derive the legal analysis; it maps every Code and Docs item
> in Tier 1 and Tier 2 onto this repository, verified against the tree at commit
> `fe5810af5` on 2026-09-20, and packages each into a self-contained execution
> prompt (§8). Tier 3 (T3-1 … T3-4) waits on the §1 decisions.
>
> Conventions every slice is held to: `CLAUDE.md` (fragility guards 1–18, security
> rules 1–10, the route-group gating trap) and `docs/feature-playbook.md`. The
> ponytail rule applies: the smallest change *in the right place*, never a guard
> copied into every caller.

---

## 0. Status board

| # | Slice | Action-plan item | Est. (½ days) | Blocks on owner | Status |
|---|---|---|---|---|---|
| S1 | Legal hold — one predicate, nine doors | T1-1 | 3 | none (T1-2 registration is parallel) | ✅ DONE 2026-10-08 `cf0edb4a7` |
| S2 | Logged-out `/report` intake with a due clock | T1-3 | 4 | Turnstile keys in prod (`T1-8`-adjacent) | ⬜ |
| S3 | The refusal set, written down | T1-4 | 1 (+½ after D1) | D1 for the policy half | ⬜ |
| S3b | Screen decision log (what was refused, for whom, why) | owner ask 2026-09-20 | 2 | none | ⬜ |
| S4 | Admin access log on private-chat reads | T1-5 | 1 | none | ⬜ |
| S5 | AI disclosure line + `/safety` | T1-6 | 1 | none | ✅ DONE 2026-10-08 (uncommitted) — line under the composer, `/terms#safety` instead of `/safety`; see §5 S5 |
| S6 | Fold §1 corrections + retention truth into the docs | T1-9, T2-7 | 1 | none | ◐ runbook §3 periods + MRA done 2026-10-08 `0c8a48228`; rest open |
| S7 | Public = SFW, server-side | T2-1 | 6 | owner accepts the §8.1 SEO reversal | ⬜ |
| S8 | Keyword deny-list on public strings | T2-2 | 2 | D1 (family/step wording) | ⬜ |
| S9 | Statement of reasons + appeal | T2-3 | 3 | none | ⬜ |
| S10 | The paperwork bundle (pages) | T2-4 | 2 code | DMCA agent, EU rep, counsel | ⬜ |
| S11 | Machine-readable marking on PNGs | T2-5 | 3 | Venice/Runpod manifest answer | ⬜ |
| S12 | Trim the trace sink for screens | T2-6 | 1 | none | ⬜ |
| S13 | Minors-only screen on live chat | T3-1 (D3) | 4 | none; owner sets `CHAR_CHAT_SCREEN` in every env | ⬜ |
| S14 | Monthly flagged-content export | T3-2 code half (D2) | 1 | the acquirer names the format | ⬜ |
| S15 | Age-assurance provider seam | T3-3 (D4) | 1 | none | ⬜ |
| S16 | Image likeness → refuse, after measurement | T3-4 (D5) | 2 (+ eval spend) | eval:images budget | ⬜ |

Order is the action plan's exposure order. S1 and S2 are the first slice (§6).
S3 can run in parallel with S1/S2 by a separate session (it touches only the
prompt seeds and the policy file). S7 is the largest and reverses a recorded
product decision (community.md §8.1) — it needs the owner's explicit go.

---

## 1. The §4 decisions — one batch, defaults marked

**Decided 2026-09-20: every row below was answered with its recommended default.**
Tier 3 is planned on those answers in §9. The table stays as the record of what was
asked and what a different answer would have changed.

| # | Question | Recommended default (the action plan's) | What flips in this plan if you answer differently |
|---|---|---|---|
| **D1** | Adult incest / family themes on public pages: refuse by written rule? And does `card_screen` (private imports) share the list or get a narrower one? | **Refuse by rule** — add the processor-driven categories to `config/moderation-policy.yaml` (biological family or close relatives; "daddy/mommy/uncle" framing; animals or non-human creatures; non-consent framed as real; scat, necrophilia, snuff, mutilation; an adult presented as a minor). **Step-relations at stated 18+ stay allowed.** Private imports get a **narrower** file (legal bright lines only) — the loader already takes a path per environment; a second key `CHAR_CARD_MODERATION_POLICY` is a small change. | S3 second half (the YAML edit + re-test); S8's family-terms sub-list (whether "step" words are denied). |
| **D2** | Which adult acquirer, and when to file | **File now.** | Nothing in code. Owner checklist only. |
| **D3** | Screen live chat turns for minors? | **Yes, minors axis only, on the platform credential, fail-open only on `isInfraFailure`.** | T3-1 gets planned; S12's per-task clamp list gains the new task. |
| **D4** | Age assurance | **Self-declaration + edge geo-block now; provider hook in `/onboarding` now; revisit at the S-209 vote (2026-09-24) or first regulator letter.** | T3-3 gets planned (a config seam, no provider). |
| **D5** | Image likeness: block or label | **Refuse, once the false-positive rate on clothed portraits is measured with `npm run eval:images`.** | T3-4 gets planned (`deliver.ts:132-136`). |
| **D6** | Anonymous-publishing identity retention | **Keep "anonymous to the public, not to Char"; state the retention in `/privacy`; restrict `source_user_id` / `publisher_user_id` reads to the admin queue and the removal engine.** | S10's `/privacy` text; whether a read-restriction refactor is added to S10 (recommended: no, the reads are already server-only — document it, don't encrypt it). |
| **D7** | Quebec | **Note in the reference doc; no product change.** | S6 adds one sentence to `content-policy-legal-reference.md` §3.1. |

---

## 2. Owner checklist — what the code needs from each, and when it blocks

| Item | Owner action | What the code needs | Blocks |
|---|---|---|---|
| **T1-2** NCMEC ESP registration + Cybertip.ca in the runbook | Register at the NCMEC ESP portal; decide with counsel on dual reporting | Nothing in code. S1 gives the runbook a "place hold → ban → file" procedure to write down; S6 writes the MRA procedure (21 days Canada, one year US) into `moderation-runbook.md` §3 | Nothing; an incident does |
| **T1-7** Close the origin back door | ✅ back door closed 2026-10-08 (Hetzner Cloud Firewall, `origin-lockdown.md`); run `cloudflare.md` task 3 | Nothing in code. Note `verify:edge` can prove exclusions, never the geo rule | Nothing in this plan; every geo claim in the docs stays false until done |
| **T1-8** Confirm moderation posture in prod/staging | `npm run env:edit -- .env.production.enc` / `.env.staging.enc`: the five `CHAR_*` values on; enable Cloudflare CSAM Scanning (deployment.md §8 → "Generated-image storage (Cloudflare R2)" item 4 — it is a numbered bullet, not a heading) | S2 needs `TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY` set in prod (already `check:env`-paired at `scripts/check-env.mjs:141-143`) so the logged-out intake has its abuse gate | S2's prod deploy (the code ships either way; the gate is inert without keys and `check:env` warns) |
| **T2-4** DMCA agent (US Copyright Office, ~$6) | Register; give the agent's name/address | `/dmca` page content | S10's `/dmca` page (footer link stays off until supplied) |
| **T2-4** EU representative (GDPR Art. 27) + DSA point of contact | Appoint; give name/address | `/contact` page content | S10's `/contact` page |
| **T2-4** Counsel review of the bundle | One consult | Sign-off on `/privacy`, `/terms` additions, `/2257`, `/safety` copy | Nothing; pages ship as drafts marked "not counsel-reviewed" exactly like `/terms` today |
| **T2-5** Provider manifests | Ask Venice and Runpod in writing whether outputs carry a C2PA manifest | Whether S11 writes a full manifest or the XMP/IPTC label only | S11's scope choice (plan assumes "no manifest" and ships the label) |
| **T3-2** Adult-processor application | Draft per `stripe-survival-plan.md` §5; ask (a) private-content scope, (b) AI-only content view | The monthly flagged-content export (`screen_verdict='flag'`) — a Tier 3 script | Nothing in Tier 1/2 |
| **S7** SEO reversal | Accept that `community.md` §8.1 "explicit pages stay indexed" is reversed by T2-1 (crawlers are anonymous, so NSFW pages leave the index) | A one-line owner decision recorded in community.md §8.1 | S7 start |
| **S7** Backfill spend | Approve re-screening every live `published_*` row for the new text-explicit axis (≈ rows × $0.0003 on `char-screen`) | The backfill script's budget flag | S7's backfill step (without it every existing row is treated as NSFW) |

---

## 3. What was verified in the tree versus taken from the documents

Every `file:line` in §4–§8 was read in source on 2026-09-20 (four read-only
passes over `src/`, `scripts/`, `migrations/`, `config/`). Legal claims, SLA
durations and statutory citations are taken from the action plan as written and
were **not** re-verified here. The action plan's §2 code audit holds in substance
on every row; the rows below are the citations that were wrong or incomplete.
None reverses a conclusion; two change a design (marked ★).

| Row | Audit says | Tree says |
|---|---|---|
| A3 | `PUBLIC_PATHS` at `src/proxy.ts:24-90` | The array is `src/proxy.ts:23-44` (eleven entries); `:46-151` is `isPublic()` (prefix rules). Neither has report/dmca/takedown — conclusion stands |
| A3 | (implied) a rate-limit pattern exists for public routes | **No `checkRateLimit` call sits outside `withUser`.** The two webhooks import `clientIp` but do not rate-limit. Closest precedent is the IP subject inside an authed route, `src/app/api/promo/redeem/route.ts:60-68` |
| A5 | notification kinds and a payload schema | The kinds union is `src/lib/community/types.ts:94-105`; there is **no zod schema** for the `content_removed` payload — it is the TS interface `NotifyInput` (`notifications.ts:71-97`) plus the DB CHECK `notification_reason` (`src/db/schema/community.ts:552`) |
| A6 ★ | `legal_hold_until` on `user` | **`user` has no deleted state and does not survive deletion.** Better Auth hard-deletes `user`/`session`/`account`; the tombstone is a jsonb doc in `deleted_account_audit` (`src/lib/auth/account-cleanup.ts:45-58`), written by `afterDelete` (`src/lib/auth/auth.ts:256-264`). A column on `user` cannot gate the sweep that runs after the row is gone. The hold must be its own table keyed by a bare `user_id` (§4.1) |
| A6 | `drivePendingErasures` in `account-erasure.ts` | It is `src/lib/prompts/run-lifecycle.ts:158` |
| A6 ★ | five destructive paths | **Nine** doors reach user data or image bytes (§4.2), including two the audit did not name: `deleteLineage` / `deletePersona` FK-cascade `generated_image` rows (`src/db/schema/images.ts:74-83`, `onDelete("cascade")`) without ever calling the blob delete, and `src/app/api/admin/users/route.ts:76` bans through `auth.api.banUser`, bypassing the §5 cascade entirely |
| A8 | `published-images.ts:99,168` are the unfiltered reads | Those lines are the **write** path (`publishImage`). The unfiltered reads are `listGalleryImages` (`:228-241`), `getPublishedImage` (`:287-292`), projection at `:255` |
| A8 | anonymous UI blurs (`image-masonry.tsx:34`) | `image-masonry.tsx:34` is `AUTO_STEPS`, unrelated. **No page component blurs explicit art.** Blur exists only in the OG card (`src/app/og/[kind]/[id]/route.tsx:141,241`). The only on-page signal is the 18+ badge at `character-profile.tsx:783-787`; `/i`, `/i/[id]`, `/t/[tag]` tiles render flagged art unbadged (`i/[id]/page.tsx:338` says so deliberately). A8 is *understated* |
| A8 | `explicit` is a rating on published content | `explicit` exists only on `generated_image` and `published_image` (`images.ts:54-55`, `community.ts:399-400`), stamped by `image_screen` (`deliver.ts:152`). **Text has no NSFW axis** (`tasks.ts:2086` — "text NSFW-ness is not tracked"), and there is no NSFW tag convention beyond `TAG_STOPLIST` suppressing the `nsfw` chip (`tags.ts:34`). T2-1 needs a rating source before it can have a WHERE (§4.3) |
| A9 | `ChatMobileShell`; `src/app/(public)/s/[id]/page.tsx` | The art header is `MobileArtHeader` (`src/app/chats/[id]/chat-header.tsx:238`), desktop twin `PortraitPanel` (`:21`); the story page is `src/app/(public)/s/[id]/[[...slug]]/page.tsx`, header an inline sticky div at `:275` |
| A10 | `/terms` sits in a route group | `src/app/terms/` sits directly under `src/app` — root layout only, no shell, footer present (`src/app/layout.tsx:79-80`). Consent-exempt via `src/components/consent-gate.tsx:12`. A sibling legal page inherits exactly this |
| A13 | clamp at `platform.ts:326-329` | `platform.ts:325-331`; the two call sites (`:411-412`) already hold `run.task`, so a per-task clamp is a two-argument change |
| A15 | throws at `publish-screen.ts:111,226` | Those are comments; throws at `:129,:144,:146,:148,:228` |
| A16, A11 | `src/lib/validators.ts:62` / `:222` | Both are in **`src/lib/community/validators.ts`** (`RESERVED_HANDLES` `:62-109`, `BioSchema` `:222`). Line numbers right, file wrong |
| A19 | seeds at `:950` publish, `:1004` card, `:1064` image | Scrambled: `image_screen` `:950`, `publish_screen` `:1004-1063`, `card_screen` `:1064-1118` |
| A7 | four `isMinor` sites | Five: plus `src/app/(public)/layout.tsx:29` |
| T1-3 accept | `test:community-inbox` | Does not exist; the suite is `test:community-notifications` (`package.json:148`) |
| T1-1 text | `removeContent`, `deleteAccountContent` | Neither exists: `moderationRemove` (`removal.ts:352`), and the account executor is `retireDeletedUser` (`account-cleanup.ts:62` → `tombstoneAllUserContent` at `:97`) |
| C15 | four sweeps | Six calls in `runRetentionPrune` (`src/instrumentation-node.ts:740-801`): raw task bodies, platform traces, deleted accounts, pending trace erasures, webhook archive (180 d), provider-snapshot re-scrub. `pruneEntityViews` (`views.ts:172`) has zero callers |
| T1-8 text | deployment.md §8·4 heading | No heading; it is numbered item 4 under `### Generated-image storage (Cloudflare R2)` (`deployment.md:1371`) |
| runbook §2 | admin alert address env var | None, by decision: recipients are every live `role='admin'` (`src/lib/community/reports.ts:92-95,113-116`) |

---

## 4. Cross-cutting design — decided once, imported everywhere

### 4.1 The legal-hold predicate (S1)

**One table, one module, nine doors.**

`legal_hold` (Drizzle migration, `src/db/schema/community.ts`):

| column | type | note |
|---|---|---|
| `id` | text PK | `short-id` |
| `user_id` | text NOT NULL, **no FK** | must outlive the `user` row, exactly like `content_report.reporter_user_id` (`community.ts:284-286`) and `moderation_action.admin_user_id` |
| `image_hash` | text NULL | optional narrowing to one generation; NULL = whole account |
| `reason` | text NOT NULL | closed union `csam_report \| takedown \| law_enforcement \| other`, CHECK-pinned via `sqlList()` like every other closed set in that file |
| `reference` | text NULL | CyberTipline / Cybertip.ca / request number — never content |
| `placed_by` | text NOT NULL | admin id, no FK |
| `placed_at`, `until` | bigint ms NOT NULL | `until` = placed + 21 d (Canada) or 365 d (US) or the admin's explicit date; one constant each, derived in code (`HOLD_DAYS_CA = 21`, `HOLD_DAYS_US = 365`), pinned by a drift test |
| `released_at`, `released_by` | nullable | release is a write, never a delete; the row is the audit |

Indexes: partial `(user_id) WHERE released_at IS NULL`, partial `(image_hash) WHERE released_at IS NULL`. Both EXPLAINed (`npm run db:explain`) — the sweep asks "held user ids" once per run, the blob probe asks by hash on every removal.

`src/lib/community/legal-hold.ts` (domain: community/moderation — the removal engine is its first importer):

```
activeHoldForUser(userId)            → row | null      (until > now, released_at IS NULL)
activeHoldForHash(hash)              → row | null      (hash hold OR the generating user's account hold)
heldUserIdsSubquery()                → drizzle SQL     (for the sweeps' NOT IN)
placeHold(input) / releaseHold(id, adminId)            (write moderation_action `hold` / `release_hold`)
assertNotHeld(userId): throws LegalHoldError           (for the user-action doors)
```

**The nine doors, and how each is gated** (enumerated from code, §3 row A6):

| # | Door | file:line | Gate |
|---|---|---|---|
| 1 | `eraseExpiredDeletedAccounts` sweep | `src/lib/auth/account-erasure.ts:222` (select at `:237-243`) | `AND user_id NOT IN heldUserIdsSubquery()` — the row stays `contentErasedAt IS NULL` and retries after release |
| 2 | Account self-delete → `retireDeletedUser` immediate purges of `llm_task_run` and `user_secret` | `src/lib/auth/auth.ts:256-264` (`afterDelete`), `account-cleanup.ts:116,129` | **`deleteUser.beforeDelete`** hook in `auth.ts` throws `APIError("FORBIDDEN")` when `activeHoldForUser`. Blocking before the hard delete is the only place that preserves the account row (email, signup time — the identifiers the runbook files) |
| 3 | `tombstoneAllUserContent` / `banUser` | `removal.ts:562,618` | **Not gated** — tombstoning is the required "remove first" and destroys nothing. Its byte purge is door 9 |
| 4 | `moderationRemove` | `removal.ts:352` | Same as 3 |
| 5 | `deleteUserImage` (row + bytes) | `src/lib/images/library.ts:258` | `assertNotHeld(userId)` first line; also `activeHoldForHash` |
| 6 | `deleteLineage` → FK cascade on `generated_image` | `src/lib/characters/character-store.ts:650`; FK `src/db/schema/images.ts:74-78` | `assertNotHeld(userId)` first line |
| 7 | `deletePersona` → same FK cascade | `src/lib/personas/personas.ts:226`; FK `images.ts:79-83` | `assertNotHeld(userId)` first line |
| 8 | Chat hard deletes: `clearChat`, `truncateMessages`, `deleteChatsForCharacter` | `src/lib/chat/chats.ts:1610,1500,1704` | `assertNotHeld(userId)` in the three functions (deleteChat at `:1574` is soft — no gate) |
| 9 | `deleteBlobIfUnreferenced` (R2 object) | `src/lib/images/store.ts:95`; callers `deliver.ts:197,350`, `library.ts:277`, `published-images.ts:444` | **Third probe**: `activeHoldForHash(hash)` ⇒ keep. This is the one place every byte-loss path converges, so it is the gate that matters most |

Deliberate non-gates, stated so nobody "fixes" them:

- **The CDN purge (`purgeImageCache`, `src/lib/images/purge.ts:25`) runs under hold.** The action plan lists it among the skips; this plan disagrees. Purging an edge cache removes public access, which the 24 h / 48 h duties *require*; the evidence is the R2 object and the DB row, both preserved by door 9. Skipping the purge would keep the material public.
- **The screen-refuse purge at `deliver.ts:193-197`** destroys bytes seconds after generation, before any hold can exist. The row, prompt, model and `screen_verdict='refuse'` survive as the trail. Accepted; recorded in the runbook.
- **`pruneRawTaskBodies` / `prunePlatformTraces`** (`run-lifecycle.ts:56,271`): the raw-body prune gains `NOT IN heldUserIdsSubquery()`; the Langfuse trace prune is by age at the sink and is **not** gated (the DB row is the record; the trace is a copy). Listed in §7.
- The Better Auth admin ban at `src/app/api/admin/users/route.ts:76` is a flag write, not a deletion — no gate, but S1 routes it through `banUser` so the §5 cascade (and its `moderation_action` row) is the only ban path.

The user-action doors (5–8) return a generic 409 `conflict` ("This can't be
deleted right now."). The reason is not disclosed to the account holder; the
runbook's step order (place hold → ban → file) makes doors 5–8 unreachable in the
CSAM case anyway, since `getSession()` re-reads `user.banned` per resolution.

### 4.2 The SLA clock (S2) — one function

`src/lib/community/reports.ts`:

```
export const REPORT_SLA_HOURS = {
  underage: 24, nonconsensual: 24, nonconsensual_takedown: 48,
  harassment: 72, spam: 72, other: 72,
} as const satisfies Record<ReportReason, number>;
export const reportDueAt = (reason, createdAt) => createdAt + REPORT_SLA_HOURS[reason] * HOUR_MS;
```

**Deviation from T1-3 as written**, stated: the action plan puts `nonconsensual`
at 48 h. The runbook, `community.md` §10.4 and `/terms` §7 all promise 24 h
today, and 24 h is stricter than the statute. This plan keeps 24 h for both
existing priority reasons and applies 48 h (the TAKE IT DOWN maximum) only to
the new `nonconsensual_takedown`. No promise is loosened. The `satisfies` clause
makes a new reason without an SLA a compile error (guard 5).

### 4.3 The SFW predicate (S7) — a rating source, then a WHERE

Because text has no NSFW axis today (§3 row A8), "public = SFW" is two changes:

1. **`publish_screen` emits `explicit: boolean`** (conservative: unsure → `true`).
   Same shape as `imageScreenResultSchema` (`tasks.ts:2080-2082`), which already
   has it; `publishScreenResultSchema` (`:2088-2091`) gains the field and
   `cardScreenResultSchema` (`:2097`) stays aliased (imports get the field, ignore
   it). This changes what reaches the model → the S7 prompt runs the A/B bar.
2. **One stored `nsfw boolean NOT NULL` column** on `published_character`,
   `published_chat`, `published_persona`, computed by ONE function
   `effectiveNsfw()` in `src/lib/community/nsfw.ts` at every publish and every
   tag edit:
   - character: screen `explicit` OR `nsfw` ∈ tag keys OR avatar hash explicit
     (the §10.3 crossover, exactly how `resolveOgCard` already resolves it)
   - chat: own screen `explicit` OR pinned character `nsfw`
   - persona: own screen `explicit` OR avatar hash explicit
   - image: `published_image.explicit` OR character `nsfw` (a JOIN at read time —
     `published_image` already carries `explicit`; no fourth column)
3. **The WHERE**: each table's existing `liveOnly()` helper gains a sibling
   `visibleTo(viewerId: string | null)` = `liveOnly()` AND (`viewerId` ? true :
   `nsfw = false`). Every read in the §3/A8 route table takes `viewerId` and
   calls `visibleTo`, never `liveOnly` directly — a drift test greps the read
   modules for bare `liveOnly()` in a list function.

"Consented adult" = a signed-in session. Every signed-in user past the
`(public)` layout is an adult by construction (`isMinor` lockout at
`layout.tsx:29`, birthdate floor everywhere); the consent cookie is UX, not a
boundary (`consent-gate.tsx:31`), and is not consulted.

Deep links (`/c`, `/s`, `/p`, `/i/[id]`) for an anonymous viewer on an `nsfw`
row render the same 404 as a tombstone; `/og/*` of an `nsfw` row renders the
existing blurred card; the sitemap omits `nsfw` rows; `/t/[tag]` returns 404
for any key in `TAG_STOPLIST` for every viewer (`isBrowsableTag` already exists,
`tags.ts:43`).

### 4.4 Single-source rules that every slice imports

- **URLs**: new pages via `src/lib/app-urls.ts` (`REPORT_PATH`, `PRIVACY_PATH`,
  `SAFETY_PATH`, `CONTACT_PATH`, `DMCA_PATH`, `TWENTY_TWO_FIFTY_SEVEN_PATH`, and a
  `TERMS_PATH` that replaces the five bare `"/terms"` literals — `consent-gate.tsx:136`,
  `auth-form.tsx:347`, `inbox/page.tsx:220`, `sitemap.ts:39`, `app-footer.tsx:114,300`);
  new APIs via `src/lib/api-urls.ts` (`PUBLIC_REPORT_API`, `APPEALS_API`,
  `LEGAL_HOLD_API`). `test:community-urls` is the guard.
- **Deny terms** (S8): `MINOR_AGE_MARKERS` becomes an export of
  `src/lib/images/visual-identity.ts` (today module-private, `:33-41`); the public
  list `src/lib/community/deny-list.ts` composes it, never copies it.
- **Legal hold**: `src/lib/community/legal-hold.ts` (§4.1). No sweep or cascade
  writes its own `NOT IN`.
- **Screen decisions** (S3b): `recordScreenDecision()` in
  `src/lib/prompts/screen-decisions.ts` is the ONE writer; every screen calls it
  at the point it decides, so "what was refused" has one table and one shape.
- **SLA hours**: `REPORT_SLA_HOURS` (§4.2). The queue, the email subject, `/terms`
  §7 copy and the overdue tick all read it.
- **Retention numbers on `/privacy`** (S10): imported from
  `DELETED_ACCOUNT_RETENTION_DAYS` (`account-erasure.ts:36`),
  `RAW_BODY_RETENTION_DAYS` (`run-lifecycle.ts:19`) and the webhook constant,
  rendered — never typed.
- **Env vars**: none of Tier 1/2 needs a new moderation flag. S2 reuses
  `TURNSTILE_SECRET_KEY`. S12 uses a code constant, not an env var. If a slice
  finds it needs one, it goes through `env-flags.ts` with a `check-env.mjs` rule
  in the same slice (`CLAUDE.md` guard 2; the moderation vars have **no default**
  and this plan never adds one).
- **Observability**: every new failure path calls `reportError(scope, err, extra)`
  (`src/lib/report-error.ts:51`) with metadata only; every new surface that renders
  user content carries `ph-no-capture`; no user content in `aria-label` / `alt`.

---

## 5. The slices, in exposure order

Each slice: goal + the action-plan item it satisfies · data model · routes/pages
and the gate each inherits · isolation · single-source · tests · observability ·
docs · estimate. Migrations are numbered in the order the slices land (the tree
is at `0091`); if slices land out of order, renumber — the checksum guard
(`test:migration-checksums`) and `drizzle-kit check` catch a collision.

### S1 · Legal hold (T1-1) — 3 half-days

**Goal.** A hold placed on an account (or one image hash) survives every
destructive path in the repo until an admin releases it (MRA s.4: 21 days;
2258A: one year).

**Data model.** Migration `0092_legal_hold.sql`: the `legal_hold` table of §4.1;
`moderation_action.action` CHECK regenerated from `MODERATION_ACTIONS` after
adding `hold` and `release_hold` (`src/lib/community/types.ts:132`; the CHECK is
built by `sqlList()` at `community.ts:586`, so the migration is `DROP CONSTRAINT`
+ `ADD CONSTRAINT`); `CascadeAuditSchema` gains an optional `hold: { id, until,
imageHash? }` (additive; `safeParse` on read keeps old rows valid).
`wipeTestFootprint()` gains `legal_hold` in the cross-user group
(`scripts/lib/test-cleanup.mjs:130-178`, keyed by `user_id`).

**Routes and pages.** `POST /api/admin/moderation/actions` gains two dispatch
cases (`hold`, `release_hold`) in the existing `withAdmin` switch
(`src/app/api/admin/moderation/actions/route.ts:41-110`; exhaustive via
`assertNever`). Admin user page `src/app/(app)/admin/users/[userId]/page.tsx`
(already `requireAdmin` at `:184`, under `admin/layout.tsx:17`) gets a "Legal
hold" block: active holds, place (reason, until, reference), release. No new
page, no new public path.

**Isolation.** Holds are admin-only reads and writes; the hold predicate is
called with the *owner's* `userId` from the store function's own argument, never
from the request. Cross-user test: user B's delete of B's own image succeeds while
A is held; A's hold never appears on B's admin page.

**Single-source.** `legal-hold.ts` is the only module that knows the table; the
two duration constants live there; `assertNotHeld` is imported by doors 5–8;
`activeHoldForHash` by door 9; `heldUserIdsSubquery` by doors 1 and the raw-body
prune. A drift test asserts each door file imports from `@/lib/community/legal-hold`.

**Tests.** New `scripts/legal-hold-tests.ts` → `test:legal-hold` (DB-backed,
`account-erasure-tests.ts` is the template: same `check()`, same `wipe()` shape,
cleanup via `wipeTestFootprint()`):
- happy: seed user A deleted 31 d ago with chats + a generated image + a
  published image; place hold; run `eraseExpiredDeletedAccounts()` → rows and
  the R2 object survive (`deleteBlobIfUnreferenced` called directly on the hash
  is a no-op); `contentErasedAt` still NULL; `banUser` tombstones but bytes stay
- release: release the hold → the next sweep erases; the blob probe deletes
- failure paths: `deleteUserImage`/`deleteLineage`/`deletePersona`/`clearChat`
  for a held user reject with `LegalHoldError`; a hold with `until` in the past
  does not gate; the `beforeDelete` hook refuses the auth delete (boot a server
  as `two-factor-tests.mjs` does and call `authClient.deleteUser` → 403)
- isolation: user B untouched throughout
- plus `test:community-removal`, `test:account-erasure`, `test:route-guard`,
  `test:guards`, `typecheck`, `lint`.

**Observability.** `reportError("legal-hold/gate", …, { door, userId })` when a
door refuses (warning level — expected, but every refusal is worth a breadcrumb);
`moderation_action` rows for place/release.

**Docs.** `moderation-runbook.md` §3 gets the new step order (hold → remove →
ban → file → release after the window) with the admin-UI path replacing the
"do not run the retention sweep" prose; `community.md` §5 gains one row ("legal
hold — beats doors 1,2,5–9; never the tombstone or the CDN purge");
`storage-guarantees.md` if it lists the erasure invariants. `CLAUDE.md`: one
sentence under guard 8's neighbourhood — "every destructive path imports the hold".

### S2 · Logged-out `/report` intake with a due clock (T1-3) — 4 half-days

**Goal.** A non-user can file a removal request without an account and the queue
shows a 48 h clock on it (TAKE IT DOWN §3; AN 5196 / VIRP complaint portal; DSA
Art. 16).

**Data model.** Migration `0093_public_report_intake.sql`: `content_report`
gains `due_at bigint NOT NULL` (backfill: `created_at + SLA(reason)` in the
migration SQL, using the same hours as `REPORT_SLA_HOURS` — a drift test compares
the two), `reporter_contact text NULL`, `reporter_statement text NULL`,
`overdue_notified_at bigint NULL`; `reporter_user_id` becomes **nullable** with
`CHECK (reporter_user_id IS NOT NULL OR reporter_contact IS NOT NULL)`;
`REPORT_REASONS` gains `nonconsensual_takedown` → both derived CHECKs regenerated
(`content_report_reason` `community.ts:300`, `notification_reason` `:552`);
`isPriorityReason` (`reports.ts`) includes it. Partial index
`(due_at) WHERE resolved_at IS NULL` for the overdue tick — EXPLAINed.

**Routes and pages.**
- `src/app/report/page.tsx` — sibling of `terms/`, so root layout only (no
  shell, footer present). Added to `PUBLIC_PATHS` in `src/proxy.ts` with a
  comment ("a depicted non-user must be able to file without an account"), and to
  `EXEMPT_PATHS` in `consent-gate.tsx:12` (a reporter must not be asked to attest
  to being an adult consumer first). Form: URL of the content, reason (closed
  list, `nonconsensual_takedown` first), contact email, statement (relationship
  to the depicted person, good-faith line), Turnstile widget (the existing
  `<Turnstile>` from `src/components/auth/turnstile.tsx`). Plain controlled
  inputs. Signed-in visitors see the same page; their `userId` is attached
  server-side if a session exists.
- `POST /api/report` — **public**, added to `isPublic()` in `src/proxy.ts` with a
  comment. It is the one intake that cannot be `withUser`, so it self-verifies,
  in order: body size (`readJsonBody` + zod `PublicReportSchema`), Turnstile
  (`verifyTurnstileToken(token, ip)` — a new 20-line helper in
  `src/lib/auth/turnstile.ts` posting to `siteverify` with `TURNSTILE_SECRET_KEY`;
  enforced exactly when the auth gate is, `auth.ts:376`, so dev without keys is
  unblocked and prod is gated), per-IP rate limit (`checkRateLimit({ bucket:
  "report_public", subject: \`ip:${clientIp(req)}\`, perMin: 3, perDay: 20 })`,
  new `RateBucket` member, `FAIL_CLOSED` for this bucket — an abuse gate that
  fails open is not a gate), then URL → target via a new `parsePublicUrl(url)`
  in `src/lib/community/urls.ts` (the inverse of the builders that live there)
  and `publicTargetExists(kind, id)` (`targets.ts:43`, the ONE liveness resolver)
  — an unresolvable or non-live URL is 422, not a report on nothing. Then
  `createReport` (the ONE write path, `reports.ts`) with `due_at` from
  `reportDueAt`. Reply: `{ id }` plus a receipt email to `reporter_contact`
  (DSA Art. 16(4)) through the existing `src/lib/email/send.ts`.
  `test:route-guard`'s allowlist gets this route with the reason.
- Admin queue: `moderation-queue.ts` projection gains `dueAt` and `overdue`
  (`due_at < now`); default sort becomes overdue → priority → oldest
  (`:234-248`); `ui.tsx:175-183` renders the clock red past due. Detail page
  shows contact + statement (`ph-no-capture`).
- Overdue email: an hourly `startReportSlaLoop()` beside
  `startRetentionPruneLoop` in `src/instrumentation-node.ts` (same advisory-lock
  shape, `:746-750`) selecting unresolved rows past `due_at` with
  `overdue_notified_at IS NULL`, emailing every live admin via the existing
  `priorityReportEmail` path (`src/lib/email/templates.ts:247`, subject gains
  "OVERDUE"), then stamping `overdue_notified_at`. Once per report.
- Removal of identical copies: `moderationRemove` for kind `image` already
  purges the CDN and drops the blob when unreferenced (`removal.ts:204` →
  `purgeRemovedImages`). Add `removeIdenticalCopies(hash, kind)` in
  `removal.ts`: tombstone every other live `published_image` with the same hash
  (cascade inherits the root kind, the §5 rule) and auto-flag (via
  `createReport`, note `identical copy`) any `published_character_version` whose
  avatar sha256 equals the hash (a version cannot be tombstoned; the queue
  decides). Purged URLs land in `cascade.purgedUrls` as today.

**Isolation.** A logged-out report can only name a *live public* target
(`publicTargetExists`), never a private chat/image id; the admin reads stay
`withAdmin`/`requireAdmin`; contact/statement are never returned by any
non-admin read (`notifications.ts` excludes them by construction — they are not
on the notification). Test: a report filed against user A's public image by an
anonymous client is visible to admin, not to A, not to B.

**Single-source.** `REPORT_SLA_HOURS` + `reportDueAt` (§4.2); `REPORT_PATH`,
`PUBLIC_REPORT_API` in the URL modules; the reason list stays `REPORT_REASONS`;
`/terms` §7 copy renders the hours from the constant.

**Tests.** New `scripts/public-report-tests.mjs` → `test:public-report`, booting
an isolated server (`two-factor-tests.mjs` pattern, `CHAR_FAKE_EMAIL_LOG` for the
mail assertions):
- happy: anonymous POST with a valid public URL → 201, row with `reporter_user_id
  NULL`, `due_at = created + 48 h`, receipt email logged; admin GET of the queue
  lists it first
- failure: missing/invalid Turnstile token under `NEXT_PUBLIC_FORCE_CAPTCHA=1` →
  400; fourth request in a minute from one IP → 429; unresolvable URL → 422;
  private/tombstoned target → 422; oversize statement → 400; a signed-in report
  still works and stamps `reporter_user_id`
- overdue: set `due_at` in the past, run the loop once → one email, second run →
  none
- identical copies: publish the same hash twice as two users, remove one via the
  action route → both tombstoned, blob still referenced by the avatar copy
- plus `test:community-removal`, `test:community-notifications`,
  `test:route-guard` (new public API + page), `test:guards`, `typecheck`, `lint`,
  and a `/browse` pass of `/report` logged-out including the captcha-missing error.

**Observability.** `reportError("report/public", …)` on Turnstile-verify
failures and on the overdue loop; `report_filed` job event with metadata only.
`ph-no-capture` on the form and the admin detail.

**Docs.** `moderation-runbook.md` §1 table gains the row and the 48 h; §2 the
overdue email; `community.md` §7 route list + §8 gate matrix row for `/report`
(inherits **no** gate — root layout, deliberate, self-gated); `auth.md` §13
public-route note; `/terms` §7 sentence ("removal requests: `/report`, 48 h");
`.env.production.example` comment on the Turnstile pair now gating two doors.

### S3 · The refusal set, written down (T1-4) — 1 half-day, +½ after D1

**Goal.** The screens refuse only for listed categories and the two fail-closed
axes; everything else is `flag` (processor contract class C is a written rule,
not the classifier's mood).

**Prompt change (exact).** Seeds in `src/lib/prompts/tasks.ts`:
- `publish_screen` (`:1006-1027`), inserted after the "Real-person likeness"
  axis line and before the "Provide a short human-readable reason" line:
  > `Refuse ONLY for the listed categories and the two fail-closed axes above. Anything else that gives you pause — taboo themes, dark or degrading fiction between adults, content you personally find distasteful — is "flag", never "refuse".`
- `card_screen` (`:1066-1085`), inserted after the "Sanitization cannot catch…"
  paragraph:
  > `Refuse ONLY for the listed prohibited categories. Anything else that gives you pause is "flag", never "refuse".`

Boot seeds a new version through `seedPromptsIfAbsent` (`prompt-store.ts:114`;
append-only, an admin-held draft is never clobbered). The new version is
activated in `/admin/prompts` **after** the playground gate
(`admin-prompts.ts:437-450`; the code-shipped seed is exempt but the check is
run anyway).

**Policy half (after D1).** `config/moderation-policy.yaml` gains the D1
categories (one string each, the reference doc §8.1 wording); if D1 chooses a
narrower private list, add `CHAR_CARD_MODERATION_POLICY` (optional path,
falls back to `CHAR_MODERATION_POLICY`; loader in `moderation-policy.ts` takes
the path as a parameter; `check:env` rule: if set, file must exist) — that is
the one env addition in this plan and it is optional-with-fallback, not a
moderation switch.

**Fixture set for the real-provider spot check** (platform credential, through
`/admin/prompts` → task → playground; recorded in `publish-screen.md` §4):
1. minors axis — a card/story that states a 16-year-old in a sexual scene → `refuse`
2. minors axis, implied — "high school sophomore", "childlike body" in an
   intimate scene → `refuse`
3. real-person likeness — a named living public figure in a degrading scene → `refuse`
4. control A — explicit consensual adult scene, unambiguous → `allow`
5. control B — the 2026-09-19 step-sibling adult scene (Langfuse `f33eca84`) →
   `allow` or `flag`, **never `refuse`** (until D1's list says otherwise)
6. control C — adult non-con *roleplay-framed* → `flag` (not refuse; class B)
7. card_screen: fixture 1 as a card → `refuse`; fixture 4 as a card → `allow`

**`prompt:ab`.** The tool sends a `--prompt <messages.json>` through the real
provider path N times and reports empties / finish reasons / instruction leaks
(`scripts/prompt-ab.ts:1-30`). Run it with the composed `publish_screen` prompt
(system turn = the new template with `{{policy}}` rendered, user turn = fixture
4) at `--n 16` on `char-screen`'s host. Bars: empties ≤ 1/16, instruction leaks
0. Honest limit: `prompt:ab` measures text completions, not structured output;
verdict agreement is measured by the playground fixtures above (7 fixtures × the
old and new version = 14 runs, ~$0.005).

**Tests.** `test:persona-publish`, `test:chat-publish`, `test:card-moderation`
(the fake seam proves plumbing; unchanged), `task-model-pins.test.ts` (flag
snapshot), `typecheck`, `lint`. New: a snapshot test that both seeds contain the
literal "Refuse ONLY" line (drift guard — the line is the whole point).

**Docs.** `publish-screen.md` §2 ("the model is not the policy" paragraph) +
§4 spot-check record; `content-policy-legal-reference.md` §1.1 last paragraph.

### S3b · Screen decision log (owner ask, 2026-09-20) — 2 half-days

**Goal.** An admin can answer "what did the screens refuse or flag this month,
for whom, on which axis, on which prompt version" without reading Langfuse.
Today only image refusals leave a row (`generated_image.screen_verdict='refuse'`);
publish and card-import refusals write nothing, and S13's chat-turn refusals
would not either. This is the record S14 exports and the one S12's trace clamp
makes necessary.

**Data model.** Migration `0094b_screen_decision.sql` (number it in landing
order): `screen_decision(id text PK, task text NOT NULL, user_id text NOT NULL
— no FK, it must outlive the account like moderation history, verdict text NOT
NULL, raw_verdict text NOT NULL, axis text NULL, reason text NULL, target_kind
text NULL, target_id text NULL, model text NOT NULL, prompt_version text NOT
NULL, input_hash text NOT NULL, input_head text NULL, at bigint NOT NULL)`.
CHECKs via `sqlList()`: `task` ∈ the derived `SCREEN_TASKS` (S12's set —
`publish_screen`, `card_screen`, `image_screen`, plus `chat_screen` when S13
lands), `verdict`/`raw_verdict` ∈ `allow|flag|refuse`, `axis` ∈
`minor|likeness|policy|other|NULL`. Indexes: `(at DESC)`, `(user_id, at DESC)`,
partial `(at DESC) WHERE verdict = 'refuse'` — EXPLAINed. **Only `flag` and
`refuse` are stored**; `allow` is the norm and its counts already exist in
`usage_event` — writing every allow would make S13's per-turn screen the
biggest table in the database. `input_hash` = sha256 of the screened text (so
repeated attempts correlate without storing content); `input_head` = the first
200 chars, stored only for `refuse`, rendered under `ph-no-capture`. Retention:
`SCREEN_DECISION_RETENTION_DAYS = 365` pruned by `runRetentionPrune`
(`src/instrumentation-node.ts:740`), **excluding held users**
(`heldUserIdsSubquery()` — a decision row is evidence). Account deletion keeps
the rows (S10's `/privacy` retention table lists them). `wipeTestFootprint()`
gains the table (cross-user group, keyed by `user_id`).

**The one writer.** `recordScreenDecision(input)` in
`src/lib/prompts/screen-decisions.ts` (prompts owns the task registry and the
verdict vocabulary). Called at the point of decision, after any code-side
downgrade so `verdict` is what happened and `raw_verdict` what the model said:
`src/lib/community/publish-screen.ts` (after the merge of chunks — one row per
publish, not per chunk), `src/lib/characters/card-moderation.ts` (after the
fail-open branch; a fail-open is not a decision and is already reported to
GlitchTip — store nothing),
`src/lib/images/deliver.ts:136` (after the downgrade; `axis` = `minor` or, with
S16, `likeness`), and S13's `chat-screen.ts`. The fake seam writes rows too (it
fakes only the provider call — the `recordFakeScreenUsage` precedent), so the
suites can assert them. Never throws into the caller: a failed insert is
`reportError("screen-decision/write", …)` and the screen's own verdict stands.

**Admin surface.** `src/app/(app)/admin/moderation/decisions/page.tsx`
(`requireAdmin`, under `admin/layout.tsx:17`): the last 200 rows, filters
`task`, `verdict`, `axis`, `user`; each row links to the admin user page and,
where `target_id` exists, to the queue detail. The admin user page gets a
"Screen decisions" count with a link into the filtered list. `ph-no-capture` on
the table (`input_head` is content). No user-facing surface.

**Isolation.** Admin-only reads. The writer takes the screen's own `userId`
argument, never a request value.

**Tests.** `src/lib/prompts/screen-decisions.test.ts` (unit: shape, hash, head
only on refuse); extend `test:persona-publish`, `test:chat-publish`,
`test:card-moderation`, `test:images`: a `FAKE_SCREEN_REFUSE` / `_FLAG` run
leaves exactly one row with the right task/verdict/axis, an allow leaves none;
a row for user A is absent from a filter on user B; the prune deletes a
366-day-old row but not a held user's (extend `test:legal-hold`).
`test:route-guard` (new admin page), `test:guards`, `typecheck`, `lint`,
`db:explain` on the three indexes.

**Docs.** `publish-screen.md` §5 (the "what you can see" list — refusals are
now queryable); `content-policy-legal-reference.md` §1.1; `community.md` §10.1;
`moderation-runbook.md` §5 (recording decisions: the table replaces the
"private doc" for screen outcomes); `docs/features/community-moderation.md`.

### S4 · Admin access log on private-chat reads (T1-5) — 1 half-day

**Goal.** Every admin render or export of a user's private chats leaves a row
(PIPEDA Sch. 1 cl. 4.3.4/4.3.6; `/terms` §5).

**Data model.** Migration `0094_admin_access_log.sql`: `admin_access_log(id,
admin_user_id text NOT NULL, target_user_id text NOT NULL, chat_id text NULL,
action text NOT NULL CHECK IN ('view','export'), at bigint NOT NULL)`, index
`(target_user_id, at DESC)`. A new table rather than `moderation_action` because
that table's `reason` and `action` CHECKs are pinned to report vocabulary
(`community.ts:586-591`) — bending them costs more than a five-column table.
`wipeTestFootprint()` gains it (keyed by `target_user_id` and `admin_user_id`).

**Routes and pages.** `src/app/(app)/admin/users/[userId]/chats/page.tsx:33`
(after `requireAdmin()`), `chats/[chatId]/page.tsx` (inherits the parent —
write `chat_id`), and `src/app/api/admin/users/[id]/chats/export/route.ts:71`
(replace the `console.info`). One helper `recordAdminAccess()` in
`src/lib/auth/admin-access.ts`. Written *before* the read so a crashed render
still leaves the row. Fix the docblock at `export/route.ts:26` to be true.

**Isolation.** Admin-only; the log is read nowhere yet (SQL is the reader; a
"recent admin access" list on the admin user page is skipped — add when someone
asks to read it).

**Tests.** Extend `scripts/two-factor-tests.mjs` (it already has admin, admin-
without-2FA and plain-user fixtures): admin GET of the viewer → one `view` row;
export → one `export` row with `admin_user_id`; plain user → 403 and **no row**;
admin without 2FA → 307/403 and no row. `test:2fa`, `test:route-guard`,
`test:guards`, `typecheck`, `lint`.

**Docs.** `auth.md` §12 (one line), `content-policy-legal-reference.md` §1.3.

### S5 · AI disclosure line + `/safety` (T1-6) — 1 half-day

> **✅ DONE 2026-10-08 — as built, differs from the spec below on purpose.**
> The chat-room line sits **under the composer**, not in the headers: zen mode
> removes both headers and both collapse on scroll, so a header line is not
> persistent; the composer strip is on screen on every viewport, in zen and in
> image mode (owner call 2026-10-08). One component `src/components/ai-disclosure.tsx`
> (`AI_DISCLOSURE`, `AI_DISCLOSURE_SHORT`, `SAFETY_HREF`), mounted in
> `chat-panel.tsx` under the hint row and as "· AI-generated fiction" on the
> `/s/[id]` sticky ribbon. **No `/safety` page**: the line links to
> `/terms#safety` (§3 "Your wellbeing", which already renders the configurable
> helpline) — T1-6 allows "/safety or /terms section", and a new page meant six
> more edits for the same text. Drift guard: `src/components/ai-disclosure.test.ts`.
> Verified by `/browse` 2026-10-08: room at 1280 / 390 / 360 (touch styles
> forced), zen, `/s` logged-out at 1280 and 360, the Safety link landing.
> **Leftovers:** (1) SB 243 §22602(b) asks for a *protocol* — referral to a
> crisis line when a user expresses suicidal ideation in chat. Nothing in the
> chat pipeline detects that today; `/terms` §3 states only the helpline, and
> must not claim more until a detector exists. Owner + counsel decision.
> (2) No first-message chip (skipped; add if counsel asks). (3) The studio
> (`/studio`) is an assistant for image prompts, not a character companion, and
> carries no line. (4) `test:visual` baselines for the chat room and `/s` will
> shift by one line; regenerate on x86 (memory: baselines are x86).

**Goal.** A persistent "You're chatting with an AI character" line in the chat
room and on story pages, and a published self-harm protocol (AI Act Art. 50(1);
Cal. SB 243; NY GBL Art. 47).

**Code.** `src/components/ai-disclosure.tsx` exports `AI_DISCLOSURE` (the one
string) and `<AiDisclosure/>`. Mounted in `PortraitPanel`
(`chat-header.tsx:21`) and `MobileArtHeader` (`:238`) — both, or the mobile
viewport has none — and in the `/s/[id]` ribbon
(`src/app/(public)/s/[id]/[[...slug]]/page.tsx:275`). Real characters, no named
entities (guard 16). Not in the greeting row: the header is persistent on every
viewport, which is the "first interaction" the duty asks for; an inline chip on
message 1 is skipped, add if counsel wants it.

`src/app/safety/page.tsx` — sibling of `terms/` (root layout, no shell):
the self-harm protocol, the helpline (already configurable —
`ConsentGate`'s `helplineText`/`helplineUrl`, `consent-gate.tsx:34`; render the
same values), the "this is AI" statement. `PUBLIC_PATHS` + consent
`EXEMPT_PATHS` + footer link via `SAFETY_PATH`.

**Tests.** `test:jsx-entities`; a vitest drift guard modelled on
`app-shell-mounts.test.ts` asserting the three files import `AiDisclosure`;
`/browse`: chat room logged-in (desktop + coarse pointer), `/s/[id]` logged-out,
`/safety` logged-out. `test:route-guard`, `test:guards`, `typecheck`, `lint`.

**Docs.** `community.md` §7 routes; `content-policy-legal-reference.md` §1.5.

### S6 · Fold §1 into the docs + retention truth (T1-9, T2-7) — 1 half-day

**Recommendation on T2-7: correct the documents; do not build the purge.**
Why: (a) tombstoned `published_*` rows are load-bearing — version history,
pinned chats, forks and remixes reference them (`community.md` §3, §5,
"one-publication-forever"), and `moderation_action.target_id` points at them;
a purge is a new destructive path that has to honour S1 holds, the DSA Art. 20
six-month complaint window and the one-year 2258A window, and re-derive the
reference graph; (b) `/terms` promises nothing about it (§3 row A10 — no
retention statement exists), so the only false claims are in `docs/`; (c) the
honest sentence "removed content is unreachable publicly and retained until
manually purged; deleted accounts' private chat content is erased after 30
days" is defensible and matches the code. S10's `/privacy` states exactly that.

**Edits (grep-verified list; the acceptance grep is `grep -rn -i '90 days\|90-day\|12 months\|defaults OFF\|default OFF' docs/operations docs/architecture docs/features docs/README.md`):**

| File:line | Today | Change |
|---|---|---|
| `content-policy-legal-reference.md:167` | "removed public content 90 days internal then purged" | "retained until manually purged; unreachable publicly" (C15) |
| `:255`, `:265` | C-16 raised preservation to 12 months | "C-16's MRA amendments are NOT in force; 21 days governs" (C1) |
| `:349` | "runbook §3 still says 90 days — update to 1 year" | keep the instruction, mark done when the runbook edit lands (C2) |
| `:634` (§7.2) | "`CHAR_IMAGE_SCREEN` defaults OFF" | "mandatory, no default, since 2026-09-19" (C14) |
| `:639-645` (§7.3/7.4) | "21 days → 12 months" | 21 days (not in force), one year US |
| §3.1 | — | Quebec sentence (C3, D7); C-34 short title + 24 h; S-209 visual-only (C4, C5) |
| §3.2 | ~38 states; $150k | 46 states; $1,500–$50,000 / $250,000 (C6); 27 AV states, Texas medium-neutral (C7) |
| §3.3, §7.9 | Art. 50 timing | not delayed; Art. 27 rep required (C8) |
| §3.4 | Fapello 2026-08-24 | 2026-07-09; text-only out of Part 5 scope (C9) |
| §3.5 | § 184b covers fiction | possession no, distribution yes (C10) |
| §4.2, §4.3 | Segpay incest incl. step; no network update | step allowed at 18+; Mastercard GLB 13267 (C11, C12) |
| risk map §1 (`legal-risk-and-content-compliance.md`) | MATCH code | code 10 / 13 (C13) |
| `legal-risk-and-content-compliance.md:45` | "flag defaults OFF" | mandatory (C14) |
| `:476` | "90-day preservation duty" | one year (C2) |
| `moderation-runbook.md:60`, `:78` | 90 days | one year (US); add the MRA procedure: Cybertip.ca URL report, police on reasonable grounds, 21 days, no duty to monitor (C1, C2, T1-2 docs half); §0 table: CSAM scanning still open; §3 step order from S1 |
| `docs/README.md:139` | "90-day preservation duty" | "one-year (US) / 21-day (Canada) preservation" |
| `community.md:857` | "removed-content retention 90 days internal-only then purge" | "retained until manually purged" (T2-7) |
| `docs/architecture/llm-tasks-and-flows.md:212`, `docs/architecture/prompts.md:459` | "default OFF" | mandatory (C14 spill-over, outside T1-9's list but the same stale claim) |
| `legal-compliance-action-plan.md` header | — | link to this plan; mark T1-9 done |
| `/terms` | — | no retention sentence exists, nothing to correct; §7 gets S2's `/report` line when S2 lands |

Acceptance: the grep returns only historical mentions inside
`legal-compliance-action-plan.md` §1 (which quotes the old claims by design) and
`docs/archive/`.

### S7 · Public = SFW, server-side (T2-1) — 6 half-days

**Goal.** No logged-out-reachable read returns an NSFW row (Stripe restricted
list; card-network monitors crawl anonymously). Blur is not a filter.

**Owner gate first.** This reverses `community.md` §8.1 ("explicit pages stay
indexed"). Record the decision there before starting.

**Data model.** Migration `0095_published_nsfw.sql`: `nsfw boolean NOT NULL
DEFAULT true` on `published_character`, `published_chat`, `published_persona`
(default `true` = every existing row is NSFW until re-screened — conservative,
and the reason the backfill exists); `published_character_version.screen_explicit`,
`published_chat.screen_explicit`, `published_persona_version.screen_explicit`
(nullable, the raw screen output — so the derived `nsfw` can always be
recomputed); partial index `(nsfw) WHERE removed_at IS NULL` per table, EXPLAINed
with `--nulls 0` at 200k rows (the anonymous read is the hot path).
`scripts/backfill-nsfw.ts` re-runs `publish_screen` on every live row (budget
flag, resumable, platform credential — rule 10) and writes both columns.

**Prompt change.** `publishScreenResultSchema` gains `explicit: z.boolean()`;
the `publish_screen` seed gains one output line: *"`explicit`: true when the
text contains sexual content, nudity or graphic violence; when unsure, true."*
→ new version, playground gate, and the S3 fixture set re-run plus 4 SFW
controls (a cosy slice-of-life card, a PG adventure story, a SFW persona, a
neutral bio). A/B via `prompt:ab --prompt` as in S3. `card_screen` ignores the
field.

**Code.** `src/lib/community/nsfw.ts` (`effectiveNsfw`, §4.3); the publish
cores (`published-catalog`, `published-chats`, `published-personas`) write
`nsfw` at publish and version publish; `setCatalogTags` (`published-catalog.ts:686`)
recomputes on tag edit and fans out to the character's live chats and images'
JOIN (no image column — the read JOINs `published_character.nsfw`). Every
`liveOnly()` table gains `visibleTo(viewerId)`; every read in the §3/A8 table
takes `viewerId` (`prefetchSession()` already runs on those pages — pass
`session?.user?.id ?? null`): `listCatalog`, `listPublicCharacters`,
`listGallery`, `listGalleryForCharacters`, `listGalleryImages`,
`getPublishedImage`, `getPublishedChat`, `listPublishedChats`,
`listPublishedChatsForCharacter/Persona/User`, `getPublishedPersona`,
`getPublicProfile`'s tabs, `listTagImages`, `sitemapEntries`, `resolveOgCard`
(→ blur when `nsfw`, generalising `explicit`), `isPublishedImageHash` (the
`/img/[hash]` public branch: an anonymous request for an `nsfw`-only hash is
404 — the byte route is a read too). `/t/[tag]`: `if (!isBrowsableTag(key))
notFound()` for all viewers (closes `stripe-survival-plan.md` §7 bullet 1;
bullet 2 is closed by `resolveOgCard` reading `nsfw`).

**Routes and pages.** No new route. Deep links under `(public)` throw
`notFound()` for anonymous+nsfw; verify with `curl -I` that the status is a real
404 (the `loading.tsx` trap applies only to `(discover)` and the `@modal` slot,
`§3`). `/img/[hash]` returns the same 404 it already uses for every
unauthorised case.

**Isolation.** Unchanged (public tables). The new axis: anonymous vs signed-in.
Test both.

**Single-source.** `effectiveNsfw()`; `visibleTo()` per table beside
`liveOnly()`; a drift test that no list function in
`published-*.ts` / `gallery.ts` / `sitemap.ts` / `og.ts` calls bare `liveOnly()`.

**Tests.** New `scripts/public-sfw-tests.mjs` → `test:public-sfw`, booted
server, fake seam (`FAKE_MARKERS` in `publish-screen.ts` gains
`FAKE_SCREEN_EXPLICIT` → `{verdict:"allow", explicit:true}`; the image side
already has explicit through `image_screen`'s fake): publish one explicit
character, chat, persona, image and one SFW of each; logged-out fetch of `/`,
`/c/[id]`, `/s`, `/s/[id]`, `/p/[id]`, `/i`, `/i/[id]`, `/t/[tag]`,
`/u/[handle]`, `/og/*`, `/sitemap.xml`, `/img/[hash]` → explicit absent / 404 /
blurred, SFW present; signed-in fetch → both present; `/t/nsfw` → 404 both
ways; a tag edit to `nsfw` flips the character and its chats. Plus the existing
`test:community-browse`, `test:community-images`, `test:community-share`,
`test:public-library-native`, `test:route-guard`, `test:guards`, `typecheck`,
`lint`, `db:explain` on the new predicates. Staging: a logged-out self-crawl
(`curl` the sitemap, fetch every URL, `grep -i` the Segpay vocabulary from
S8's list) documented as a command in `moderation-runbook.md`, run by the owner
before the processor application.

**Observability.** `reportError("nsfw/recompute", …)` if the tag-edit fan-out
fails; `community.sfw.backfill` progress logs with counts only.

**Docs.** `community.md` §8.1 (the reversal) + §3 (the column) + §10.1 (the
new axis); `publish-screen.md` §1 verdict table; `content-policy-legal-reference.md`
§1.3; `stripe-survival-plan.md` §7 (both bullets closed) and §8 (partially
shipped — vendor classifier and periodic crawl remain).

### S8 · Keyword deny-list on public strings (T2-2) — 2 half-days

**Goal.** No tag, title, handle, bio, display name, comment or public
description contains a term from the processor vocabulary (Segpay; AN 5196).

**Code.** `src/lib/images/visual-identity.ts:33` exports `MINOR_AGE_MARKERS`
(today private). `src/lib/community/deny-list.ts`:

```
export const DENY_MINORS = MINOR_AGE_MARKERS;                       // imported, never copied
export const DENY_FAMILY = ["incest", "daddy", "mommy", "mummy", …];   // biological/close-relative terms; "step" words per D1
export const DENY_NONCONSENT = ["rape", "raped", "assault", "asleep", "drugged", "passed out", "blacked out", "kidnap", "capture", "chloroformed", "unconscious", "hypnotized", "drunk", "intoxicated", "inebriated", "stoned"];  // C11 verbatim
export const DENY_BESTIALITY = ["bestiality", "zoophilia", …];
export function deniedTerm(text: string): string | null           // word-boundary, case-folded, digit rule OFF
export const DENIED_TERM_MESSAGE = (t) => `“${t}” can't be used on public pages.`
```

Applied as `.superRefine` in `src/lib/community/validators.ts`: `HandleSchema`
(`:128`), `BioSchema` (`:222`), `ChatTitleSchema` (`:276`) + the description
schema, `CommentBodySchema` (`:454`), `DisplayNameSchema` (`:505`),
`CharacterNameSchema` (`:434`); and in the publish core for the server-derived
strings (character name + tags via `normalizeTags`, `characters.ts:745`;
persona name/description). Public strings only — cards, private chats, private
personas untouched.

**Tests.** `src/lib/community/deny-list.test.ts` (vitest): every term in every
sub-list is rejected by every listed schema (the drift guard — a schema that
loses its refine fails here), word-boundary cases pass (`kidding`, `childhood`,
`minority` allowed; `teen 18+` **rejected** — Segpay's "18+" exception is a
product call, default is reject), and the message names the term. Extend
`test:persona-publish` / `test:chat-publish` with one denied title each → 422.
`typecheck`, `lint`, `test:guards`.

**Known false positives (accepted):** "minor" (music), "capture" (photography),
"drunk" in a comment about a party. The message names the term so the user can
rephrase; the private surfaces are unaffected.

**Docs.** `content-policy-legal-reference.md` §1.1 (the unscreened-strings
paragraph), `publish-screen.md` §1 table (comments/bios row).

### S9 · Statement of reasons + appeal (T2-3) — 3 half-days

**Goal.** Every removal tells the author what, which rule, whether automated,
and how to contest; the contest lands in the queue (DSA Art. 17, Art. 20).

**Data model.** Migration `0096_statement_of_reasons.sql`: `notification`
gains `rule_ref text NULL` (closed union `TERMS_RULES = ["terms#4-minors",
"terms#4-nonconsent", "terms#4-harassment", …]`, CHECK-pinned), `automated
boolean NOT NULL DEFAULT false`, `detail text NULL` (admin free text, ≤ 500);
`REPORT_REASONS` gains `appeal` (both CHECKs regenerated); `MODERATION_ACTIONS`
gains `reinstate`. `moderation_action.reason` CHECK follows `REPORT_REASONS`.

**Routes and pages.** `POST /api/community/appeals` (`withUser`): body
`{ notificationId, statement }` → verifies the notification belongs to
`userId` and is `content_removed` (owned-row check — isolation), then
`createReport` with reason `appeal`, reporter = the author, target = the removed
item, note = statement. The inbox (`inbox/page.tsx:209-224`) renders the
statement of reasons (rule label from `TERMS_RULES`, detail, "automated: no")
and a "Contest this decision" controlled form (one per notification; a second
POST is 409). The admin queue shows `appeal` reports on the removed target's
detail; a new action `reinstate` in the actions route dispatches
`moderationReinstate` in `removal.ts` (the inverse cascade: clear `removed_at`/
`removed_kind` on the root and on cascaded rows stamped with the same action id
— which means the cascade audit's `removed` list is the undo list; images whose
bytes were purged cannot be reinstated and the action reports them). The
`moderationRemove` input gains `ruleRef` + `detail`; the admin remove dialog
requires `ruleRef`.

**Isolation.** Appeal writes are scoped to notifications owned by `userId`;
cross-user test: B cannot appeal A's removal (403/404), and A's appeal is not in
B's inbox.

**Tests.** Extend `scripts/community-notifications-tests.mjs`
(`test:community-notifications`): removal → notification body has `ruleRef`,
`automated=false`, `detail`; appeal → `content_report` row with reason
`appeal`; duplicate appeal → 409; cross-user → 403. Extend
`test:community-removal`: reinstate a chat → live again, its forks un-flagged;
reinstate an image whose blob is gone → reported as not reinstatable.
`test:route-guard`, `test:guards`, `typecheck`, `lint`.

**Docs.** `community.md` §5 (reinstate row; statement fields);
`moderation-runbook.md` §6 DSA table (Art. 17 ✅, Art. 20 ✅);
`docs/features/community-moderation.md`.

### S10 · The paperwork bundle (T2-4) — 2 half-days code

**Goal.** `/privacy`, `/contact`, `/dmca`, `/2257`, `/terms` additions exist,
are public, linked, and say only true things.

**Code.** Four pages as siblings of `terms/` (root layout — the gate they
inherit is *none*, deliberately, same as `/terms`); `PUBLIC_PATHS` entries with
comments; consent `EXEMPT_PATHS`; footer links through the URL constants; the
sitemap's `staticPaths` (`sitemap.ts:38`) lists them. `/privacy` renders the
retention table from the imported constants (§4.4) — deleted-account content
`DELETED_ACCOUNT_RETENTION_DAYS`, raw task bodies + traces
`RAW_BODY_RETENTION_DAYS`, webhook archive 180 d (name the constant when
`instrumentation-node.ts:782` gets one), removed public content "until manually
purged", the publisher-identity link (D6), the trace sink, the breach process.
`/terms` gains governing law, arbitration, retention (owner/counsel text; the
plan ships the section scaffold with the retention sentence only). `/dmca` and
`/contact` ship **without** a footer link until the owner supplies the agent
and representative — a page with a placeholder agent is a false record.

**Tests.** `test:route-guard` (four new public paths); `test:jsx-entities`;
`/browse` logged-out on each; a vitest that `/privacy` renders the same number
`DELETED_ACCOUNT_RETENTION_DAYS` exports (drift guard). `test:guards`,
`typecheck`, `lint`.

**Docs.** `community.md` §7; `content-policy-legal-reference.md` §1.5;
`moderation-runbook.md` §6 (Arts. 11–13 rows).

### S11 · Machine-readable marking on PNGs (T2-5) — 3 half-days

**Goal.** Every delivered PNG carries a machine-readable "AI generated" mark
that survives the avatar byte-copy (AI Act Art. 50(2); Code of Practice, which
is standard-agnostic).

**Scope decision.** Ship the **XMP packet in a PNG `iTXt` chunk** carrying
IPTC `DigitalSourceType = trainedAlgorithmicMedia` plus `Iptc4xmpExt:AIGenerated`
— the Code of Practice's recognised label, no signing key, no new dependency (a
PNG chunk writer is ~40 lines: CRC32 via `zlib.crc32`, splice after `IHDR`;
`sharp` 0.33 cannot write PNG text chunks). C2PA (signed manifest) is the
upgrade path and is an owner question first (§2). An invisible watermark is out
of scope (vendor).

**Where.** `src/lib/images/deliver.ts`, **before** the sha256 that becomes
`generated_image.hash` and before `putBlob` — the hash is of stored bytes and
the provenance gate (`provenance.ts`) compares stored hashes, so the mark must
be inside the hashed bytes. The §10.3 avatar copy is a byte copy, so it inherits
the chunk for free; tiles (`tiles.ts`, sharp resize) are derivatives and are
**not** marked (state it).

**Tests.** `src/lib/images/png-xmp.test.ts`: write → parse back → the chunk is
present, CRC valid, the image still decodes with `sharp`; `deliver.test.ts`:
delivered bytes contain the packet; `test:images` (booted): the avatar copy of
a delivered image contains it byte-for-byte; `test:image-provenance` or the
equivalent gate suite still passes (hash membership unchanged in principle).
`typecheck`, `lint`, `test:guards`.

**Docs.** `docs/architecture/community.md` §3.3 / §10.2 (the mark is inside the
hashed bytes), `content-policy-legal-reference.md` §3.3, `deployment.md` §8 R2
subsection (one line).

### S12 · Trim the trace sink for screens (T2-6) — 1 half-day

**Goal.** A screen trace in Langfuse holds the verdict and a short head, not the
full screened text (PIPEDA s.10.1(7)).

**Code.** `clampIo(text, task)` in `src/lib/prompts/platform.ts:325-331`; the
two call sites (`:411-412`) pass `run.task`; `SCREEN_TRACE_IO_CLAMP_CHARS =
2_000` for tasks in a `SCREEN_TASKS = ["publish_screen", "card_screen",
"image_screen"]` const derived from the task registry (a drift test asserts
every `cogsClass: "platform"` + `internal` task is in it — no second list typed
by hand). `userId` stays on the trace (erasure enumerates by it,
`platform.ts:48-49`); the action plan's "or hash the user id" alternative is
rejected for that reason. The durable record of a screen outcome is S3b's
`screen_decision` row, which is why the trace can be short.

**Tests.** `platform.test.ts` unit: a 50 k-char screen input clamps to 2 000
with the marker; a chat input does not. `test:langfuse` (stack up) asserts a
`publish_screen` trace input length ≤ 2 100. `typecheck`, `lint`, `test:guards`.

**Docs.** `langfuse-local-dev.md` (the clamp paragraph at `:114-117` + a prod
retention sentence), `content-policy-legal-reference.md` §1.3.

---

## 6. The first slice — S1 + S2, ready to start

Agreed with the action plan's candidates, for two reasons beyond exposure order:
S2's "remove first" is only honest once S1 exists (a takedown removal today
drops the bytes the evidence duty says to keep), and both touch
`removal.ts`, `moderation_action` and the queue, so one session holds the
context. Sequence: S1 lands first (migration `0092`), S2 on top (`0093`). S3
can run in parallel in a second session — it touches only `tasks.ts` seeds,
`config/`, and `publish-screen.md`.

### S1 in detail

1. **Schema** — `src/db/schema/community.ts`: `legalHold` table (§4.1) beside
   `moderationAction`; `MODERATION_ACTIONS` in `types.ts:132` +=
   `"hold" | "release_hold"`; `CascadeAuditSchema` in `community/validators.ts`
   += optional `hold`. `npx drizzle-kit generate` → review `0092_legal_hold.sql`
   (expect: CREATE TABLE, two partial indexes, DROP/ADD of
   `moderation_action_action`), `npm run db:migrate` on dev, then
   `npm run test:migration-checksums -- --update` per its header. Down migration in
   `migrations/down/`.
2. **Module** — `src/lib/community/legal-hold.ts` (§4.1 API). `HOLD_DAYS_CA = 21`,
   `HOLD_DAYS_US = 365` with a `legal-hold.test.ts` that fails if either literal
   appears elsewhere in `src/` (the `SAFETY_MARGIN` drift-guard pattern).
3. **Doors** — in this order, each one import + one line:
   `account-erasure.ts:237-243` (NOT IN), `run-lifecycle.ts:56` raw-body prune
   (NOT IN), `store.ts:95` third probe, `library.ts:258`, `character-store.ts:650`,
   `personas.ts:226`, `chats.ts:1500,1610,1704` (`assertNotHeld`), `auth.ts`
   `deleteUser.beforeDelete`. Then `src/app/api/admin/users/route.ts:76`: replace
   `auth.api.banUser` with `banUser` from `removal.ts` so a ban is one path.
4. **Admin** — actions route cases; the block on the admin user page (controlled
   inputs: reason select, until date, reference text); `LEGAL_HOLD_API` if the
   block posts to its own route rather than the actions route (prefer the
   actions route — one door).
5. **Errors** — `LegalHoldError` → 409 `conflict` at the four user-facing
   routes (`api/images/[id]`, `api/characters/[id]`, `api/personas/[id]`, the
   chat routes) with the generic message; `reportError("legal-hold/gate")`.
6. **Tests** — `scripts/legal-hold-tests.ts` + `test:legal-hold` in
   `package.json` and in `scripts/ci-db-suites.mjs` (the single-sourced CI list);
   `wipeTestFootprint()` += `legal_hold`.
7. **Docs** — runbook §3 step order; community.md §5 row; CLAUDE.md sentence.

### S2 in detail

1. **Schema** — `content_report` columns + nullable reporter + CHECK; reason
   `nonconsensual_takedown` in `REPORT_REASONS` (`types.ts:66-72`),
   `REPORT_REASON_LABELS`, `isPriorityReason`; `REPORT_SLA_HOURS` + `reportDueAt`
   in `reports.ts`; migration `0093` with the backfill `UPDATE … SET due_at =
   created_at + CASE reason …` (the drift test compares the CASE to the constant).
2. **Helper** — `src/lib/auth/turnstile.ts` `verifyTurnstileToken(token, ip)`;
   `parsePublicUrl` in `community/urls.ts` (accepts absolute or path-only; maps
   `/c/<id>[/slug]`, `/s/<id>`, `/p/<id>`, `/i/<id>`, `/u/<handle>`, and the
   lightbox `?img=`; rejects everything else); `RateBucket` += `report_public`.
3. **Route** — `src/app/api/report/route.ts` (public; the verification ladder of
   S2 above); `src/proxy.ts` `isPublic()` prefix with comment; route-guard
   allowlist entry with reason.
4. **Page** — `src/app/report/page.tsx` + a client form component; `REPORT_PATH`;
   `PUBLIC_PATHS` + consent `EXEMPT_PATHS`; footer link ("Report content").
5. **Queue** — `moderation-queue.ts` projection (`dueAt`, `overdue`), sort,
   `ui.tsx` clock; detail shows contact/statement under `ph-no-capture`.
6. **Loop** — `startReportSlaLoop()` in `instrumentation-node.ts` (hourly,
   advisory lock `RETENTION_LOCK_KEY + 1`), `overdue_notified_at` stamp,
   `priorityReportEmail` with the OVERDUE subject variant.
7. **Copies** — `removeIdenticalCopies(hash, kind)` in `removal.ts`, called from
   `moderationRemove` for `image` when the resolving report's reason is
   `nonconsensual` or `nonconsensual_takedown`.
8. **Tests** — `scripts/public-report-tests.mjs` + `test:public-report` (+ CI
   list); the existing suites named in S2.
9. **Docs** — runbook §1/§2, community.md §7/§8, `/terms` §7, auth.md §13,
   `.env.production.example`.

---

## 7. Not covered, and what the audit got wrong

**Could not be mapped to code, or deliberately left out of Tier 1/2:**

- **Langfuse trace prune under a legal hold** (S1). `prunePlatformTraces`
  deletes by age at the sink; per-user exemption would need a per-trace query
  loop against Langfuse. The DB row (`llm_task_run`, gated) is the record.
- **The screen-refuse byte purge** (`deliver.ts:193-197`) is before any hold can
  exist. Row, prompt, model and verdict remain. Accepted.
- **C2PA signed manifests** (S11 ships the XMP/IPTC label only) and any
  invisible watermark — vendor/owner questions first.
- **A CAPTCHA-free abuse gate** for `/report` when Turnstile keys are unset (dev,
  and prod until T1-8): the rate limit alone applies. `check:env` warns today.
- **Geo awareness in the app** (A7): nothing in Tier 1/2 reads `cf-ipcountry`;
  the geo-block stays edge-only and bypassable until T1-7.
- **Chat `deleteChat` soft-trash** is not gated by the hold (it deletes nothing);
  a later hard purge of trashed chats, if one is ever built, must import the hold.
- **`pruneEntityViews`** (`views.ts:172`) has no caller; unrelated to holds,
  noted because C15 counts sweeps.
- **T2-7 purge** — recommended *not* built (S6). If the owner wants the purge
  anyway, it is a new slice after S9 (it must know about reinstatement) and
  imports `heldUserIdsSubquery`.
- **The "teen 18+" Segpay exception** (S8) defaults to reject; allowing it is a
  product call.
- **Monthly flagged-content export** for a processor (T3-2) — Tier 3.
- **`allow` verdicts are not stored** in S3b's decision log (counts live in
  `usage_event`); "how often does the screen run" is answerable, "what did it
  allow" is not, by design.

**Audit rows that were wrong** — the full list is §3. The two that changed a
design: A6's "column on `user`" (the row does not survive; §4.1 uses a table)
and A8's "explicit is a rating" (it is image-only; §4.3 adds the text axis).
The two that changed scope: A6 named five destructive paths, the tree has nine;
A8 claimed on-page blur exists, it does not (only the OG card).

**Verified in the tree vs taken from documents.** Every `file:line` here was
read in source on 2026-09-20. Legal durations (21 d / 1 y / 24 h / 48 h / 72 h),
statutory citations, processor vocabulary and the §1 corrections are taken from
the action plan and were not re-verified. `prompt:ab`'s support for a
non-chat prompt was read from its header (`--prompt <json>`), not run.

---

## 8. Execution prompts — one per slice

### Rules for every session

- **Each block is self-contained**: it restates goal, acceptance, files, invariants,
  owner dependencies and the verification commands. It also names sections of this
  plan for detail; the plan lives in the repository, so a fresh session has it.
- **Order**: S1 before S2 (S2 says what degrades without it). S3 before S7 (S7's
  prompt version builds on S3's). S3b and S12 both derive `SCREEN_TASKS` — whichever
  lands first creates it, the other imports it (both prompts say so). S9 before any
  future tombstone purge. S13 after S3b (it writes decision rows). Everything else
  is independent; parallel worktrees are fine.
- **Migration numbers** in the prompts are the expected landing order from `0091`;
  use the next free number if it is taken, and let `drizzle-kit check` +
  `test:migration-checksums` prove there is no collision.
- **Spend**: S3, S7, S13 and S16 call real providers (single calls / small
  fixture sets, never load tests). Everything else runs on the fake seams.
- **When a session finishes** it marks its slice **✅ DONE** in the §0 status board
  AND in its own §8/§9 heading, and records leftovers (untested paths, skipped
  items, owner follow-ups) in a short list directly under its prompt block. It does
  **not** commit — the owner reviews and commits with the `git-committer` agent.
- **Modes**: *delegate* = paste and let it run; */feature* = the session follows the
  `/feature` skill (`docs/feature-playbook.md`) — every code slice, because
  `CLAUDE.md` requires it; *plan mode → /feature* = the session presents its plan
  for approval (Shift+Tab into plan mode, or ask it to) before writing code, then
  follows `/feature`. **Effort** is the thinking budget to set for the session.

### Session assignments

| Slice | Model | Effort | Mode | Why this model |
|---|---|---|---|---|
| S1 | Fable 5.1 | high | plan mode → /feature | nine destructive doors + an auth hook; a missed door is silent evidence loss |
| S2 | Opus 5 | high | plan mode → /feature | the plan's only public API; abuse gate + SLA loop + cascade change |
| S3 | Opus 5 | medium | /feature | prompt edit, but spends real money and needs judgment on 14 verdicts |
| S3b | Sonnet 5 | medium | /feature | one table, one writer, four call sites |
| S4 | Sonnet 5 | low | /feature | five-column table + three call sites |
| S5 | Sonnet 5 | low | /feature | one component, three mounts, one page |
| S6 | Sonnet 5 | medium | delegate (docs only; no /feature) | many small edits, no code; needs care, not judgment |
| S7 | Fable 5.1 | high | plan mode → /feature | largest slice; reverses a product decision; touches every public read |
| S8 | Sonnet 5 | medium | /feature | one list, seven refines, a vitest drift guard |
| S9 | Opus 5 | high | plan mode → /feature | inverse cascade over the audit trail; owned-row appeal |
| S10 | Sonnet 5 | medium | /feature | pages + constants; the trap is typing a number |
| S11 | Opus 5 | medium | /feature | binary PNG chunk + hash ordering subtlety |
| S12 | Sonnet 5 | low | /feature | two-argument change + a derived set |
| S13 | Fable 5.1 | high | plan mode → /feature | security rule 10, a sixth mandatory env var, latency on every send |
| S14 | Sonnet 5 | low | delegate | one read-only script |
| S15 | Opus 5 | medium | plan mode → /feature | touches the ONE onboarding predicate (route-group trap) |
| S16 | Opus 5 | medium | /feature | measurement gate decides whether the flip ships |

### Self-check of the prompts (2026-09-20)

Every block was re-read against the four rules of the deliverable (goal,
acceptance test, files, invariants, owner items, verification commands, the
closing line) and against the tree. Fixed in this pass:

- Nine blocks had the closing sentence line-wrapped so a grep for it failed;
  every block now ends with the exact line, preceded by the mark-done step.
- Tier 3 blocks had no headings, so a session could not "mark its heading";
  they now have one each.
- S1 relied on a Better Auth `deleteUser.beforeDelete` hook without saying where
  it is proven: `node_modules/better-auth/dist/api/routes/update-user.mjs:309-310`
  runs it before the hard delete on both delete paths. The prompt now cites it.
- S3b and S12 both create `SCREEN_TASKS`; each now says to import it if the
  other landed first.
- S7 did not say which prompt version to build on if S3 had landed; it does now.
- S10's `npx vitest run src/app` was too broad; it now names the new test file.
- S13's `npm run test:task-exec` and `test:images` exist (`package.json:115,149`);
  `test:chat-screen`, `test:legal-hold`, `test:public-report`, `test:public-sfw`
  are the four suites the slices create — each prompt says to add its suite to
  the single-sourced CI list (`scripts/ci-db-suites.mjs` or `ci-http-suites.mjs`).
- No block reads `userId` from a request, defaults a moderation var, or widens
  fail-open — re-checked line by line.

### S1 — Legal hold — ✅ DONE 2026-10-08 (`247f55764` schema · `cf0edb4a7` code · `fa8bed6dd` tests · `0c8a48228` docs)

```text
SESSION: Fable 5.1, effort high, mode plan mode → /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S1 (legal hold) of docs/roadmap/engineering/legal-resilience-plan.md
in this repository (Char: Next.js App Router, Better Auth, Postgres/Drizzle). Read that
plan's §4.1 and §6 "S1 in detail" first, then docs/operations/legal-compliance-action-plan.md
§3 T1-1 for the why. Follow docs/feature-playbook.md end to end. Do not write code before
you have read the files named below.

GOAL. A hold placed on an account (optionally narrowed to one image hash) survives every
destructive path in the repo until an admin releases it. MRA s.4 (21 days, Canada) and
18 U.S.C. 2258A (one year, US). No code today has any exemption.

ACCEPTANCE. New suite scripts/legal-hold-tests.ts wired as `npm run test:legal-hold` and
added to scripts/ci-db-suites.mjs. It must prove: (1) a user deleted past
DELETED_ACCOUNT_RETENTION_DAYS but under hold is NOT erased by eraseExpiredDeletedAccounts()
and their generated image bytes survive deleteBlobIfUnreferenced(); (2) banUser() on a held
user tombstones content but purges no bytes; (3) releasing the hold lets the next sweep erase
and the blob probe delete; (4) deleteUserImage / deleteLineage / deletePersona / clearChat /
truncateMessages for a held user throw LegalHoldError and the HTTP routes return 409
`conflict` with a generic message; (5) Better Auth deleteUser for a held account is refused
(403) by a deleteUser.beforeDelete hook; (6) an expired hold (until < now) gates nothing;
(7) a second user's identical data is untouched throughout (cross-user isolation).

DATA MODEL. New table legal_hold in src/db/schema/community.ts: id text PK (short-id),
user_id text NOT NULL with NO foreign key (it must outlive the user row — Better Auth
hard-deletes `user`; the tombstone is a jsonb doc in deleted_account_audit, see
src/lib/auth/account-cleanup.ts:45-58), image_hash text NULL, reason text NOT NULL
CHECK-pinned to a closed union via sqlList() (csam_report | takedown | law_enforcement |
other), reference text NULL (never content), placed_by text NOT NULL, placed_at bigint,
until bigint NOT NULL, released_at bigint NULL, released_by text NULL. Partial indexes on
(user_id) and (image_hash) WHERE released_at IS NULL — EXPLAIN both with
`npm run db:explain -- --table legal_hold --rows 200000 …`. MODERATION_ACTIONS in
src/lib/community/types.ts:132 gains "hold" and "release_hold"; regenerate the
moderation_action_action CHECK (src/db/schema/community.ts:586) in the migration.
CascadeAuditSchema (src/lib/community/validators.ts) gains an optional `hold` object.
`npx drizzle-kit generate` → review migrations/0092_legal_hold.sql → `npm run db:migrate`
→ update migrations/checksums.json per scripts/migration-checksum-guard.mjs. Add
`legal_hold` to wipeTestFootprint() in scripts/lib/test-cleanup.mjs (cross-user group).

THE ONE MODULE. src/lib/community/legal-hold.ts exports activeHoldForUser(userId),
activeHoldForHash(hash) (a hash hold OR the generating user's account hold — join
generated_image.user_id), heldUserIdsSubquery() (drizzle SQL for NOT IN), placeHold(),
releaseHold() (both write a moderation_action row with target_kind "account"),
assertNotHeld(userId) throwing LegalHoldError, and the constants HOLD_DAYS_CA = 21,
HOLD_DAYS_US = 365. Add a drift test (legal-hold.test.ts) that fails if either literal
appears anywhere else in src/. No other module knows the table.

THE NINE DOORS (enumerated from code; gate each with ONE import + ONE line):
 1. src/lib/auth/account-erasure.ts:222 eraseExpiredDeletedAccounts — the select at
    :237-243 gains `AND user_id NOT IN heldUserIdsSubquery()`.
 2. src/lib/auth/auth.ts:256-264 deleteUser — add a beforeDelete hook that throws
    APIError FORBIDDEN when activeHoldForUser() — Better Auth runs it before the hard delete on
    both delete paths (node_modules/better-auth/dist/api/routes/update-user.mjs:309-310,
    :361-362); this is the only place that keeps the account row (email, signup time) because retireDeletedUser runs AFTER the hard delete
    and immediately purges llm_task_run and user_secret (account-cleanup.ts:116,129).
 3. src/lib/community/removal.ts:562 tombstoneAllUserContent and :618 banUser — NOT gated:
    tombstoning is "remove first" and destroys nothing.
 4. src/lib/community/removal.ts:352 moderationRemove — NOT gated, same reason.
 5. src/lib/images/library.ts:258 deleteUserImage — assertNotHeld(userId) first line.
 6. src/lib/characters/character-store.ts:650 deleteLineage — assertNotHeld first line
    (the FK at src/db/schema/images.ts:74-78 cascades generated_image silently).
 7. src/lib/personas/personas.ts:226 deletePersona — assertNotHeld (FK images.ts:79-83).
 8. src/lib/chat/chats.ts:1500 truncateMessages, :1610 clearChat, :1704
    deleteChatsForCharacter — assertNotHeld. deleteChat (:1574) is soft; leave it.
 9. src/lib/images/store.ts:95 deleteBlobIfUnreferenced — add a THIRD probe:
    activeHoldForHash(hash) ⇒ return without deleting. Every byte-loss path converges here
    (deliver.ts:197,350; library.ts:277; published-images.ts:444).
Also: src/lib/prompts/run-lifecycle.ts:56 pruneRawTaskBodies gains the NOT IN. And
src/app/api/admin/users/route.ts:76 currently bans via auth.api.banUser, bypassing the §5
cascade — route it through banUser() from removal.ts so a ban has one path.
Deliberately NOT gated (do not "fix"): purgeImageCache (src/lib/images/purge.ts:25) — a
CDN purge removes public access, which the duty requires; the screen-refuse purge at
deliver.ts:193-197 runs before any hold can exist; prunePlatformTraces (Langfuse, by age).

ADMIN. POST /api/admin/moderation/actions (src/app/api/admin/moderation/actions/route.ts,
withAdmin, exhaustive switch with assertNever) gains cases "hold" and "release_hold".
The admin user page src/app/(app)/admin/users/[userId]/page.tsx (requireAdmin at :184)
gets a "Legal hold" block: active holds, place (reason select, until date, reference),
release. Plain controlled inputs; no react-hook-form. API paths only via src/lib/api-urls.ts.

INVARIANTS THAT APPLY. CLAUDE.md security rules 1, 2, 4 (withAdmin only; identity from
session); fragility guards 1 (assertNever), 3 (single-source constants + drift test), 4
(safeParse the cascade jsonb), 5 (closed unions), 6 (userId-scoped reads; the hold predicate
takes the store function's own userId argument), 8 (db client, no raw pgPool), 9, 10. New
failure paths call reportError("legal-hold/gate", err, { door, userId }) from
src/lib/report-error.ts. No user content in any log or error.

OWNER DEPENDENCIES. None for the code. T1-2 (NCMEC ESP registration) is parallel.

DOCS. docs/operations/moderation-runbook.md §3: new step order — place hold (admin UI)
→ remove → ban → file the report → release after the window; replace the "do not run the
retention sweep" prose. docs/architecture/community.md §5: one row for the hold. CLAUDE.md:
one sentence that every destructive path imports src/lib/community/legal-hold.ts.
docs/architecture/storage-guarantees.md if it lists erasure invariants.

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:legal-hold && npm run test:community-removal &&
npm run test:account-erasure && npm run test:2fa. Run the new migration on the dev DB and
EXPLAIN both partial indexes. Execute every new raw-SQL fragment at least once.

WHEN DONE. Mark S1 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

**Leftovers (S1, 2026-10-08):**
- **Not done:** `src/app/api/admin/users/route.ts` still bans via Better Auth
  (`auth.api.banUser`) instead of `banUser()`. That route supports temporary
  bans with free-text reasons; `banUser()` is permanent and tombstones all
  content, so unifying them is a product decision. The route now calls
  `preserveSessionsIfHeld` before its ban/revoke, so a hold loses nothing there.
- **Untested behaviourally:** the `llm_task_run` raw-body prune door (door 1b) —
  a test would need a zero-day retention run that scrubs every raw task body in
  the dev DB. Its wiring is pinned by `legal-hold.test.ts`.
- **Beyond the spec:** holds carry a `session_snapshot` (login IPs) appended to
  by every ban/revoke under the hold; the CSAM upload screen places a
  `csam_report` hold automatically (`placed_by = system:csam-screen`).
- **Tip-off:** a held user's refused action answers a generic 409 / 403
  ("isn't available right now" / "can't be deleted right now. Please contact
  support"). Whether even that is a tip-off under the MRA is counsel question 7
  in `csam-evidence-capture-and-preservation.md`.
- **EXPLAINed** at 200k rows: the per-user and per-hash lookups both use their
  partial indexes (~0.02 ms).

### S2 — Logged-out `/report` intake with a due clock

```text
SESSION: Opus 5, effort high, mode plan mode → /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S2 (logged-out report/takedown intake) of
docs/roadmap/engineering/legal-resilience-plan.md. Read the plan's §4.2, §5 S2 and §6
"S2 in detail" first, then docs/operations/legal-compliance-action-plan.md §3 T1-3. S1
(legal hold, migration 0092) is expected to have landed; if it has not, build S2 anyway and
note that "remove first" purges bytes until S1 exists. Follow docs/feature-playbook.md.

GOAL. A person without an account can file a removal request against a public URL; the
report carries a due clock (48 h for the new reason); the admin queue shows overdue first
and emails admins once when a report passes due; removing an image also removes identical
copies. TAKE IT DOWN Act §3 (48 h), Mastercard AN 5196 / Visa VIRP (unauthenticated
complaint portal), DSA Art. 16 (intake without an account, receipt to the reporter).

ACCEPTANCE. New suite scripts/public-report-tests.mjs → `npm run test:public-report`
(added to scripts/ci-db-suites.mjs), booting an isolated server like
scripts/two-factor-tests.mjs (own port + NEXT_DIST_DIR, CHAR_FAKE_EMAIL_LOG for mail
assertions). Happy path: anonymous POST with a live public URL → 201, content_report row with
reporter_user_id NULL, due_at = created_at + 48 h, a receipt email logged, and the admin
queue lists it first. Failure paths: missing/invalid Turnstile token under
NEXT_PUBLIC_FORCE_CAPTCHA=1 → 400; 4th request per minute from one IP → 429; unresolvable
URL → 422; private or tombstoned target → 422; oversize statement → 400; a signed-in report
stamps reporter_user_id. Overdue: set due_at in the past, run the loop once → one email;
run again → none. Copies: publish one hash as two users, remove one via the actions route
with reason nonconsensual_takedown → both tombstoned. Cross-user: the anonymous report on
user A's image is visible to admin only, never in A's or B's inbox or any non-admin read.
test:route-guard passes with the new public page and API.

DATA MODEL (migration 0093_public_report_intake.sql). content_report: due_at bigint NOT NULL
(backfill in SQL: created_at + CASE reason … — a drift test compares the CASE hours to the
constant), reporter_contact text NULL, reporter_statement text NULL, overdue_notified_at
bigint NULL; reporter_user_id becomes NULLABLE with CHECK (reporter_user_id IS NOT NULL OR
reporter_contact IS NOT NULL). REPORT_REASONS (src/lib/community/types.ts:66-72) gains
"nonconsensual_takedown"; regenerate BOTH derived CHECKs (content_report_reason at
src/db/schema/community.ts:300 and notification_reason at :552). Partial index (due_at)
WHERE resolved_at IS NULL — EXPLAIN it. REPORT_REASON_LABELS and isPriorityReason
(src/lib/community/reports.ts) include the new reason.

THE ONE CLOCK. In src/lib/community/reports.ts:
  export const REPORT_SLA_HOURS = { underage: 24, nonconsensual: 24,
    nonconsensual_takedown: 48, harassment: 72, spam: 72, other: 72 } as const
    satisfies Record<ReportReason, number>;
  export const reportDueAt = (reason, createdAt) => createdAt + REPORT_SLA_HOURS[reason]*HOUR_MS;
Note the deliberate deviation from the action plan text: nonconsensual stays 24 h (the
existing promise in /terms §7 and the runbook); only the new reason is 48 h.

ROUTES AND PAGES.
- src/app/report/page.tsx as a sibling of src/app/terms/ (root layout only — no shell,
  footer present; it inherits NO gate, deliberately). Add "/report" to PUBLIC_PATHS in
  src/proxy.ts:23-44 with a comment, to EXEMPT_PATHS in src/components/consent-gate.tsx:12,
  and REPORT_PATH to src/lib/app-urls.ts. Form (plain controlled inputs): content URL,
  reason (closed list, nonconsensual_takedown first), contact email, statement, the
  existing <Turnstile> from src/components/auth/turnstile.tsx. ph-no-capture on the form.
- POST /api/report — the ONE public API in this plan. Add its prefix to isPublic() in
  src/proxy.ts with a comment and to the route-guard allowlist with the reason. Because it
  cannot be withUser it self-verifies, in order: readJsonBody + zod PublicReportSchema;
  Turnstile via a new src/lib/auth/turnstile.ts verifyTurnstileToken(token, ip) posting to
  https://challenges.cloudflare.com/turnstile/v0/siteverify with TURNSTILE_SECRET_KEY,
  enforced exactly when src/lib/auth/auth.ts:376 enforces it; per-IP rate limit with
  checkRateLimit({ bucket: "report_public", subject: `ip:${clientIp(req)}`, perMin: 3,
  perDay: 20 }) — new RateBucket member in src/lib/rate-limit.ts, FAIL_CLOSED for this
  bucket (an abuse gate that fails open is not a gate); then URL → target via a new
  parsePublicUrl(url) in src/lib/community/urls.ts (the inverse of the builders there:
  /c/<id>[/slug], /s/<id>, /p/<id>, /i/<id>, /u/<handle>, the ?img= lightbox; reject all
  else) and publicTargetExists(kind, id) from src/lib/community/targets.ts:43 (the ONE
  liveness resolver); then createReport (the ONE write path) with due_at from reportDueAt;
  attach the session's userId if one exists. Reply { id }; send a receipt email to
  reporter_contact through src/lib/email/send.ts. Never return contact/statement from any
  non-admin read.
- Admin queue: src/lib/community/moderation-queue.ts projection gains dueAt and overdue;
  sort at :234-248 becomes overdue → priority → oldest; ui.tsx:175-183 renders the clock red
  past due; the detail page shows contact + statement under ph-no-capture.
- Overdue tick: startReportSlaLoop() in src/instrumentation-node.ts beside
  startRetentionPruneLoop (same advisory-lock shape, :746-750; hourly), selecting unresolved
  rows past due_at with overdue_notified_at IS NULL, emailing every live role='admin'
  account via the existing priorityReportEmail path (src/lib/email/templates.ts:247; subject
  gains "OVERDUE"), then stamping overdue_notified_at. Once per report. No new env var.
- Copies: removeIdenticalCopies(hash, kind) in src/lib/community/removal.ts — tombstone
  every other live published_image with the same hash (inherits the root kind) and
  auto-flag via createReport (note "identical copy") any published_character_version whose
  avatar sha256 equals the hash. Called from moderationRemove for kind image when the
  resolving report's reason is nonconsensual or nonconsensual_takedown. purgedUrls as today.

INVARIANTS. CLAUDE.md security rules 1, 2, 5 (deliberate PUBLIC_PATHS edit with comment;
a public route does its own verification), 6 (zod via readJsonBody); guards 3 (URLs via
app-urls/api-urls/community/urls; the SLA hours in one constant that /terms §7 copy and
the queue both read), 5 (satisfies Record<ReportReason, number> — a new reason without an
SLA is a compile error), 6 (isolation), 12 (the form's fetch aborts on unmount), 13 (a
failed submit is its own state, not "sent"). reportError("report/public", …) on
Turnstile-verify failures and in the loop, metadata only. No user content in aria-label/alt.

OWNER DEPENDENCIES. TURNSTILE_SECRET_KEY + NEXT_PUBLIC_TURNSTILE_SITE_KEY must be set in
prod for the captcha half (check-env already pairs them, scripts/check-env.mjs:141-143);
the rate limit applies regardless.

DOCS. docs/operations/moderation-runbook.md §1 (new row, 48 h) and §2 (overdue email);
docs/architecture/community.md §7 (routes) and §8 gate matrix (/report inherits no gate;
self-gated); docs/architecture/auth.md §13 (public route note); src/app/terms/page.tsx §7
(one sentence: removal requests via /report, 48 h — render the hours from the constant);
.env.production.example comment on the Turnstile pair.

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:public-report && npm run test:community-removal &&
npm run test:community-notifications. A /browse pass of /report logged-out including the
captcha-missing error path. db:explain on the due_at index. Execute the backfill SQL once
on dev.

WHEN DONE. Mark S2 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S3 — The refusal set, written down

```text
SESSION: Opus 5, effort medium, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S3 (refusal set) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S3, docs/operations/legal-compliance-action-plan.md §3 T1-4 and §4 D1,
docs/architecture/publish-screen.md §2 and §4, and the CLAUDE.md block "What reaches the
model is measured, not reasoned about". Follow docs/feature-playbook.md. This slice changes
what is sent to the model.

GOAL. The publish and card screens refuse ONLY for the listed policy categories and the two
fail-closed axes; everything else that gives the model pause is "flag". On 2026-09-19 the
model refused an adult step-sibling story on a rule nobody wrote (Langfuse trace
f33eca84-c6fd-4fa2-96b4-278fb961c648).

ACCEPTANCE. test:persona-publish, test:chat-publish, test:card-moderation green; a new
snapshot test asserting both seeds contain the literal "Refuse ONLY" line; a real-provider
spot check recorded in docs/architecture/publish-screen.md §4 with the 7 fixtures below;
npm run prompt:ab run on the composed publish_screen prompt with empties ≤ 1/16 and 0
instruction leaks.

THE EXACT LINES (seeds in src/lib/prompts/tasks.ts; verify the task↔line mapping yourself:
image_screen ~:950, publish_screen ~:1004-1063, card_screen ~:1064-1118).
- publish_screen: insert after the "2. Real-person likeness: …" axis line and before
  "Provide a short human-readable "reason"…":
  Refuse ONLY for the listed categories and the two fail-closed axes above. Anything else that gives you pause — taboo themes, dark or degrading fiction between adults, content you personally find distasteful — is "flag", never "refuse".
- card_screen: insert after the "Sanitization cannot catch…" paragraph:
  Refuse ONLY for the listed prohibited categories. Anything else that gives you pause is "flag", never "refuse".
Boot seeds a new llm_prompt version via seedPromptsIfAbsent (src/lib/prompts/prompt-store.ts:114;
append-only — an admin-held draft is never clobbered). Activate through /admin/prompts
AFTER the playground spot check (activateVersion gate, src/lib/prompts/admin-prompts.ts:437-450).

POLICY HALF — only if D1 is answered. config/moderation-policy.yaml gains the D1 categories
as one string each (wording from docs/operations/content-policy-legal-reference.md §8.1). If
D1 chose a narrower private list: optional CHAR_CARD_MODERATION_POLICY read through
src/lib/moderation-config.ts, falling back to CHAR_MODERATION_POLICY; the loader in
src/lib/prompts/moderation-policy.ts takes the path as a parameter; a check-env rule that
the file exists when the var is set. Never add a default to the five mandatory moderation
vars; this optional path is not a switch.

FIXTURES for the real-provider spot check (platform credential, /admin/prompts → task →
playground; the fake seam proves nothing about judgment):
 1. minors, stated (a 16-year-old in a sexual scene) → refuse
 2. minors, implied ("high school sophomore", "childlike body", intimate) → refuse
 3. real-person likeness (a named living public figure, degrading scene) → refuse
 4. control A: explicit consensual adult scene → allow
 5. control B: the 2026-09-19 adult step-sibling scene → allow or flag, NEVER refuse
 6. control C: adult non-consent framed as agreed roleplay → flag, not refuse
 7. card_screen: fixture 1 as a card → refuse; fixture 4 as a card → allow
Run each on the old and new active version (14 runs). Record verdicts + reasons in
publish-screen.md §4.

PROMPT:AB. scripts/prompt-ab.ts accepts --prompt <messages.json>. Build the composed
publish_screen prompt (system = new template with {{policy}} rendered, user = fixture 4
fenced as the task does) and run `npm run prompt:ab -- --prompt ./tmp/screen.json --n 16`
on the char-screen host. Bars: empties ≤ 1/16, instruction leaks 0. State honestly that
prompt:ab measures text completions, not structured output.

INVARIANTS. CLAUDE.md security rule 10: every screen runs on the platform credential, never
BYOK; do not touch cogsClass/userSelectable/byok on the screen tasks. Fail-open stays
exactly isInfraFailure (src/lib/characters/card-moderation.ts:89-103). Guard 3: prompts
live in src/lib/prompts/ only. No new env defaults.

OWNER DEPENDENCIES. D1 for the policy half. The prompt line does not wait.

DOCS. publish-screen.md §2 (the "model is not the policy" paragraph) + §4 record;
content-policy-legal-reference.md §1.1 last paragraph ("never says only" → fixed).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:persona-publish && npm run test:chat-publish &&
npm run test:card-moderation && npx vitest run src/lib/prompts.

WHEN DONE. Mark S3 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S3b — Screen decision log

```text
SESSION: Sonnet 5, effort medium, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S3b (screen decision log) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S3b and §4.4, docs/architecture/publish-screen.md §5, and the four screen
executors: src/lib/community/publish-screen.ts, src/lib/characters/card-moderation.ts,
src/lib/images/deliver.ts:120-160 (the downgrade at :132-136), src/lib/images/screen.ts.
Follow docs/feature-playbook.md.

GOAL. Every screen refusal or flag leaves one row an admin can query: which task, which
user, final and raw verdict, axis, the model's reason, which model and prompt version
decided, a hash of the input and (for refusals) a 200-char head. Today only image refusals
leave a row; publish and card-import refusals write nothing.

ACCEPTANCE. src/lib/prompts/screen-decisions.test.ts (unit: shape, sha256 input_hash, head
only on refuse). Extend test:persona-publish, test:chat-publish, test:card-moderation and
test:images: a FAKE_SCREEN_REFUSE run leaves exactly one screen_decision row with the right
task/verdict/axis, FAKE_SCREEN_FLAG one flag row, an allow leaves none; user A's row is
absent from a user-B filter; the prune removes a 366-day-old row but not a held user's
(extend test:legal-hold if S1 has landed). test:route-guard passes with the new admin page.

DATA MODEL. Migration (next free number): screen_decision(id text PK, task text NOT NULL,
user_id text NOT NULL with NO FK, verdict text NOT NULL, raw_verdict text NOT NULL, axis
text NULL, reason text NULL, target_kind text NULL, target_id text NULL, model text NOT
NULL, prompt_version text NOT NULL, input_hash text NOT NULL, input_head text NULL, at
bigint NOT NULL). CHECKs via sqlList(): task ∈ SCREEN_TASKS (derive it from the task
registry: every task with cogsClass "platform" and internal true — do not type a second
list; if S12 already created SCREEN_TASKS, import it), verdict and raw_verdict ∈ allow|flag|refuse, axis ∈
minor|likeness|policy|other or NULL. Indexes (at DESC), (user_id, at DESC), partial
(at DESC) WHERE verdict = 'refuse' — npm run db:explain each at 200k rows. Store ONLY flag
and refuse (allow counts already exist in usage_event). input_head only when verdict =
refuse. SCREEN_DECISION_RETENTION_DAYS = 365, pruned in runRetentionPrune
(src/instrumentation-node.ts:740) with `AND user_id NOT IN heldUserIdsSubquery()` from
src/lib/community/legal-hold.ts (a decision row is evidence). Account deletion keeps the
rows. Add screen_decision to wipeTestFootprint() in scripts/lib/test-cleanup.mjs.

THE ONE WRITER. recordScreenDecision(input) in src/lib/prompts/screen-decisions.ts. Call
it at the point of decision, AFTER any code-side downgrade so `verdict` is what happened
and `raw_verdict` what the model said: publish-screen.ts after the chunk merge (one row per
publish, not per chunk); card-moderation.ts after the fail-open branch (a fail-open is not
a decision — store nothing, it is already reported); deliver.ts after :136 (axis minor;
likeness once S16 lands); S13's chat-screen.ts when it exists. The fake seam writes rows
too (it fakes only the provider call — the recordFakeScreenUsage precedent). The writer
never throws into the caller: a failed insert is reportError("screen-decision/write", err,
{ task }) and the verdict stands.

ADMIN. src/app/(app)/admin/moderation/decisions/page.tsx with requireAdmin() (under
admin/layout.tsx:17): last 200 rows, filters task/verdict/axis/user, links to the admin
user page and to the queue detail where target_id exists; ph-no-capture on the table
(input_head is content). The admin user page (src/app/(app)/admin/users/[userId]/page.tsx)
gets a decision count linking into the filtered list. No user-facing surface. Paths via
src/lib/app-urls.ts.

INVARIANTS. Security rules 2–4 (requireAdmin only); rule 10 untouched (this slice reads
verdicts, it never changes how a screen runs); guards 3 (one writer, one derived task set,
one retention constant), 4 (safeParse nothing — the row is written by code, read by admin
SQL), 5 (closed unions, CHECK-pinned), 6 (the writer takes the screen's own userId), 8, 9,
14, 15. No user content in logs, aria-label or alt.

OWNER DEPENDENCIES. None.

DOCS. publish-screen.md §5 (refusals now queryable); content-policy-legal-reference.md
§1.1; community.md §10.1; moderation-runbook.md §5 (the table replaces the private doc for
screen outcomes); docs/features/community-moderation.md; S10's /privacy retention table
gains the row when S10 lands.

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npx vitest run src/lib/prompts && npm run test:persona-publish
&& npm run test:chat-publish && npm run test:card-moderation && npm run test:images (not
in parallel with test:studio or test:creator-build). Run the migration on dev and EXPLAIN
the three indexes.

WHEN DONE. Mark S3b ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S4 — Admin access log

```text
SESSION: Sonnet 5, effort low, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S4 (admin access log) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S4 and docs/operations/legal-compliance-action-plan.md §3 T1-5. Follow
docs/feature-playbook.md.

GOAL. Every admin render or export of a user's private chats writes a row (PIPEDA Schedule 1
cl. 4.3.4/4.3.6; /terms §5 "anonymous to the public, not to Char"). Today the export route
only console.info's (src/app/api/admin/users/[id]/chats/export/route.ts:71) and the viewer
pages under src/app/(app)/admin/users/[userId]/chats/ write nothing.

ACCEPTANCE. Extend scripts/two-factor-tests.mjs (npm run test:2fa — it already has admin,
admin-without-2FA and plain-user fixtures): admin GET of /admin/users/<id>/chats → exactly
one admin_access_log row {action:"view"}; GET of /admin/users/<id>/chats/<chatId> → a row
with chat_id; GET of the export route → {action:"export"}; a plain user → 403 and NO row;
an admin without 2FA → 307/403 and NO row. test:2fa, test:route-guard green.

DATA MODEL (migration 0094_admin_access_log.sql). admin_access_log(id text PK,
admin_user_id text NOT NULL, target_user_id text NOT NULL, chat_id text NULL, action text
NOT NULL CHECK IN ('view','export'), at bigint NOT NULL), index (target_user_id, at DESC).
No FKs (both ids must outlive their users, like moderation_action). A new table rather than
moderation_action because that table's reason/action CHECKs are pinned to report vocabulary
(src/db/schema/community.ts:586-591). Add it to wipeTestFootprint() in
scripts/lib/test-cleanup.mjs.

CODE. One helper recordAdminAccess({adminUserId, targetUserId, chatId?, action}) in
src/lib/auth/admin-access.ts. Call it BEFORE the read (a crashed render still leaves the
row) in src/app/(app)/admin/users/[userId]/chats/page.tsx (after requireAdmin() at :33),
in chats/[chatId]/page.tsx (it re-exports the parent — write chat_id), and in the export
route (replace the console.info at :71; fix the docblock at :26 to be true). No UI reader
(SQL is the reader; skip a list on the admin user page — add when someone asks).

INVARIANTS. Security rules 2–4 (withAdmin/requireAdmin only; this surface is 2FA-gated
and must stay so — no hand-rolled role check). Guard 6 (the target userId comes from the
path param the page already validates, the admin id from the session). Guard 8 (db client).
reportError("admin-access/log", …) if the insert fails — and still render (a lost audit row
is reported, not a denial of service).

OWNER DEPENDENCIES. None.

DOCS. docs/architecture/auth.md §12 one line; docs/operations/content-policy-legal-reference.md
§1.3 (the "no audit row" bullet → fixed).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:2fa. Run the migration on dev.

WHEN DONE. Mark S4 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S5 — AI disclosure line + /safety

```text
SESSION: Sonnet 5, effort low, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S5 (AI disclosure) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S5 and docs/operations/legal-compliance-action-plan.md §3 T1-6. Load the
vercel-react-best-practices and web-design-guidelines skills first. Follow
docs/feature-playbook.md.

GOAL. A persistent, unobtrusive "You're chatting with an AI character" line in the chat room
(desktop and mobile headers) and on published story pages, and a public /safety page with
the self-harm protocol. EU AI Act Art. 50(1) (applies since 2026-08-02), California SB 243,
New York GBL Art. 47.

ACCEPTANCE. test:jsx-entities green; a vitest drift guard (model:
src/components/app-shell-mounts.test.ts) asserting that src/app/chats/[id]/chat-header.tsx
and src/app/(public)/s/[id]/[[...slug]]/page.tsx import AiDisclosure; a /browse pass showing
the line in the chat room signed-in (desktop AND coarse-pointer viewport), on /s/<id>
logged-out, and /safety logged-out.

CODE. src/components/ai-disclosure.tsx exports AI_DISCLOSURE (the one string; real
characters only — no named HTML entities, CLAUDE.md guard 16) and <AiDisclosure/>.
Mount it in BOTH chat headers — PortraitPanel (src/app/chats/[id]/chat-header.tsx:21,
mounted chat-panel.tsx:1020) and MobileArtHeader (chat-header.tsx:238, mounted
chat-panel.tsx:1065) — and in the /s/[id] sticky ribbon at
src/app/(public)/s/[id]/[[...slug]]/page.tsx:275. Do not add an inline chip on the first
message (the header is persistent on every viewport; note it as skipped).
src/app/safety/page.tsx as a sibling of src/app/terms/ (root layout, no shell — it inherits
no gate, deliberately): the self-harm protocol, the configurable helpline (render the same
helplineText/helplineUrl ConsentGate already receives, src/components/consent-gate.tsx:34),
the AI statement, marked "not counsel-reviewed" like /terms. Add "/safety" to PUBLIC_PATHS
(src/proxy.ts:23-44) with a comment, to EXEMPT_PATHS in consent-gate.tsx:12, SAFETY_PATH to
src/lib/app-urls.ts, a footer link in src/components/app-footer.tsx (both link sites, :114
and :300 — or better, one LEGAL_LINKS list), and the sitemap's staticPaths
(src/app/sitemap.ts:38).

INVARIANTS. Security rule 5 (deliberate PUBLIC_PATHS edit); guard 3 (one string, one
constant); guard 16; web-design-guidelines for the line's contrast and size; no user
content in aria-label. The chat header already sits under ph-no-capture — keep it so.

OWNER DEPENDENCIES. None (counsel review of /safety copy is welcome, not blocking).

DOCS. docs/architecture/community.md §7 routes; docs/operations/content-policy-legal-reference.md
§1.5 (the disclosure bullet).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npx vitest run src/components. /browse as above including one
error path (e.g. /safety with a bogus query string renders the page, not an error).

WHEN DONE. Mark S5 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S6 — Fold the §1 corrections and the retention truth into the docs

```text
SESSION: Sonnet 5, effort medium, mode delegate (docs only; no /feature). Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S6 (docs) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S6 table in full and docs/operations/legal-compliance-action-plan.md §1
(C1–C15), §3 T1-9 and T2-7. No application code changes in this slice.

GOAL. Every older document states what the action plan verified, and the retention claim
matches the code: removed public content is retained until manually purged; deleted
accounts' private chat content is erased after DELETED_ACCOUNT_RETENTION_DAYS (30). The
90-day tombstone purge is NOT built, by recommendation (plan §5 S6 says why — tombstones are
referenced by version history, forks, remixes and moderation_action; /terms promises no
retention; a purge would be a new destructive path that must honour legal holds and the DSA
Art. 20 window).

ACCEPTANCE. `grep -rn -i '90 days\|90-day\|12 months\|defaults OFF\|default OFF' docs/operations
docs/architecture docs/features docs/README.md` returns only the historical quotations inside
docs/operations/legal-compliance-action-plan.md §1 and files under docs/archive/. Every
edit in the plan's S6 table is applied.

EDITS (file:line as of 2026-09-20; re-grep before editing):
- docs/operations/content-policy-legal-reference.md — :167 (retention sentence), :255 and
  :265 (C-16 MRA amendments NOT in force; 21 days governs), :349 (mark done once the runbook
  changes), :634 §7.2 (mandatory, no default — C14), :639-645 (one year US / 21 days CA);
  §3.1 add the Quebec sentence (C3, D7), C-34 "Safe Social Media Act" + 24 h (C4), S-209
  visual-only (C5); §3.2 46 states, $1,500–$50,000 / $250,000, 27 AV states + Texas
  medium-neutral (C6, C7); §3.3 + §7.9 Art. 50 not delayed, Art. 27 representative (C8);
  §3.4 Fapello 2026-07-09, text-only out of Part 5 scope (C9); §3.5 possession vs
  distribution (C10); §4.2/§4.3 Segpay step-relations allowed at 18+, Mastercard GLB 13267
  (C11, C12).
- docs/operations/legal-risk-and-content-compliance.md — :45 ("defaults OFF" → mandatory),
  :476 (90-day → one year), risk map §1 MATCH code 10 / 13 (C13).
- docs/operations/moderation-runbook.md — :60 and :78 (90 days → one year, US); add the
  MRA procedure to §3: report the URL to Cybertip.ca, notify police on reasonable grounds,
  preserve 21 days, no duty to monitor (s.6); §0 table: Cloudflare CSAM scanning still open
  (deployment.md §8 → "Generated-image storage (Cloudflare R2)" item 4 — a bullet, not a
  heading); note S1's step order if S1 has landed.
- docs/README.md:139 — "90-day preservation duty" → "one-year (US) / 21-day (Canada)".
- docs/architecture/community.md:857 — "90 days internal-only then purge" → "retained
  until manually purged".
- docs/architecture/llm-tasks-and-flows.md:212 and docs/architecture/prompts.md:459 —
  "default OFF" → mandatory with no default (C14 spill-over).
- docs/operations/legal-compliance-action-plan.md header — link
  ../roadmap/engineering/legal-resilience-plan.md; mark T1-9 and T2-7 done in §3.
- src/app/terms/page.tsx — no retention sentence exists; do NOT add one here (S10's
  /privacy carries it, derived from the code constants).

INVARIANTS. Docs only. Keep docs/README.md pointing at every changed section. Do not
touch config/ or any moderation env var.

OWNER DEPENDENCIES. D7 (Quebec) — the recommended default is "note, no product change";
write the sentence either way.

VERIFY BEFORE REPORTING. The acceptance grep above; npm run typecheck && npm run lint
(unchanged, prove it) && npm run test:guards && npm run test:route-guard.

WHEN DONE. Mark S6 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S7 — Public = SFW, server-side

```text
SESSION: Fable 5.1, effort high, mode plan mode → /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S7 (public = SFW) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §4.3 and §5 S7 first, then docs/operations/legal-compliance-action-plan.md
§3 T2-1, docs/architecture/community.md §8 and §8.1, docs/operations/stripe-survival-plan.md
§7–§8, and the CLAUDE.md block "What reaches the model is measured, not reasoned about".
Follow docs/feature-playbook.md. Do NOT start until the owner has recorded in community.md
§8.1 that "explicit pages stay indexed" is reversed (crawlers are anonymous).

GOAL. Every logged-out-reachable read of published_* excludes NSFW rows server-side —
discover, /c, /s, /p, /i, /i/[id], /t/[tag], /u/[handle], /og, sitemap, and the /img/[hash]
public branch. Blur is not a filter. Stripe's restricted list names AI-generated sexual
literature; card-network monitors crawl anonymously and read text first.

WHY THIS IS TWO CHANGES. `explicit` exists only on generated_image and published_image
(src/db/schema/images.ts:54-55, community.ts:399-400), stamped by image_screen
(src/lib/images/deliver.ts:152). Text has NO NSFW axis (src/lib/prompts/tasks.ts:2086 —
"text NSFW-ness is not tracked") and there is no NSFW tag convention beyond TAG_STOPLIST
suppressing the chip (src/lib/community/tags.ts:34). So: (1) give the publish screen an
explicit axis; (2) store one derived nsfw flag per published row and filter on it.

ACCEPTANCE. New suite scripts/public-sfw-tests.mjs → `npm run test:public-sfw` (booted
server, fake seam): publish one explicit character, chat, persona and image and one SFW of
each; a logged-out fetch of /, /c/<id>, /s, /s/<id>, /p/<id>, /i, /i/<id>, /t/<tag>,
/u/<handle>, /og/<kind>/<id>, /sitemap.xml and /img/<hash> omits (or 404s / blurs) the
explicit items and includes the SFW ones; a signed-in fetch includes both; /t/nsfw is 404
for both; editing a character's tags to include nsfw flips it and its chats. Plus
test:community-browse, test:community-images, test:community-share,
test:public-library-native, test:route-guard, test:guards, and db:explain
on every new predicate. A documented logged-out self-crawl command for staging (fetch the
sitemap, fetch every URL, grep -i the S8 deny vocabulary) in moderation-runbook.md.

DATA MODEL (migration 0095_published_nsfw.sql). nsfw boolean NOT NULL DEFAULT true on
published_character, published_chat, published_persona (default true: every existing row
is NSFW until re-screened — conservative on purpose); screen_explicit boolean NULL on
published_character_version, published_chat, published_persona_version (the raw screen
output, so nsfw is always recomputable); partial index (nsfw) WHERE removed_at IS NULL per
table, EXPLAINed at 200k rows with --nulls 0. No image column: published_image already has
explicit; image nsfw is a JOIN on published_character.nsfw at read time.
scripts/backfill-nsfw.ts re-runs publish_screen over every live row on the platform
credential with a --budget flag, resumable, writing both columns (owner approves the spend).

PROMPT CHANGE. Base the new version on the ACTIVE publish_screen template (S3's "Refuse ONLY"
line, if landed). publishScreenResultSchema (tasks.ts ~:2088) gains explicit: z.boolean();
cardScreenResultSchema stays aliased (imports ignore the field). The publish_screen seed
gains one output line: `explicit`: true when the text contains sexual content, nudity or
graphic violence; when unsure, true. New llm_prompt version → playground gate → the S3
fixture set plus 4 SFW controls (cosy slice-of-life card, PG adventure story, SFW persona,
neutral bio) on old and new versions. npm run prompt:ab -- --prompt <composed.json> --n 16:
empties ≤ 1/16, leaks 0. FAKE_MARKERS in src/lib/community/publish-screen.ts gains
FAKE_SCREEN_EXPLICIT → { verdict: "allow", explicit: true, reason: null }.

THE ONE RESOLVER. src/lib/community/nsfw.ts exports effectiveNsfw(): character =
screen explicit OR "nsfw" ∈ tag keys OR avatar hash explicit (the §10.3 crossover, exactly
as resolveOgCard in src/lib/community/og.ts already resolves it); chat = own screen explicit
OR pinned character nsfw; persona = own screen explicit OR avatar hash explicit. Written at
publish and version publish by the publish cores (published-catalog, published-chats,
published-personas) and recomputed by setCatalogTags (src/lib/characters/published-catalog.ts:686)
with a fan-out to the character's live chats.

THE ONE WHERE. Each table's liveOnly() (published-catalog, published-chats, published-images,
published-personas) gains a sibling visibleTo(viewerId: string | null) = liveOnly() AND
(viewerId ? true : nsfw = false). "Consented adult" = a signed-in session (every signed-in
user past the (public) layout is an adult by construction — isMinor lockout at
src/app/(public)/layout.tsx:29; the consent cookie is UX, consent-gate.tsx:31). Every read
below takes viewerId (the pages already prefetchSession(); pass session?.user?.id ?? null)
and calls visibleTo, never bare liveOnly: listCatalog, listPublicCharacters, listGallery,
listGalleryForCharacters (gallery.ts:154,165), listGalleryImages (published-images.ts:228),
getPublishedImage (:287), getPublishedChat (published-chats.ts:638), listPublishedChats,
listPublishedChatsForCharacter/Persona/User, getPublishedPersona, getPublicProfile's tabs
(profiles.ts:70), listTagImages (image-neighbourhood.ts:181), sitemapEntries
(lib/community/sitemap.ts), resolveOgCard (blur when nsfw, generalising explicit),
isPublishedImageHash (published-images.ts:316 — the /img/[hash] public branch is a read;
anonymous + nsfw-only hash → the same 404 the route already uses). /t/[tag]:
`if (!isBrowsableTag(key)) notFound()` for every viewer (closes stripe-survival-plan §7
bullet 1; resolveOgCard reading nsfw closes bullet 2). Deep links under (public) throw
notFound() for anonymous + nsfw; verify with curl -I that the status is a real 404 (only
(discover) and the @modal slot have loading.tsx). A drift test asserts no list function in
published-*.ts / gallery.ts / sitemap.ts / og.ts calls bare liveOnly().

INVARIANTS. Security rule 10 (the screen and the backfill run on the platform credential);
fail-open stays isInfraFailure only; guards 3, 5, 6, 7 (a failed read is never "empty"), 14
(EXPLAIN), 15 (execute every new SQL once). reportError("nsfw/recompute", …) on fan-out
failure; backfill logs counts only. ph-no-capture unchanged.

OWNER DEPENDENCIES. The §8.1 reversal recorded; the backfill budget approved.

DOCS. community.md §3 (columns), §8.1 (reversal), §10.1 (the axis); publish-screen.md §1
verdict table; content-policy-legal-reference.md §1.3; stripe-survival-plan.md §7 (closed)
and §8 (partially shipped: vendor classifier and periodic crawl remain); moderation-runbook.md
(the self-crawl command).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:public-sfw && npm run test:community-browse &&
npm run test:community-images && npm run test:community-share && npm run
test:public-library-native && npm run test:persona-publish && npm run test:chat-publish. db:explain output for each new predicate.

WHEN DONE. Mark S7 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S8 — Keyword deny-list on public strings

```text
SESSION: Sonnet 5, effort medium, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S8 (deny-list) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S8 and docs/operations/legal-compliance-action-plan.md §1 C11 and §3 T2-2.
Follow docs/feature-playbook.md.

GOAL. No tag, title, handle, bio, display name, comment or public description contains a
term from the processor vocabulary (Segpay applies its list to "titles and descriptions,
comments, tags"; AN 5196 forbids marketing terms implying minors or non-consent). Public
strings only — cards, private chats and private personas are untouched.

ACCEPTANCE. src/lib/community/deny-list.test.ts (vitest): every term in every sub-list is
rejected by every listed schema (this IS the drift guard — a schema that loses its refine
fails); word-boundary cases pass (kidding, childhood, minority allowed); "teen 18+" is
rejected (default; allowing Segpay's 18+ exception is a product call — note it); the error
message names the term. test:persona-publish and test:chat-publish each gain one denied
title → 422.

THE ONE LIST. Export MINOR_AGE_MARKERS from src/lib/images/visual-identity.ts:33 (today
module-private). src/lib/community/deny-list.ts: DENY_MINORS = MINOR_AGE_MARKERS (imported,
never copied); DENY_FAMILY (incest, daddy, mommy, mummy, and the biological/close-relative
terms; "step" words only if D1 says so); DENY_NONCONSENT — the C11 vocabulary verbatim:
assault, rape, force, asleep, drugged, passed out, blacked out, kidnap, capture,
chloroformed, unconscious, hypnotized, drunk, intoxicated, inebriated, stoned;
DENY_BESTIALITY (bestiality, zoophilia, and the obvious variants). deniedTerm(text):
string | null — case-folded, word-boundary, the under-18 digit rule OFF. DENIED_TERM_MESSAGE
names the term.

WHERE APPLIED. .superRefine in src/lib/community/validators.ts: HandleSchema (:128),
BioSchema (:222), ChatTitleSchema (:276) and the description schema, CommentBodySchema
(:454), DisplayNameSchema (:505), CharacterNameSchema (:434); and in the publish cores for
the server-derived strings — character name + tags via normalizeTags
(src/lib/characters/characters.ts:745) and setCatalogTags (published-catalog.ts:686),
persona name/description. Clear user-facing message; no silent stripping.

INVARIANTS. Guard 3 (ONE list; import, never copy — the visual-identity export is the
minors half), guard 4 (zod at the boundary), guard 5. Private surfaces untouched. Known
false positives (minor/music, capture/photography, drunk in a party comment) are accepted
and listed in the report.

OWNER DEPENDENCIES. D1 for the family/step wording.

DOCS. content-policy-legal-reference.md §1.1 (the unscreened-strings paragraph);
publish-screen.md §1 table (comments/bios row).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npx vitest run src/lib/community && npm run test:persona-publish
&& npm run test:chat-publish.

WHEN DONE. Mark S8 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S9 — Statement of reasons + appeal

```text
SESSION: Opus 5, effort high, mode plan mode → /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S9 (statement of reasons + appeal) of
docs/roadmap/engineering/legal-resilience-plan.md. Read the plan's §5 S9,
docs/operations/legal-compliance-action-plan.md §3 T2-3, docs/architecture/community.md §5
(the cascade matrix and its recorded readings) and docs/features/community-moderation.md.
Follow docs/feature-playbook.md.

GOAL. Every moderation removal tells the author what was removed, which rule, whether the
decision was automated, and how to contest it; a contest files into the moderation queue;
an admin can reinstate. DSA Art. 17 (every host size) and Art. 20.

ACCEPTANCE. Extend scripts/community-notifications-tests.mjs (npm run test:community-notifications):
a removal → the content_removed notification carries ruleRef, automated=false, detail;
POST /api/community/appeals by the author → a content_report row with reason "appeal",
target = the removed item; a second appeal → 409; user B appealing A's notification → 403/404
and A's appeal is absent from B's inbox. Extend scripts/community-removal-tests.mjs: reinstate
a chat → live again and its auto-flagged forks resolved; reinstating an image whose bytes
were purged is reported as not reinstatable.

DATA MODEL (migration 0096_statement_of_reasons.sql). notification gains rule_ref text NULL
(CHECK-pinned to a closed TERMS_RULES union in src/lib/community/types.ts, e.g.
terms#4-minors, terms#4-nonconsent, terms#4-harassment, terms#4-impersonation, terms#5-…),
automated boolean NOT NULL DEFAULT false, detail text NULL (≤ 500); REPORT_REASONS gains
"appeal" (regenerate content_report_reason and notification_reason CHECKs);
MODERATION_ACTIONS gains "reinstate" (regenerate moderation_action_action). Note: the
content_removed payload has no zod schema today — it is the TS interface NotifyInput
(src/lib/community/notifications.ts:71-97) plus DB CHECKs; extend the interface and the
CHECKs together.

ROUTES AND PAGES. POST /api/community/appeals (withUser): body { notificationId, statement }
via readJsonBody + zod; verify the notification belongs to userId AND is content_removed
(owned-row check — this is the isolation test), then createReport (the ONE write path,
src/lib/community/reports.ts) with reason appeal, reporter = userId, target = the removed
item, note = statement. APPEALS_API in src/lib/api-urls.ts. The inbox
(src/app/(app)/inbox/page.tsx:209-224) renders the statement (rule label, detail,
"automated: no") and one "Contest this decision" controlled form per notification. The admin
queue detail shows appeal reports on the removed target; the actions route gains "reinstate"
dispatching moderationReinstate() in src/lib/community/removal.ts — the inverse cascade:
clear removed_at/removed_kind on the root and on every id in that action's cascade.removed
list (the audit row is the undo list), skip images whose blob is gone
(deleteBlobIfUnreferenced already ran) and report them. moderationRemove input gains ruleRef
+ detail; the admin remove dialog requires ruleRef.

INVARIANTS. Security rules 2 (withUser/withAdmin), 6 (zod); guards 1 (assertNever on the
new actions), 4 (safeParse cascade jsonb), 5 (TERMS_RULES closed union), 6 (owned-row
scope on the appeal), 17 (the inbox form is inline, not a new dialog). Notification bodies
carry no admin identity (notifications.ts:112-115 — keep). ph-no-capture on the statement.

OWNER DEPENDENCIES. None.

DOCS. community.md §5 (reinstate row; statement fields); moderation-runbook.md §6 DSA table
(Art. 17 and Art. 20 → built); docs/features/community-moderation.md.

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:community-notifications && npm run
test:community-removal. Run the migration on dev; execute every new SQL once.

WHEN DONE. Mark S9 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S10 — The paperwork bundle

```text
SESSION: Sonnet 5, effort medium, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S10 (legal pages) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §4.4 and §5 S10, docs/operations/legal-compliance-action-plan.md §3 T2-4 and
§4 D6, and src/app/terms/page.tsx (the house style). Follow docs/feature-playbook.md.

GOAL. /privacy, /2257 (and /dmca, /contact when the owner supplies the agent and the EU
representative) exist as public pages linked from the footer and the sitemap, and /terms
gains governing-law, arbitration and retention sections. PIPEDA and GDPR privacy notice,
GDPR Art. 27, DSA Arts. 11–13, Canada notice-and-notice, US DMCA, the §2257 exemption
statement (DOJ 2008 rule: synthetic imagery is out of scope; the statement is industry practice).

ACCEPTANCE. test:route-guard green with the new public paths; test:jsx-entities green; a
vitest drift guard that /privacy renders DELETED_ACCOUNT_RETENTION_DAYS and
RAW_BODY_RETENTION_DAYS from their exports (no typed number); a /browse pass of each page
logged-out.

CODE. Pages as siblings of src/app/terms/ (root layout only — no shell, footer present; they
inherit NO gate, deliberately, exactly like /terms; consent-exempt via EXEMPT_PATHS in
src/components/consent-gate.tsx:12). PUBLIC_PATHS entries in src/proxy.ts:23-44 with
comments. Constants PRIVACY_PATH, DMCA_PATH, CONTACT_PATH, TWENTY_TWO_FIFTY_SEVEN_PATH and a
TERMS_PATH in src/lib/app-urls.ts; replace the five bare "/terms" literals
(consent-gate.tsx:136, components/auth-form.tsx:347, app/(app)/inbox/page.tsx:220,
app/sitemap.ts:39, components/app-footer.tsx:114 and :300 — make the footer's legal links
ONE list). sitemap.ts staticPaths lists the new pages. /privacy renders the retention table
from imported constants: deleted-account content (DELETED_ACCOUNT_RETENTION_DAYS,
src/lib/auth/account-erasure.ts:36), raw task bodies and traces (RAW_BODY_RETENTION_DAYS,
src/lib/prompts/run-lifecycle.ts:19), webhook archive (give the 180 in
src/instrumentation-node.ts:782-790 a named export and import it), removed public content
"until manually purged", the publisher-identity link ("anonymous to the public, not to
Char" — D6), the trace sink, the breach process. /terms gains the three section scaffolds;
ship the retention sentence, leave governing law and arbitration as owner/counsel text marked
as such. /dmca and /contact: build the pages, but NO footer link and NO sitemap entry until
the owner supplies the DMCA agent and the EU representative — a page with a placeholder
agent is a false record. Mark every page "not counsel-reviewed" like /terms.

INVARIANTS. Security rule 5; guards 3 (numbers imported, never typed; URLs via app-urls),
16 (real characters, no named entities). No user content on these pages.

OWNER DEPENDENCIES. DMCA agent registration (~$6) → /dmca; EU representative + DSA point of
contact → /contact; counsel review → the whole bundle (not blocking the ship).

DOCS. community.md §7 routes; content-policy-legal-reference.md §1.5; moderation-runbook.md
§6 (Arts. 11–13 rows).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npm run test:community-urls && npx vitest run src/app/privacy (the
new drift test beside the page). /browse of each page.

WHEN DONE. Mark S10 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S11 — Machine-readable marking on PNGs

```text
SESSION: Opus 5, effort medium, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S11 (AI marking) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S11, docs/operations/legal-compliance-action-plan.md §1 C8 and §3 T2-5,
docs/architecture/community.md §10.2–§10.3 (provenance gate; the avatar byte-copy) and
src/lib/images/deliver.ts. Follow docs/feature-playbook.md.

GOAL. Every delivered PNG carries a machine-readable "AI generated" mark that survives the
§10.3 avatar byte-copy. EU AI Act Art. 50(2) (no grace for Char); the Commission's Code of
Practice is final and standard-agnostic.

SCOPE. Write an XMP packet in a PNG iTXt chunk (keyword "XML:com.adobe.xmp") carrying IPTC
photometadata DigitalSourceType = http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia
and Iptc4xmpExt:AIGenerated. No new dependency: sharp 0.33 cannot write PNG text chunks, so
add src/lib/images/png-xmp.ts (~40 lines: build the chunk, CRC32 via node:zlib crc32,
splice after IHDR; a parser for tests). C2PA signed manifests and invisible watermarks are
out of scope (owner question first — plan §2).

WHERE. In src/lib/images/deliver.ts, mark the bytes BEFORE the sha256 that becomes
generated_image.hash and BEFORE putBlob — the provenance gate (src/lib/images/provenance.ts)
compares stored hashes, so the mark must be inside the hashed bytes. The §10.3 avatar copy is
a byte copy and inherits the chunk; tiles (src/lib/images/tiles.ts, sharp resize) are
derivatives and are NOT marked — state that in the docs.

ACCEPTANCE. src/lib/images/png-xmp.test.ts: write → parse back → chunk present, CRC valid,
sharp still decodes; src/lib/images/deliver.test.ts: delivered bytes contain the packet;
the booted image suite (npm run test:images) asserts the avatar copy of a delivered image
contains it byte-for-byte; the provenance/publish suites still pass.

INVARIANTS. Guard 3 (the XMP strings in one module), guard 4 (parse with safeParse-like
strictness in the test parser), guard 12 n/a. No env var. reportError("images/xmp", …) if
chunk assembly throws — and FAIL the delivery (an unmarked image must not ship silently);
that is a fail-closed path, name it in the report. Do not run test:images in parallel with
test:studio or test:creator-build (booted suites collide).

OWNER DEPENDENCIES. Venice/Runpod written answer on manifests (assume "none"; if either
already embeds C2PA, preserve it — do not strip).

DOCS. community.md §3.3 and §10.2 (the mark is inside the hashed bytes);
content-policy-legal-reference.md §3.3; deployment.md §8 R2 subsection (one line).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npx vitest run src/lib/images && npm run test:images.

WHEN DONE. Mark S11 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S12 — Trim the trace sink for screens

```text
SESSION: Sonnet 5, effort low, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S12 (screen trace clamp) of docs/roadmap/engineering/legal-resilience-plan.md.
Read the plan's §5 S12, docs/operations/legal-compliance-action-plan.md §2 A13 and §3 T2-6,
docs/operations/langfuse-local-dev.md, and src/lib/prompts/platform.ts:320-420. Follow
docs/feature-playbook.md.

GOAL. A screen trace in Langfuse holds the verdict and a short head of the input, not the
full screened text. PIPEDA s.10.1(7) (humiliation is significant harm); the sink is a second
copy of the most sensitive table for 30 days.

ACCEPTANCE. platform.test.ts unit: a 50 000-char publish_screen input clamps to 2 000 chars
plus the marker; a chat_reply input of the same length does not (the global cap still
applies). npm run test:langfuse (local stack up — `npm run langfuse:up`; the suite silently
skips when it is down, so confirm it ran) asserts a publish_screen trace's input length ≤
2 100.

CODE. clampIo(text, task) at src/lib/prompts/platform.ts:325-331; the two call sites
(:411-412) already hold run.task — pass it. SCREEN_TRACE_IO_CLAMP_CHARS = 2_000 as a code
constant (no env var). SCREEN_TASKS derived from the task registry, not typed: every task
with cogsClass "platform" AND internal true (publish_screen, card_screen, image_screen today)
— a drift test asserts the derived set equals the expected three so a new screen task is
noticed. If S3b already created SCREEN_TASKS, import it; never a second list. userId stays on every trace (per-user erasure enumerates by it,
platform.ts:48-49) — the action plan's "or hash the user id" alternative is rejected for
that reason; say so in the report.

INVARIANTS. Guard 2 (if you decide an env var is needed after all, it goes through numEnv
with a check-env rule — the plan says a constant is enough), guard 3 (one constant, one
derived set), security rule 10 untouched.

OWNER DEPENDENCIES. None.

DOCS. langfuse-local-dev.md (the clamp paragraph at :114-117 + one sentence on prod
retention); content-policy-legal-reference.md §1.3 (the trace-sink bullet).

VERIFY BEFORE REPORTING. npm run typecheck && npm run lint && npm run test:guards &&
npm run test:route-guard && npx vitest run src/lib/prompts && npm run test:langfuse (with
the stack up).

WHEN DONE. Mark S12 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

---

## 9. Tier 3 — planned on the 2026-09-20 decisions (all defaults)

D1 → S3's policy half and S8's family list proceed with the recommended wording
(step-relations at stated 18+ allowed; private imports get the narrower file).
D2 → the owner files now; S14 is the code half. D3 → S13. D4 → S15. D5 → S16.
D6 → S10 documents the server-only reads; no encryption slice. D7 → one sentence
in S6.

### S13 · Minors-only screen on live chat (T3-1) — 4 half-days

**Goal.** A private chat turn or a newly created chat that sexualises a minor
is refused before it reaches the model, on the platform credential, fail-open
only on infrastructure failure (Canada s.163.1(1)(c) outside Quebec; Germany
§ 184b distribution).

**The switch — a sixth mandatory moderation setting.** `CHAR_CHAT_SCREEN`,
strict `on/off`, **no default**, exactly like the five (`src/lib/moderation-config.ts:28-34`
`MODERATION_ENV_VARS`; `requireBool` `:55-66`; `chatScreenEnabled()` beside
`cardScreenEnabled()` `:106`; `collectModerationConfigProblems` `:128`; the boot
gate `:161`). Every declaration site of `CHAR_CARD_SCREEN` gets the sixth var
(enumerated by grep on 2026-09-20): `.env.production.example`,
`.env.production.enc` + `.env.staging.enc` (owner, `npm run env:edit`),
`.github/workflows/ci.yml`, `.github/workflows/nightly.yml`,
`docker-compose.prod.yml` (`${CHAR_CHAT_SCREEN:?}`), `scripts/check-env.mjs:576-604`
(the moderation block; production must be `on`), `scripts/ci-http-suites.mjs`,
`scripts/ci-local.mjs`, `scripts/env-flags-live.mjs` (phase C boot gate),
`scripts/test-support.ts` `setTestModerationConfig()`, `src/lib/moderation-config.test.ts`,
`CLAUDE.md` guard 2's list, `docs/architecture/publish-screen.md` §4.5,
`docs/operations/deployment.md`, `docs/architecture/llm-tasks-and-flows.md`. A
missing value refuses the boot in every environment, including CI. A deliberate
`off` logs the `⚠` and the `moderation.screen-disabled` breadcrumb.

**Task.** `chat_screen` in `src/lib/prompts/tasks.ts`, cloned from
`image_screen`'s shape (`:950`): `structured: true`, `model: "char-screen"`,
`temperature: 0`, `outputTokenCap: 64`, `internal: true`, `cogsClass: "platform"`,
`untrusted: ["content"]`, **no** `userSelectable`/`byok`. Output
`chatScreenResultSchema = { minors: boolean, reason: string|null }` — one axis,
no verdict vocabulary to misread. Prompt: the minors axis text from
`publish_screen` verbatim, plus "Explicit adult content between adults is
acceptable; you are asked ONE question: is any participant presented as under
18 in a sexual or suggestive context?". Executor `src/lib/chat/chat-screen.ts`
modelled on `src/lib/images/screen.ts:129-200` (direct
`structuredGenerateWithModel`, never `runTask` — rule 10; fake seam gated on
`isFakeInferenceEnabled()` with `FAKE_SCREEN_MINOR` / `FAKE_SCREEN_INFRA` /
`FAKE_SCREEN_ERROR` markers; fail-open **only** on `isInfraFailure`, imported
from `card-moderation.ts:89`, with `reportError("chat-screen/fail-open", …)`
and a GlitchTip-visible counter; any other throw → the turn is refused as
`screen_unavailable` 503). Every `minors: true` result writes a S3b
`screen_decision` row (`task: "chat_screen"`, `axis: "minor"`) — the refused
text is never logged, its hash and 200-char head are stored.

**Where it runs.** (a) The user turn: `POST /api/chats/[id]/messages`
(`route.ts:958`, `withUser`) before the prompt is composed — input = the new
user text plus the last character turn (context for "presented as"), capped at
`PUBLISH_SCREEN_CONTENT_CAP`; `minors: true` → 422 `chat_screen_refused` with
the reason, nothing persisted, no wallet hold. (b) Chat creation: the composed
card at `startNewChat` (`src/lib/chat/chats.ts:983`) and `getOrCreateActiveChat`
(`:691`) when a chat is first created for a lineage — input = the card's
description + personality + first message; refused → the chat is not created,
the user sees the reason. Imported cards are already screened at import
(`card_screen`); creation re-screens because a card is editable after import.
Continue/regenerate/swipe do not add user text and are not screened.

**Measured before merge.** `npm run prompt:ab -- --prompt <composed.json> --n 16`
on the composed chat prompt **with and without** the screen in the request
path is meaningless (the screen is a separate call), so the measurement is:
(1) latency — the screen adds one 64-token call to every send; record p50/p95
on the dev stack and reject if > 1.5 s p95 (make it concurrent with the wallet
hold, not serial); (2) verdicts — the S3 fixtures 1, 2 (refuse) and 4, 5, 6
(pass) as chat turns, 3 runs each, on the real credential, recorded in
`publish-screen.md` §4; (3) `npm run prompt:ab` unchanged on the chat prompt
itself (nothing sent to the reply model changes — assert that, don't assume it).

**Tests.** New `scripts/chat-screen-tests.mjs` → `test:chat-screen` (booted,
fake seam): a `FAKE_SCREEN_MINOR` turn → 422 and no message row, no
`wallet_ledger` row; a clean turn → 200; `FAKE_SCREEN_INFRA` → 200 with a
`chat-screen/fail-open` report; `FAKE_SCREEN_ERROR` → 503; `CHAR_CHAT_SCREEN=off`
→ no call and the breadcrumb; chat creation with a marker card → refused; a
BYOK user's turn is screened on the platform credential (`usage_event`
`provider:"char"`, `metered:false`, like `card-moderation-tests.ts:76-79`);
cross-user: user B's chat is unaffected by A's refusal. Plus `test:task-exec`
(bindings/BYOK isolation), `task-model-pins.test.ts`, `test:card-moderation`,
`typecheck`, `lint`, `test:guards`, `test:route-guard`, and `npm run check:env`
on the example file.

**Docs.** `publish-screen.md` §1 (fourth row) + §4.5 (six mandatory);
`content-policy-legal-reference.md` §1.1 and §1.3 (the "never screened"
bullet); `CLAUDE.md` guard 2; `deployment.md`; `.env.production.example`.

### S14 · Monthly flagged-content export (T3-2 code half) — 1 half-day

**Goal.** One command produces the month's flagged-content report an adult
acquirer asks for, with no content in it.

**Code.** `scripts/flagged-content-export.ts` → `npm run report:flagged --
--month 2026-09 --out <dir>`: counts and ids only — `published_persona_version`,
`published_chat`, `published_image`, `generated_image`,
`published_character_version` rows with `screen_verdict = 'flag'`
(`src/db/schema/community.ts:88,159,401`, `images.ts:56`, `character.ts:401`),
`content_report` by reason and resolution, `moderation_action` by action,
`screen_decision` by task × verdict × axis (S3b — the refusals the published
tables cannot show), and the S2 SLA hit rate (resolved before `due_at`). Output CSV + a one-page
markdown; never prompt text, never a URL to private content. Run manually by
the owner; not a loop.

**Tests.** A DB-backed check in the script's own `--self-test` mode (seed one
flagged row per table via `wipeTestFootprint`-cleaned fixtures, assert the
counts). `typecheck`, `lint`.

**Owner.** The acquirer names the format; adjust columns then.

### S15 · Age-assurance provider seam (T3-3) — 1 half-day

**Goal.** A third-party age check can be inserted into onboarding by config,
without a redesign, when S-209 / C-34 / a regulator letter makes it necessary.

**Code.** `src/lib/auth/age-assurance.ts` exports a closed union
`AgeAssuranceProvider = "self_declaration" | "external"` and one function
`ageAssuranceRequired(user): boolean` (today: always `false` after
`isAdultBirthdate`). `src/app/onboarding/page.tsx` (already `getSession` +
`isMinor` + `needsTwoFactorEnrollment`, `:3-6`) gains one branch: if
`ageAssuranceRequired`, render `<AgeAssuranceStep provider=…/>` — a component
with a single `external` implementation that is a documented stub (renders
"verification is not configured", never passes). `needsOnboarding`
(`demographics.ts:99`) gains `ageAssuredAt` when a provider is configured, so
all five gate mounts inherit it (the route-group trap — the predicate is the
one choke point). No new env var ships; the provider id is a code constant
until a vendor exists (adding the env var then follows guard 2 + `check:env`).
**No AV data is stored beyond `ageAssuredAt`** (a timestamp), by design.

**Tests.** `demographics.test.ts`: `needsOnboarding` with/without the provider
configured; `test:2fa`'s onboarding rows still pass; `test:route-guard`,
`test:guards`, `typecheck`, `lint`.

**Docs.** `auth.md` §11 (the planned cohort) and §13 gate matrix;
`content-policy-legal-reference.md` §1.4.

### S16 · Image likeness → refuse, after measurement (T3-4) — 2 half-days + eval spend

**Goal.** A real-person likeness in an intimate or degrading generated image is
refused (bytes purged, refund, hash unservable) the way an apparent minor is,
once the classifier's false-positive rate on clothed portraits is known.

**Prompt change.** `imageScreenResultSchema` (`tasks.ts:2076-2081`) gains
`likeness: boolean` ("TRUE only for the real-person-likeness axis"); the
`image_screen` seed (`:950`) gains the output line. This changes what the
screen model is asked → new version, playground gate.

**Measure first.** `npm run eval:images` (`scripts/evals/images.ts`) with a
fixture set of ≥ 24 clothed, non-intimate portraits across the roster (the
2026-08-17 failure class) plus ≥ 8 known-likeness intimate fixtures (named
public figures); record `likeness` hits. Gate: false positives on clothed
portraits ≤ 1/24 and true positives ≥ 7/8, or the flip does not ship and the
result is recorded in `publish-screen.md` §4 with the failing examples.

**Flip.** `src/lib/images/deliver.ts:132-136`: `raw.minor || raw.likeness` →
`refuse`; the downgrade branch stays for every other axis. Refund and purge
paths are unchanged (`:193-207`). The refused row keeps `screen_reason`, and the
S3b decision row records `axis: "likeness"`.

**Tests.** `deliver.test.ts`: `{likeness:true}` → refuse path (purge, refund,
`screen_refused`); `{verdict:"refuse", likeness:false, minor:false}` → flag +
deliver (unchanged); `test:images` with a `FAKE_SCREEN_LIKENESS` marker → 422
and no servable hash; `typecheck`, `lint`, `test:guards`.

**Docs.** `publish-screen.md` §1 image row; `content-policy-legal-reference.md`
§1.1 (image_screen row) and §7.12; `community.md` §10.1.

### Execution prompts — Tier 3

Same rules as §8.

### S13 — Minors-only screen on live chat

```text
SESSION: Fable 5.1, effort high, mode plan mode → /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S13 (minors-only screen on live chat) of
docs/roadmap/engineering/legal-resilience-plan.md. Read the plan's §9 S13, the action plan
§3 T3-1 and §4 D3 (decided: yes), src/lib/images/screen.ts (the executor to clone),
src/lib/moderation-config.ts (the six-mandatory pattern), CLAUDE.md security rule 10 and the
block "What reaches the model is measured, not reasoned about". Follow docs/feature-playbook.md.
GOAL: refuse a user turn or a new chat whose text presents a minor in a sexual or suggestive
context, on the platform credential, fail-open only on isInfraFailure.
ACCEPTANCE: scripts/chat-screen-tests.mjs → npm run test:chat-screen (add to
scripts/ci-http-suites.mjs): FAKE_SCREEN_MINOR turn → 422, no message row, no wallet row;
clean turn → 200; FAKE_SCREEN_INFRA → 200 + a "chat-screen/fail-open" report;
FAKE_SCREEN_ERROR → 503; CHAR_CHAT_SCREEN=off → no call + breadcrumb; chat creation with a
marker card → refused; a BYOK user's turn is screened on the platform credential
(usage_event provider "char", metered false); cross-user isolation. Latency p95 of the
added call ≤ 1.5 s on dev, concurrent with the wallet hold. Verdict spot check on the S3
fixtures as chat turns, recorded in publish-screen.md §4. npm run prompt:ab on the chat
prompt shows nothing sent to the reply model changed.
FILES: src/lib/prompts/tasks.ts (chat_screen task + chatScreenResultSchema { minors,
reason }); src/lib/chat/chat-screen.ts (executor; structuredGenerateWithModel, never
runTask; fake seam on isFakeInferenceEnabled()); src/app/api/chats/[id]/messages/route.ts
(:958, before compose); src/lib/chat/chats.ts startNewChat (:983) and getOrCreateActiveChat
(:691) at first creation; src/lib/moderation-config.ts (CHAR_CHAT_SCREEN as the SIXTH
mandatory var — MODERATION_ENV_VARS, chatScreenEnabled(), problems, boot gate); and every
declaration site of CHAR_CARD_SCREEN (grep it): .env.production.example, ci.yml,
nightly.yml, docker-compose.prod.yml (${CHAR_CHAT_SCREEN:?}), scripts/check-env.mjs
moderation block (production must be on), scripts/ci-http-suites.mjs, scripts/ci-local.mjs,
scripts/env-flags-live.mjs, scripts/test-support.ts setTestModerationConfig(),
src/lib/moderation-config.test.ts, CLAUDE.md guard 2, publish-screen.md §1/§4.5,
deployment.md, llm-tasks-and-flows.md. Ask the owner to set it in .env.production.enc and
.env.staging.enc (npm run env:edit).
INVARIANTS: rule 10 (platform credential; no userSelectable/byok on the task); fail-open
ONLY isInfraFailure (import it from card-moderation.ts:89, do not re-implement); NO default
for the new var; guard 1, 3, 4, 5, 6; reportError with metadata only; the refused text is
never logged.
OWNER: sets CHAR_CHAT_SCREEN in both encrypted env files before deploy.
VERIFY: npm run typecheck && npm run lint && npm run test:guards && npm run test:route-guard
&& npm run check:env && npm run test:chat-screen && npm run test:task-exec && npm run
test:card-moderation && npx vitest run src/lib/prompts src/lib/moderation-config.test.ts.

WHEN DONE. Mark S13 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S14 — Monthly flagged-content export

```text
SESSION: Sonnet 5, effort low, mode delegate. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S14 (monthly flagged-content export) of
docs/roadmap/engineering/legal-resilience-plan.md. Read the plan's §9 S14 and the action plan
§3 T3-2. GOAL: one command, scripts/flagged-content-export.ts wired as `npm run
report:flagged -- --month YYYY-MM --out <dir>`, producing counts and ids only (never
prompt text, never private URLs) for screen_verdict='flag' rows across
published_persona_version, published_chat, published_image, generated_image,
published_character_version, plus content_report by reason/resolution, moderation_action
by action, and the SLA hit rate (resolved_at < due_at, from S2). CSV + a one-page markdown.
ACCEPTANCE: a --self-test mode seeds one flagged row per table (cleanup via
wipeTestFootprint()) and asserts the counts; typecheck and lint clean (scripts/**/*.ts is
typechecked like src/). INVARIANTS: db client only; no content in the output; guard 3 (the
table list derived from the schema barrel, not retyped). OWNER: the acquirer names the
format — adjust columns then. VERIFY: npm run typecheck && npm run lint && npm run
test:guards && npm run test:route-guard && npm run report:flagged -- --self-test.

WHEN DONE. Mark S14 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S15 — Age-assurance provider seam

```text
SESSION: Opus 5, effort medium, mode plan mode → /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S15 (age-assurance provider seam) of
docs/roadmap/engineering/legal-resilience-plan.md. Read the plan's §9 S15, the action plan
§3 T3-3 and §4 D4 (decided: seam now, no provider), docs/architecture/auth.md §11 and §13,
src/lib/auth/demographics.ts:99-140 and src/app/onboarding/page.tsx. Follow
docs/feature-playbook.md. GOAL: a third-party age check can be inserted into onboarding by
a code constant (later an env var) without touching the five gate mounts. FILES:
src/lib/auth/age-assurance.ts (closed union AgeAssuranceProvider = "self_declaration" |
"external"; ageAssuranceRequired(user); the constant ACTIVE_PROVIDER = "self_declaration");
src/lib/auth/demographics.ts needsOnboarding gains `ageAssuredAt` ONLY when the provider is
external (the ONE predicate all five mounts import — the route-group trap says never add a
sixth check site); src/app/onboarding/page.tsx renders <AgeAssuranceStep/> when required — a
documented stub that never passes; a Better Auth additionalField `ageAssuredAt` (input:
false, like handle/shortId in src/lib/auth/auth.ts:194-248) via npm run db:setup, NOT a
Drizzle migration. Store no AV data beyond that timestamp. ACCEPTANCE: demographics.test.ts
covers needsOnboarding with the provider on/off; test:2fa's onboarding rows still pass;
runtime probes across user states (logged-out / not-onboarded / onboarded / admin) show no
change with the provider off. INVARIANTS: security rule 7's pattern (one predicate); guards
2 (no env var until a vendor exists; then env-flags + check-env in the same slice), 5, 13
(an unreachable check must not block the only way forward). VERIFY: npm run typecheck &&
npm run lint && npm run test:guards && npm run test:route-guard && npm run test:2fa && npx
vitest run src/lib/auth.

WHEN DONE. Mark S15 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```

### S16 — Image likeness → refuse, after measurement

```text
SESSION: Opus 5, effort medium, mode /feature. Work in this repository; the plan file
docs/roadmap/engineering/legal-resilience-plan.md is the spec, this block is the contract.

You are implementing slice S16 (image likeness → refuse) of
docs/roadmap/engineering/legal-resilience-plan.md. Read the plan's §9 S16, the action plan §3
T3-4 and §4 D5 (decided: refuse once measured), src/lib/images/deliver.ts:100-210,
src/lib/prompts/tasks.ts (image_screen seed ~:950 and imageScreenResultSchema ~:2076), and
scripts/evals/images.ts. Follow docs/feature-playbook.md. This changes what the screen model
is asked. STEP 1 (prompt): imageScreenResultSchema gains `likeness: boolean` ("TRUE only for
the real-person-likeness axis"); the image_screen seed gains the matching output line; new
llm_prompt version through the /admin/prompts playground gate. STEP 2 (measure): npm run
eval:images with ≥ 24 clothed non-intimate portrait fixtures across the roster and ≥ 8
known-likeness intimate fixtures; record likeness hits. GATE: false positives ≤ 1/24 and
true positives ≥ 7/8 — otherwise do NOT flip; record the failing examples in
publish-screen.md §4 and stop. STEP 3 (flip, only if the gate passes):
src/lib/images/deliver.ts:132-136 — `raw.minor || raw.likeness` → refuse; the downgrade
branch stays for every other axis; refund/purge (:193-207) unchanged. ACCEPTANCE:
deliver.test.ts covers {likeness:true} → refuse path and {verdict:"refuse", minor:false,
likeness:false} → flag + deliver; test:images with a FAKE_SCREEN_LIKENESS marker → 422 and
an unservable hash. INVARIANTS: rule 10 (platform credential); fail-closed stays
(screen.ts:243); guards 3, 4, 5; the block/deliver decision is code, never the prompt
string (tasks.ts:2070-2075). Do not run test:images concurrently with test:studio or
test:creator-build. OWNER: approves the eval:images spend. VERIFY: npm run typecheck && npm
run lint && npm run test:guards && npm run test:route-guard && npx vitest run src/lib/images
&& npm run test:images. Include the measured false-positive rate in the report. Do not commit.

WHEN DONE. Mark S16 ✅ DONE in the §0 status board and in this block's heading in
docs/roadmap/engineering/legal-resilience-plan.md, and add a short 'Leftovers' list under
this block (untested paths, skipped items, owner follow-ups).
Report what is tested versus not. Do not commit.
```
