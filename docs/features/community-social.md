# Community social layer — reactions, reports, bio, "Use this persona" (slice 3b)

Shipped 2026-07-27. The first mounts of the shared social tables: slice 3a made
public content exist, and this slice makes it **reactable, reportable, and
reusable**. Contract: `docs/architecture/community.md` §2, §4, §5, §9,
§10.4; wireframes: "Community Wireframes.dc.html" §02/§04 (the primitives) and
"Persona Publishing Wireframes.dc.html" §02–§04 (their persona-page mounts).

Slice 3a's feature doc is [`persona-publishing.md`](persona-publishing.md); this
one covers everything built on top of it.

## What a user can do

- **React** to a published persona with one of six pinned emoji
  (❤️ 🔥 😂 😭 😳 👀). Resting state shows only emoji someone actually picked;
  the rest live behind a `+` picker. One reaction per emoji per user — tapping
  your own pill removes it. Counts are public, **who reacted is not**, anywhere.
- **Report** any public UGC through the quiet ⋯ menu — a persona page or a
  profile bio today, everything else as its slice lands. Single-select from a
  closed reason list, free text only behind "Other", then a one-way
  acknowledgement. `underage` and `nonconsensual` reports **email every admin
  immediately** (§10.4's 24 h SLA — until slice 7's queue, that email is the
  only thing that surfaces a report; see
  [`../operations/moderation-runbook.md`](../operations/moderation-runbook.md)).
- **Write a bio** (160 chars + one http(s) link) on their own profile. The
  columns landed dormant in slice 1a and waited for THIS slice on purpose (§2):
  a public bio must never exist before it is reportable.
- **"Use this persona"** — copy a published persona into their own, made active
  on the way in. Idempotent by provenance: a second tap (or a double-click race)
  opens the copy they already have, never a duplicate. The CTA is stateful —
  copy / "In your personas · Open" / "This is yours — edit persona".
- **Take an upstream update, or not.** When the creator publishes a newer
  version, the copy shows a quiet "Update available · vN" badge in the roster.
  An unedited copy updates in one tap. An **edited** copy is never overwritten
  by that tap: the server refuses it (409) and the client shows three explicit
  choices — apply theirs (my edits go), keep mine, or save theirs as a second
  persona.
- **Delete their account** and have their published personas become `account`
  tombstones rather than orphaned live pages (§5, handed off from 3a).

## Server contract

| Route | Guard | Notes |
| --- | --- | --- |
| `POST /api/community/reactions` | `withUser` + zod + `emailVerifiedGate` + `react` bucket | A **toggle**, not an add — the same call reacts and un-reacts, so the one-per-emoji rule lives in the PK, not in two divergent endpoints. Returns `{counts, mine}` only. 404 for an unknown or tombstoned target. |
| `GET /api/community/reactions?targetKind=&targetId=` | `withUser` | Post-sign-in refresh; the page server-renders the initial state, so logged-out visitors never need it. |
| `POST /api/community/reports` | `withUser` + zod + `emailVerifiedGate` + `report` bucket | All seven target kinds. Response is `{ok:true}` — deliberately shapeless (a report is a signal, not a thread). Priority reasons fan out the admin email after the row commits. |
| `POST /api/community/profile` | `withUser` + zod | Gained the bio branch. Keyed by which field the body carries, so the bio editor and the name editor can't clobber each other; bio + link always write together. |
| `POST /api/community/personas/use` | `withUser` + zod + `emailVerifiedGate` + `persona_copy` bucket | `{publicId}` → `{personaId, seq, alreadyHad}`. |
| `POST /api/community/personas/[id]/upstream` | `withUser` + zod | `{mode: update\|overwrite\|separate\|dismiss}`. `update` 409s `edited`; a foreign persona id is the same 404 as an absent one. |

**Why `emailVerified` is on react/report/copy but not the bio** (§9): the gate
covers everything that feeds the ranking currency or the moderation queue. A bio
is self-description on your own profile — bounded by zod, reportable, and worth
nothing to a spammer who can't be found.

