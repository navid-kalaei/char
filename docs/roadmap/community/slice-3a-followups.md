# Slice 3a follow-ups — open items handed off from the persona-publishing session

> **Audit 2026-08-22:** items **1 and 2 are DONE** (3b reports plumbing + deletion
> tombstone cascade, both suite-covered) and item 6's whole deferred list shipped in
> slices 3b/8. Still open: **§3 production ops gates** (prod never stood up), **§4**
> the publish-anonymously owner decision, and **§5** (publish-after-edit friction +
> the unstreamed version-avatar route). Indexed in `docs/BACKLOG.md`.

Written 2026-07-27, at the end of the 3a build session (branch
`feat/community-persona-publishing-3a`, unmerged at time of writing). What
SHIPPED and how it was verified — including the real-provider pass — is in
[`docs/features/persona-publishing.md`](../../features/persona-publishing.md);
this doc is only what's still open, ranked by consequence. Update or delete
entries as they land; anything still relevant at 3b/7 planning time should fold
into those slices' checklists.

> **Status 2026-07-27: items 1 and 2 are CLOSED by slice 3b** (reports + the
> priority email + the ToS additions + the NCMEC/DSA runbook + the account
> tombstone all landed — `docs/features/community-social.md`). Items 3–5 are
> still open; item 3 is the live production gate list.

## 1. Deploy ordering: do NOT ship 3a to production before 3b's report plumbing
   — ✅ **CLOSED 2026-07-27**: 3b shipped the report affordance, the
   `content_report` table, the priority email, the ToS additions and the
   NCMEC/DSA runbook (`docs/operations/moderation-runbook.md`). Public UGC is
   reportable and the 24 h SLA is honorable. The remaining deploy gates are the
   ops ones in §3.

3a creates the platform's **first user-published public UGC** (persona pages),
but the report affordance, the `content_report` table, and the priority
`underage`/`nonconsensual` admin email are 3b scope. plan.md pulled that email
into slice 3 precisely so public UGC is never un-reportable (architecture
§10.4: the 24 h SLA must be honorable from the first public UGC). Until 3b
lands, a deployed 3a would have public persona pages with **no in-product
report path and no SLA trigger**.

- **Recommendation:** merge 3a to `main` freely (merging ships nothing; prod
  deploys are a deliberate act) but treat **3b's reports + priority email as a
  deploy gate** for any production deploy that includes 3a — same pattern as
  1b's geo-block gate.
- Same bucket, same gate: the **ToS additions** (license grant,
  remixable-forever, tombstone disclosure) and the **NCMEC/DSA reporting
  runbook** are slice-3 deliverables that don't exist yet (now listed under 3b
  in plan.md).

## 2. Behavior gap: account deletion does not tombstone published personas
   — ✅ **CLOSED 2026-07-27** (slice 3b): `retireDeletedUser` now calls
   `tombstoneUserPersonas` (kind `account`), asserted end-to-end in
   `npm run test:community-social`. Slice 7's `removal.ts` absorbs it into the
   full cascade matrix. The note below about orphaned PRIVATE rows still stands.

