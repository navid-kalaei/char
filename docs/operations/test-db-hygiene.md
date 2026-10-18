# Test DB hygiene — cleanup convention + residue guard

**Incident (2026-08-10).** The admin's inbox showed "8 new comments" on an
image that had none. A QA pass had commented on the admin's published image;
its raw-SQL teardown deleted the `comment` rows (by author) but not the
`notification` row (keyed by *recipient*). An audit of every DB-backed suite
found the same class everywhere: ~1,800 orphan rows across 21 tables, from
23 hand-rolled cleanup DELETE lists that had drifted 12 different ways —
dead table names (`user_personas`…), wrong predicate columns
(`persona WHERE id` — a silent no-op), whole tables in nobody's list
(`chat_rate_hit`: 1,261 rows; `entity_view`, `usage_event`, `notification`
by recipient), and mid-run-deleted "doomed" users whose rows no
cleanup-time email lookup could reach.

Two mechanisms now close the class. **Both live in exactly one place each.**

## 1. The ONE cleanup — `scripts/lib/test-cleanup.mjs`

Every suite's teardown calls `wipeTestFootprint(pool, opts)` instead of
hand-rolling DELETEs:

```js
import { wipeTestFootprint } from "./lib/test-cleanup.mjs";

await wipeTestFootprint(pool, {
  emailLike: `myprefix-${RUN}%@local.dev`, // resolves current run users
  ids: RUN_USER_IDS,          // ids captured AT CREATION — reaches users that
                              // self-deleted mid-test (the "doomed" pattern)
  publicIds: SEEDED_PUBLIC_IDS, // published_* ids → target-keyed sweeps
                                // (reactions/views/notifications BY TARGET)
  cardIdLike: `myprefix${RUN}%`,
  lineageIdLike: `myprefix-${RUN}%`, // fixtures owned by fake user ids
  avatarHashPrefix: HASH_PREFIX,   // fixture avatar blobs (scripts/lib/test-avatars.mjs)
  // keepUsers: true            // only for reusable accounts
});
```

It deletes the full footprint in FK-safe order, **including the side-effect
tables keyed by someone else** (`notification` by recipient/actor/target,
`entity_view`, `reaction`, `comment`, `favorite`, `content_report`,
`moderation_action`), logs every failure (never `.catch(() => {})`), and never
throws. `scripts/test-support.ts`'s `wipeUsers()` delegates to it, so the
`.ts` DB suites share the same list.

**A new user-keyed table gets added to this file's list, nowhere else**
(latest: `user_moment`, 2026-10-15). Forgetting is safe: the guard below fails.

## 2. The residue guard — `npm run test:db-residue`

`scripts/db-residue-tests.mjs` introspects `information_schema` for every
user-referencing column (dynamic — a new table is guarded the day its
migration lands) and fails if any row references a user that is **neither
alive nor product-tombstoned**. The discriminator: a real deletion always
leaves a `deleted_account_audit` row, and everything legitimately retained
after account deletion (billing records, tombstoned comments, published
content, audit logs) belongs to a tombstoned user. No allowlist needed.

It also catches the incident's exact shape: a `commented` notification whose
target has zero `comment` rows (the app only ever tombstones comments, so
zero rows means raw SQL removed them).

Wired as the **last step of both CI lists** (`scripts/ci-db-suites.mjs`,
`scripts/ci-http-suites.mjs`): in CI the DB starts empty, so any residue is
the fault of a suite that just ran — fail-fast, attributable.

One-time cleanup of a DB with historical residue (dev machine, nightly
runner): `npm run test:db-residue -- --sweep` — deletes only rows matching
the residue predicate, then re-checks.

## Accepted leftovers (known, deliberate)

- **`webhook_event`** — no user column; billing e2e appends rows per run.
- **`verification`** `trust-device-*` rows — token-keyed, unreachable per
  user; Better Auth expires them.
- **App-minted `character_card` rows and avatar blobs** — content-addressed,
  shared, user-free; renames/edits during a run leave deduped card rows.
- **Shared billing accounts** (`billing-e2e-audit`, `billing-realchat-verify`,
  `billing-nightly-seed`) — operate on a persistent admin account by design;
  their ledgers/chat history grow per run. Their `app_settings` handling is
  the remaining known gap (see below).
- **`nav-qa-step2@local.dev`** — the reusable browser-pass account, kept.

## Remaining known gaps (not yet fixed)

- `billing-e2e-audit.mjs` / `billing-nightly-seed.mjs` flip
  `managedInferenceEnabled` (instance-wide `app_settings`) without a
  snapshot/restore; a mid-run crash leaves the instance flipped.
  (`memory-cogate-e2e.mjs`'s `PRIOR_ADMIN` idiom is the model.)
- `two-factor-tests.mjs` reads the newest email OTP **globally** rather than
  scoped to the run user — flaky under concurrent 2FA logins on a shared DB.
- Six near-identical copies of the HTTP-suite helper block (`makeUser`,
  `bootServer`, `seedCharacter`…) still exist; cleanup was centralized,
  the rest of the boilerplate was not.