## Schema (migration 0029)

| Table | Shape | Notes |
| --- | --- | --- |
| `reaction` | PK `(target_kind, target_id, emoji, user_id)` | The PK **is** the one-per-emoji-per-user rule; a double tap conflicts instead of double-counting. No secondary index — every read filters the PK's leading two columns (index-only scan verified at 200k rows). |
| `content_report` | `id`, target pair, `reporter_user_id`, `reason`, `note`, `created_at`, + the slice-7 `resolved_*` columns | Index on `(target_kind, target_id)` — the queue groups per item (J2). **No unique constraint on (reporter, target)**: deduping would silently swallow a re-report under a *priority* reason after a first report as spam. Rate limits bound abuse instead. |

Every CHECK is generated from the unions in `src/lib/community/types.ts`
(`REACTION_TARGET_KINDS`, `GENERAL_REACTIONS` + `NEGATIVE_REACTIONS`,
`REPORT_TARGET_KINDS`, `REPORT_REASONS`), so the database cannot accept a value
the union doesn't have, and adding one is a compile error before it is a
migration. The reaction CHECK also carries the target rule: the negatives
(`😡 🤬`) are valid on `chat_message` only (`reactionsFor` in `types.ts`).

`persona.based_on_public_id/seq` (dormant since 3a) went live. **`based_on_seq`
means "the source version this copy is RECONCILED with", not "the version whose
bytes are in here"** — that one definition is what lets "Keep mine" dismiss the
badge with no extra column, and it is why `separate` advances the original's seq
too.

## Where the code is

```
src/lib/community/reactions.ts       toggle + counts-only read (+ the profile aggregate)
src/lib/community/reports.ts         createReport + the §10.4 priority fan-out
src/lib/community/targets.ts         publicTargetExists — the ONE "is this a live public thing?"
src/lib/community/persona-copies.ts  idempotent copy + the upstream offer/apply
src/lib/email/templates.ts           + priorityReportEmail
src/components/community/reaction-bar.tsx    shared, first mount = persona page
src/components/community/report-modal.tsx    shared ⋯ menu + closed-reason modal
src/components/community/use-persona.tsx     the stateful CTA
src/app/(app)/personas/upstream-offer.tsx    the roster badge + choice sheet
src/app/(public)/u/[handle]/edit-bio.tsx     own-profile bio editor
src/lib/auth/account-cleanup.ts              + tombstoneUserPersonas (§5)
```

`targets.ts` is the piece later slices extend: its switch is exhaustive over
`CommunityTargetKind` and ends in `assertNever`, so the day published chats
exist, that file is a compile error until the new kind is resolved. A kind can
never silently fall through to "accepted".

## Decisions worth keeping

- **Priority reports email every `role='admin'` account** — no
  `CHAR_MODERATION_EMAIL` alias (owner call 2026-07-27). The admin list is
  already the source of truth for who can action a report, needs no config to be
  right in dev/staging/prod, and can't rot into a dead alias. The consequence is
  an ops duty, written down in the runbook: an admin with an unread inbox is a
  hole in the SLA.
- **The one-tap update refuses an edited copy server-side.** The client's view
  can be stale (another tab, another device), so `edited` is re-derived on every
  apply. The three-way choice is reachable only through an explicit `overwrite`.
- **The account tombstone lives in `retireDeletedUser`, not `deletePersona`.**
  Better Auth's delete removes the private `persona` rows by DB cascade, so the
  app-level delete path — and its author tombstone — never runs.
- **Reactions are keyed to the persona, not the version being viewed.** An
  old-version view is a lens on the same published thing; splitting counts per
  version would fragment the ranking currency across a timeline nobody browses.
- **Roster wording changed**: the roster's old "Use this persona" (set active)
  is now "Make active". Two meanings for one phrase in one product is a bug
  report waiting to happen.

## Verification

