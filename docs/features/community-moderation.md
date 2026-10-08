# The moderation queue (community slice 7b, Epic J2)

`/admin/moderation` — the report-driven safety surface. Publishing is instant
(decision 10), so this queue **is** the safety system: reports land here, one
row per reported item, and a moderator clears them with three actions.

Contract: `docs/architecture/community.md` §4 (`content_report`,
`moderation_action`), §5 (the removal/cascade matrix) and §10.4 (the SLA).
Wireframe: "Moderation Queue Wireframes.dc.html" in the Claude Design project.

**This slice is UI over a finished engine.** Slice 7a shipped
`src/lib/community/removal.ts` — the ONE place the §5 matrix lives, executing
identically whether an admin, an author delete or an account deletion pulls the
lever. 7b adds no removal semantics: it reads two tables and posts commands to
three existing doors.

## What shipped

| piece | file | what it is |
| --- | --- | --- |
| Queue projection | `src/lib/community/moderation-queue.ts` | **read-only**: J2 grouping, priority sort, filters, the detail bundle |
| Queue page | `src/app/(app)/admin/moderation/page.tsx` | server-rendered table + link filters |
| Detail page | `src/app/(app)/admin/moderation/[kind]/[id]/page.tsx` | one item: reports, author history, live link, actions |
| Confirms | `src/app/(app)/admin/moderation/moderation-actions.tsx` | the ONE client island — blast radius, persona depth, result |
| Action door | `src/app/api/admin/moderation/actions/route.ts` | `withAdmin` + zod, dispatch into 7a |
| Shared schemas | `ModerationCommandSchema` / `ModerationResultSchema` in `validators.ts` | one declaration for the client island and the route (rule 11) |
| Tests | `scripts/moderation-queue-tests.mjs` (`npm run test:moderation-queue`) | 82 checks |

No migration, no new env var, no `PUBLIC_PATHS` edit — `/admin/moderation` is
part of the already-gated `/admin` subtree.

## The decisions worth keeping

**The queue RENDERS resolution state; it never writes it.** `resolved_at` /
`resolved_by` / `resolution` are set by 7a as part of a dismiss, remove or ban
(`resolveOpenReports`), across the action's whole cascade. A second place that
could close a report would be a second answer to "is this handled", and the two
would disagree the first time an action half-failed. `moderation-queue.ts`
contains no `update`.

**One row per ITEM, not per report (J2).** The projection groups
`content_report` by `(target_kind, target_id, reason)` in SQL and folds those
buckets in JS into one row carrying: total reports, open count, the worst reason
as the top chip with a `+N` for the rest, the age of the oldest still-open
report, and every distinct reason (which is what the reason filter matches on —
an item cited once for `underage` must not hide behind its top chip).

**Severity is the position in `REPORT_REASONS`.** The list is already ordered
worst-first, which is also what makes the priority pair the first two entries.
No second ranking table.

**Priority sort is the SLA** (§10.4). Default order: `underage` /
`nonconsensual` first (24 h review), then oldest-waiting (72 h). The wireframe's
"Most reported" chip swaps only the *second* key — a single `underage` report
still outranks nine spam ones, because that is policy, not volume.

**The blast radius is stated twice, from two sources.** *Before* firing, the
confirm shows per-kind copy read off the §5 matrix (`REMOVAL_BLAST`, a `Record`
over the target-kind union, so a new kind is a compile error rather than an
empty dialog). *After* firing, the result panel reports the real `CascadeAudit`
the engine returned — items removed, scrubbed, auto-flagged, CDN URLs purged.
There is no dry-run: the honest pre-count would require executing the cascade.

**`already_removed` IS the J2 auto-resolve state.** When a remove finds a
tombstone, the author deleted it before review. The route does not error: it
calls `moderationDismiss` (which deliberately has no liveness check) and returns
`outcome: "auto_resolved"` — "already deleted by its author, reports dismissed".
The author's own `removed_kind = 'author'` tombstone is never rewritten.

**The persona depth picker is required, not defaulted.** §5/J3 makes the admin
choose: `scrub` (avatar/description — the chip flattens to a neutral "User",
featuring stories stand) or `cascade` (the name is woven through the
transcripts — featuring stories go too). A persona remove with no depth is a
400; defaulting it would silently pick whether other people's stories survive.

**"Content as users see it" is the live link, not a rebuilt renderer.** The
detail view shows the shared preview (thumb, title, author) plus **View live
page ↗** — deep-anchored via `publicTargetPath` (`#msg-`, `#comment-`).
Re-rendering seven public surfaces inside `/admin` would create a second
rendering that drifts from the one the reporter actually saw.

**Two resolvers, on purpose.** The row previews reuse the inbox's batched
`resolveTargets` (one query per kind present) — a queue row and an inbox row
want the same three things about a polymorphic target, and resolving that twice
is how two surfaces start disagreeing about what a removed story is called. The
detail's link uses `publicTargetPath`, which is per-item but anchored.

**Author moderation history joins through ownership.** `moderation_action` has
no author column (its target is a public id; ownership lives on the published
tables), so `listAuthorActions` matches through one owned-id subquery per kind,
plus the two kinds whose target IS the user id (`bio`, `account`) and
`chat_message`'s `<storyId>:<seq>` prefix. Denormalizing an author onto the
audit row was rejected: the log is append-only and must keep meaning what it
said.