`retireDeletedUser` (`src/lib/auth/account-cleanup.ts`, the Better Auth
`deleteUser` afterDelete hook) never touches `published_persona`. So today a
deleted account's persona pages **stay live** — attribution flattens to
"deleted user" at read time (handled), but the content remains public instead
of becoming the §5 account-kind tombstone ("account deletion → tombstone ALL
the user's published content").

- The plan formally assigns the §5 cascade helper (`removal.ts`) to slice 7,
  so this was not in 3a's scope — but between a 3a prod deploy and slice 7,
  orphaned content stays public.
- **The fix is small** (~6 lines in `retireDeletedUser`): set
  `removed_at`/`removed_kind='account'` on the user's live `published_persona`
  rows. Everything downstream already exists and is tested — the `account`
  tombstone variant renders (`TombstonedPersona` handles all three kinds), the
  avatar route keeps serving account-tombstoned snapshots, and
  `tombstoneOwnPersona` is the pattern to mirror. Do it in 3b at the latest;
  slice 7's `removal.ts` then absorbs it into the full cascade matrix.
- Note: private `persona` rows of a deleted account also linger orphaned
  (unreachable — no session can ever key them). Pre-existing posture shared
  with other user data under the bounded-retention model; slice 7 / the
  retention sweep is the place to decide if personas join `account-erasure.ts`.

## 3. Production ops gates (pre-existing, but publishing now depends on them)

At the **next production deploy** (deployment.md §0 release notes + §8 are the
authoritative runbook; this is the community-program view):

| Gate | Why it now matters more | Where documented |
| --- | --- | --- |
| `char-screen` model + credential in the PROD catalog | `publish_screen` is FAIL-CLOSED: without the model, **every persona publish 503s** (nothing goes public unscreened — correct, but an outage). The `publish_screen` prompt row itself seeds automatically at boot. | deployment §8·5 (same entry as the 2b image screen) |
| Novita credential + funded balance | The §10.2 avatar gate's "generate an avatar" path needs real generation. | deployment §8·5 |
| Cloudflare geo-block (UK + US age-verification states) | Deploy gate since 1b; 3a adds more public surfaces behind it. | deployment §0 release notes, `docs/operations/cloudflare.md` |
| Cloudflare CSAM Scanning on the zone | Public imagery (profile avatars, version avatars) now serves logged-out. | deployment §8·4 (ops task since slice 2) |
| R2 + CDN purge behavior | Local verification used the disk-blob fallback; the R2 path and edge-cache purge are only exercised by staging/prod config. | 2a env contract, deployment §8 |

## 4. Owner sanity-check: the wireframe's "publish anonymously" toggle was NOT built

The persona wireframe's publish modal (§01) shows an anonymous toggle in the
options slot. 3a deliberately did not build it: the §3.4 contract has **no
anonymous column** for `published_persona`, anonymity is decision 1 (chats,
slice 4), and the anonymity disclosure copy is a slice-4 deliverable in the
decided log. The shared `IrreversibilityModal` has the options slot, so
slice 4 mounts its toggle there. **If persona-level anonymity was actually
intended, that's a contract change** — architecture §3.4 first, then a column
+ modal wiring.

## 5. Minor residuals (fine to leave; listed so they're chosen, not forgotten)

- **Publish-after-edit friction:** saving the persona form navigates back to
  `/personas`, so editing-then-publishing takes one extra trip into the
  editor. The dirty-guard on the publish CTA is correct; the navigation is
  pre-existing form behavior. Fix would be "stay on the editor after save".
- **Version-avatar serving buffers whole blobs:** the public persona-avatar
  route reads the full bytea (~2 MB real-world) per request, unstreamed —
  same class as the documented image-pipeline memory leftover
  (`docs/roadmap/engineering/image-pipeline-concurrency-and-memory.md`); CDN
  caching in prod blunts it. Revisit together with that item.
- **The publish route's 429** WAS verified over HTTP with prod-default knobs
  in the real-provider pass (Retry-After: 60) — earlier drafts listed it as a
  residual; it isn't one anymore.
- **Machine-local housekeeping** (not repo state): a stale
  `next dev --webpack -p 3199` from the morning of 2026-07-27 may still be
  running on the dev box — it squats the e2e/verify port and silently absorbed
  two test runs before the persona suite moved to port 3194 with a pre-boot
  squat guard. Kill it if it isn't a deliberately parked verify server.

## 6. Deferred by design (3b's list, restated in plan.md — not gaps)

Reactions (+ `reaction` table), reports (+ `content_report`, priority email),
bio UI on `/u/[handle]`, "Use this persona" idempotent copy + update offer
(the `persona.based_on_*` columns landed dormant), the persona page's ⋯ menu
(first consumer is "Report persona"), and ShareSheet/OG cards (slice 8).