`npm run test:community-social` — **77 booted-server checks** (port 3193,
`CHAR_FAKE_INFERENCE` for the publish screen, `CHAR_FAKE_EMAIL_LOG` for the
mail sink, a production-shaped report-rate knob): the reaction toggle + row
counts + viewer-scoped `mine` + the no-identity payload assertion, every §9 gate
(401 / 403 unverified / 400 closed-union / 404 unknown target) and the **429 over
real HTTP** with `Retry-After`, the priority email firing on exactly the two
reasons and on nothing else, bio caps + link-scheme rejection + the bio report
path + the "no bio → nothing to report" 404, copy idempotency including a
**concurrent** double-tap, the full upstream matrix (edited copy refused and left
byte-identical, `overwrite`/`separate`/`dismiss`), and account deletion
tombstoning with the page flattening to "deleted user".

Plus: `test:persona-publish` (83), `test:profile` (45), `test:images` (164),
vitest (312), `test:route-guard` (99), `test:guards`, `tsc`, lint, and EXPLAIN at
200k rows (fragility rule 14):

| query | verdict |
| --- | --- |
| reaction counts + viewer's own for one target | index-**only** scan on the PK |
| reactions across a set of target ids (profile aggregate) | index scan on the PK |
| a copy by `(user_id, based_on_public_id)` | index scan on `persona_user_idx` |
| the upstream-offer join | driving table (200k `persona`) index-scans `persona_user_idx`; the two joins are exact-PK lookups. **Caveat:** `db:explain` clones one table, so the join sides were real dev tables (a few rows) — their access path at scale is inferred from the PKs, not measured. |

### Query notes (what this deliberately does NOT do)

`loadOffers` is **one round trip** whether it serves the whole roster or a single
copy. The first draft was an N+1 — a baseline-version lookup per offer, inside a
sequential loop — and each of those lookups selected the version row wholesale,
i.e. dragged the avatar **byte copy** (megabytes) across the wire to compare two
strings. It is now a LEFT JOIN selecting `name`/`description` only. `applyUpstream`
takes the single-persona form rather than computing the caller's entire roster to
act on one row.

A `/browse` pass covered the signed-out prompt path (react → "Sign in to react",
report → sign-in copy instead of the reason list), the signed-in react/un-react
cycle, a full "Other" report with a note through to the acknowledgement, the
copy CTA flipping to "In your personas" and **staying flipped after a reload**,
the bio edit, the bio-link error path, and the roster update-offer badge → one-tap
update.

**Two bugs the browser found that the HTTP suite structurally could not:**

- `z.record(z.enum(...), …)` is **exhaustive in zod 4**, so `ReactionStateSchema`
  rejected every real payload (the resting state has counts only for picked
  emoji). It types fine and only fails at the client parse — `z.partialRecord`
  is the fix. A server-side suite never sees this: the client schema is the only
  place it runs.
- The bio link's `type="url"` let **native constraint validation swallow the
  submit**, showing a browser tooltip instead of `BioLinkSchema`'s own sentence.
  `noValidate` on the form puts the single-sourced message back.

**CI:** `test:community-social` and `test:persona-publish` joined the nightly
security gates, which now run from **one list** (`scripts/ci-http-suites.mjs`,
`npm run test:ci:http`) instead of a hand-maintained copy in `nightly.yml`. The
inline copy had already drifted: `persona-publish` was never added when 3a
shipped, so the newest public surfaces ran only when a human remembered them.
Both were verified against a shared `CHAR_BASE` server the way nightly runs
them. One caveat found doing it: running every suite against one long-lived
`next dev` occasionally trips a Next build-manifest race (a spurious 500 on one
request, clean on re-run) — a pre-existing property of that design, not new.

**Not covered:** the queue UI, cascades, and author notifications are slice 7 —
until then removals are manual SQL (runbook §4). The reaction bar's mounts on
chats/characters/images arrive with those slices; `publicTargetExists` returns
false for them today, which is the same 404 as an unknown id.