## Access

`requireAdmin()` on both pages (on top of `(app)/admin/layout.tsx`) and
`withAdmin` on the route — never a hand-rolled `role === "admin"` check, because
those helpers are also where **2FA enforcement** lives (auth.md §12·4). Verified
at runtime, not by reading code: logged-out → 307/401, plain user → 307/403,
admin without 2FA → 307 `/settings/account?enroll=2fa` and 403
`two_factor_required`, admin with 2FA → 200.

## Report affordance audit (the slice's second half)

All seven reportable kinds carry a `ReportMenu` mount, verified this slice —
nothing was missing:

| kind | surface |
| --- | --- |
| `character` | `/c/[id]` header |
| `image` | `/c/[id]` lightbox |
| `chat` | `/s/[id]` header |
| `chat_message` | `/s/[id]` per-message |
| `persona` | `/p/[id]` |
| `bio` | `/u/[handle]` |
| `comment` | `components/community/comments.tsx` |

Grid tiles (`/gallery`, `/t/[tag]`, character shelves) deliberately carry none:
they link to the surface that has one. Own content is not reportable by its
author on any of them.

One fix fell out of the audit: `publicTargetPath("image", …)` still returned
`null` ("no public surface yet") from before slice 5c, so the §10.4 priority
email for a reported image linked nowhere. It now resolves the lightbox URL.

## Legal hold (L1, 2026-10-08)

A hold freezes every destructive path for one account (or one image hash) until
an admin releases it or it ends: account self-deletion, image / character /
persona / chat-history deletions, the deleted-account erasure sweep, the raw
task-body prune, and the blob probe every byte-loss path converges on. It
**never** blocks tombstoning (removal, ban — "remove first" destroys nothing) or
the CDN purge. A ban under a hold copies the sessions it deletes into the hold.
Placed and released on the admin user page (Account tab), through the queue's
one mutation door (`hold` / `release_hold` on `/api/admin/moderation/actions`),
audited as `moderation_action` rows; the CSAM upload screen places one
automatically on a match. A held user's blocked action answers a generic 409
that never says why. One module: `src/lib/community/legal-hold.ts`; suite:
`npm run test:legal-hold`.

## Tests

`npm run test:moderation-queue` — 82 checks (port 3183, in `ci-http-suites.mjs`,
runs under `ts-register` so it reads the projection directly while a booted
server proves the HTTP gates):

- **A** access: page + API across logged-out / user / admin-no-2FA / admin, and
  that a stale detail URL (never-reported id, unknown kind, no params) renders
  "Not in the queue" rather than an actionable shell;
- **B** grouping: 3 reports → 1 row, worst reason wins the chip, `+N` folds the rest;
- **C** priority sort: a newer priority item outranks an older ordinary one;
  ties fall back to oldest-waiting; "most reported" keeps priority first;
- **D** filters: type / reason (matching ANY cited reason) / status;
- **E** each action reaches its 7a door — asserted through the audit row it wrote,
  the reports it closed, and the tombstone kind. Cascade *semantics* are
  `test:community-removal`'s 119 checks and are deliberately not duplicated;
- **F** the auto-resolve path end to end;
- **G** the `parent removed` auto-flag badge, list and detail;
- **H** the detail bundle: reports, author history scoping, the live link;
- **I** route validation (unknown action/kind/reason, missing fields, 404).

`/browse` pass as admin: report → queue → detail → remove (persona, depth
picker) → the result panel's cascade → the public page's "Removed by moderation"
tombstone → the item leaving Open for Resolved; the ban confirm fired and its
blast radius reported; and the error path — an admin without 2FA bounced to
enrollment with "Two-factor authentication is required for admin accounts".

## Residuals (deliberate)

- **No audit-log browser** (wireframe §5). The audit trail is surfaced scoped —
  per item and per author, on the detail view — which is where a decision needs
  it. A global `/admin/moderation/audit` list is a page nobody has asked to read
  yet.
- **No "Reopen on author"** (wireframe §1c) — escalating an auto-resolved item to
  an account-level case. Today the admin opens the author's record and acts there.
- **Flat cap of 100 items**, disclosed in the header rather than paginated (the
  gallery's 24 / inbox's 50 posture). The §10.4 SLA means the open set is worked
  down daily; if it isn't, the cap is not the problem.
- **The queue grouping is a full scan** of `content_report` (EXPLAIN'd: index
  scan when a type filter is applied, HashAggregate over a seq scan otherwise,
  ~80 ms at 200k rows). Human-scale by construction — every report is a
  rate-limited human action. The upgrade path is a materialized per-target
  summary row, not pagination.
- **`comment.user_id` is unindexed**, so the author-history subquery seq-scans it
  (10.8 ms at 200k). Same predicate the account sweep already uses, on a read
  that happens once per admin detail-page view.
- **A stale detail URL renders "Not in the queue" (HTTP 200), not a 404.**
  `/admin` has a `loading.tsx`, so the Suspense shell flushes before a thrown
  `notFound()` could set the status — the 404 would arrive as a 200 anyway (the
  §13 trap; the skeleton is shared by the whole admin subtree, so moving it is
  not an option). The page states the truth itself instead: nothing is reported
  against that item, or its reports are already resolved — plus a way back. It
  is deliberately not actionable.
- **Desktop-only**, per the wireframe — it is an internal tool.
