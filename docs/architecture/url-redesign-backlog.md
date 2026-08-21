# URL redesign — what is left

*Written 2026-08-21, straight after the page-URL cutover shipped
(`ui-url-inventory.md` §11–§16, branch `url-redesign`, seven commits). This is
the honest remainder: what the scheme specifies but the cutover did not build,
what it deliberately deferred, and what turned up along the way. Every item says
what is broken TODAY, not what it would be nice to have.*

**Nothing here blocks launch.** Items 3–5 are places where the shipped behavior
is narrower than §12; 6 is unrelated and pre-existing; 7–11 are what the API
cutover left. Ticked items should be deleted, not left ticked.

*Updated 2026-08-21 (second pass), after the API cutover
(`url-inventory.md` §10–§15, branch `api-url-redesign`, 14 commits, merged to
`main`). Items 1 and 2 are DONE and therefore deleted: the API redesign shipped,
and `user.short_id` shipped inside it — every admin page URL and admin API path
now names an account by that ref, so uuid is no longer any URL's id format.
Item 4's "needs a resolve step" note is resolved too: the `?character=`/`?chat=`
usage filters take short refs and resolve at the API boundary; only the UI
controls are missing. Items 7–11 are new, and they are the honest remainder of
the API half — two deliberate carve-outs, two coverage gaps, and one hazard the
migration walked into.*

---

## 3. A wrong parent segment in a chat URL 404s instead of 308ing

**Status:** shipped behavior is narrower than §12 / §15.7.

§12 specifies `/chats/<short>/<short>` as "leaf resolves; wrong parent 308s to
canonical", and §15.7 makes that the policy for both `/chats` and `/studio`'s
redundant parent segments — the same posture slugs get. What actually happens:
`chats/[id]/[chatId]/page.tsx` resolves both refs independently and
`chat-room.tsx:62` then does `if (!chat || chat.lineageId !== lineageId)
notFound()`.

So a **valid chat id under a stale character segment 404s**. Nothing leaks —
both reads are `userId`-scoped, which is why this was never a security question
— but a link that could be corrected instead dead-ends. The likely real-world
trigger is a URL saved before a character was re-created or replaced.

This also **closes §15.13's first unverified item**: a mismatched pair does not
render a confused room, it 404s.

- [ ] `/chats/<c>/<t>`: resolve the leaf, then 308 to `chatUrl(chat.lineageRef, chatRef)`
      when the parent disagrees — reusing `redirectToCanonical` so the query rides along
- [ ] Same for `/studio/<c>/<s>` (verify first — its mismatch path is unaudited)

## 4. Two usage filters exist in the API but have no UI, so they never reached the URL

**Status:** §11.12 half-done.

§11.12 says a filterable table's page URL carries the same filters its API takes.
`parseUsageParams` (`lib/billing/usage-log.ts:398`) accepts **`character` and
`chat`** alongside the six the cutover graduated — but the usage table renders no
control for either, so there was nothing to put in the URL and §12's
`?character=<short>` / `?chat=<short>` are unimplemented.

Worth doing because "what did this one character cost me" is exactly the
question the log exists to answer, and the query support is already there.

The id currency is no longer a blocker: since the API cutover `?character=` and
`?chat=` take **short refs** and resolve to the internal columns inside
`queryUsage` (a scalar subquery per ref, EXPLAINed at 200k rows). What is left is
purely the UI.

- [ ] Add character + chat filter controls to `components/usage/usage-table.tsx`
- [ ] Carry them through the page URL (the API half already speaks short refs)
- [ ] Extend `usage-filters.ts` (parse + serialize) and the node test

## 5. `/u/[handle]` shipped four tabs; §12 lists three

**Status:** deliberate deviation, recorded here so it is not read as a bug.

§12's row says `?tab=characters|stories|personas`. The profile has always had
**four** live tabs — characters, chats, images, personas (all four went live in
slices 3a–5c) — so dropping images would have removed a working surface, which
the URL redesign had no mandate to do. Shipped set:
`characters|stories|images|personas`.

`stories` is used rather than `chats` for the published-chats tab, which is
what §12 asked for and matches `/s/` and `/c`'s `?stories=` shelf. The
`ProfileCounts` field stays `chats` (`tabs.ts` maps `key` → `countKey`).

- [ ] Fix §12's row to list four values (documentation only)

## 6. Unrelated: a Stripe sandbox card decline fails a billing assertion

**Status:** pre-existing, not caused by and not fixed by this work.

`scripts/billing-tests.mjs` → "one-tap with the OWNER's saved card → 200
succeeded" returns **402 `card_declined`**. Confirmed pre-existing by re-running
the suite against a stashed (clean, pre-migration) tree — it fails there too. It
is a saved-card PaymentIntent charge against the Stripe sandbox, and no URL in
the path changed.

Left alone deliberately: diagnosing it means touching live payment state, which
is not something to fold into a URL migration.

- [ ] Diagnose separately — likely a stale saved payment method on the sandbox
      test account, or a sandbox card rule change

---

## 7. `Character.id` is still the lineage uuid on server-rendered props

**Status:** deliberate carve-out (recorded as F7 in `url-inventory.md` §14.12).

Every character *path* and every named body ref (`characterRef`) is the short id.
But the `Character` view type still carries `id` = lineage uuid with `shortId`
beside it (`lib/characters/characters.ts:55`), and `LorebookInput.characterIds`
(`lib/lorebooks/lorebook-types.ts:82`) still carries lineage uuids in a request
body — the one place a character uuid still crosses the wire.

Why it was left: A2's text scopes to "every client-visible row ref **in an API
URL**", and no character URL carries a uuid. Collapsing the view type is the same
shape as the persona/lorebook/studio/image collapses that DID ship (one `id` that
IS the ref, uuid confined to the store module) — a coherent follow-up, not a
half-flip to smuggle into a commit about something else.

Worth doing because the dual field is exactly the two-currency smell A2 exists to
kill, and it is the reason `character-actions.tsx` carried an `editRef` prop
beside `characterId` until phase 3.9 deleted it.

- [ ] Collapse `Character.id` to the short ref; keep the uuid inside `characters.ts` / `character-store.ts`
- [ ] Rename `LorebookInput.characterIds` → `characterRefs`, resolving in `assertOwnedCharacters`
- [ ] Sweep the internal callers that pass a lineage uuid (`creator-build.ts`, `characters/[id]/lorebooks` route, `chat-memory-entities.ts`)

## 8. `llm_task_run.runId` crosses as a uuid in a request body

**Status:** deliberate carve-out (F8).

`PATCH /api/tasks/generations` takes `runId: z.string().uuid()` — a client-visible
row ref that is still an internal PK. `llm_task_run` is not in A2's list of tables
needing a short id, and the id rides a body rather than a URL, which is why the
cutover did not mint a seventh short-id column for it.

The same reasoning covers `UsageRow.chatId` / `characterId`: they are display
join keys the client renders through a name map and never puts in a URL.

- [ ] Decide whether the wand's run id is worth a `short_id` migration, or whether "not in a URL" is the permanent line

## 9. Two API families have no HTTP-level test coverage

**Status:** gap the cutover inherited and did not close.

`/api/ideas/*` (the whole creator tree — 13 routes) and the admin catalog/prompt
doors (`/api/admin/models`, `/api/admin/prompts/[task]` + `/runs`) have **no
suite that calls them over HTTP**. `test:creator-store` and `test:prompt-admin`
cover the same behaviour at the STORE layer, which is why the cutover's renames
were verifiable at all — but a store test cannot catch a moved route file, a
wrong method, or a param that no longer parses.

This is why phase 3.3 (ideas) and phase 3.9 (admin) leaned on typecheck + store
suites + a hand-run probe rather than a standing net. The probes were throwaway.

- [ ] Add an HTTP smoke pass for the ideas tree (create idea → cast → member sheet → one section action)
- [ ] Add one for the admin catalog PATCH and the prompt PATCH/runs GET (needs a 2FA-enrolled admin — copy `moderation-queue-tests.mjs`'s TOTP enrollment)

## 10. The URL guard covers `src/` only, so `scripts/` can spell a dead path

**Status:** scope decision taken during the cutover; the consequence is real.

`community-url-guard.mjs` walks `src/` (`scripts/community-url-guard.mjs:38`).
The ~40 script suites hold hundreds of `/api/…` literals that no guard checks —
half of them are plain `.mjs` run without the TS loader, so they cannot import a
builder behind the `@/` alias, and wiring them up means either ~15 npm-script
edits or a duplicated builder (a fragility-rule-3 violation).

The mitigation used was "a stale path 404s loudly at test time", which held: every
family's suites were swept and re-run. But it is a weaker net than the one `src/`
gets, and it only fires for paths a suite actually exercises — see item 9.

- [ ] Decide: extend the guard to `scripts/` with a literal allowlist, or accept the gap and say so in the guard's header

## 11. Nothing stops a script-loaded module importing `next/headers`

**Status:** hazard hit once during the cutover, fixed by hand, not guarded.

Phase 3.9 put the `user.short_id` resolvers in `lib/auth/current-user.ts`. That
module imports `next/headers`, which the plain-node script loader
(`scripts/ts-register.mjs`) cannot resolve — so `test:moderation-queue`, which
imports `lib/community/moderation-queue.ts`, died at import time with
`ERR_MODULE_NOT_FOUND`. The fix was to split the resolvers into
`lib/auth/user-refs.ts` (data layer only, no request context).

Typecheck and lint both pass on the broken arrangement. Only running the suite
catches it, and only if that suite is in the set you happen to run.

- [ ] Guard it: for each module a `.ts` suite imports, assert its transitive imports exclude `next/headers` / `next/navigation` — or document the split rule in `current-user.ts`'s header so the next person doesn't re-merge them

---

## Resolved while doing the work

§15.13 listed four claims that could not be verified when the scheme was
written. Three are now answered and the fourth is item 3 above:

| §15.13 claim | Answer |
|---|---|
| What `ChatRoom` renders for a mismatched character/chat pair | It **404s** (`chat-room.tsx:62`) — it never renders a confused room. See item 3 for the policy gap this exposes |
| Whether `/studio` home is reachable for a user with a last-studio pointer | It was NOT, and now it always is — the auto-redirect is gone (§15.9, commit `9e5352992`) |
| Whether the moderation queue's kind filter and the item page's kind set are byte-identical | **Yes** — both import the same `COMMUNITY_TARGET_KINDS` (7 values incl. `bio`, no `account`), so they cannot drift |
| Whether any OG card exists for `/p?version=` historical versions | **None** — `/og/[kind]/[id]`'s `p` card keys off the persona public id only. The assumption was correct |

Five defects surfaced during the migration and were **fixed in the commits that
found them** — recorded so the shapes are recognizable, not as open work:

1. **A plain function exported from a `"use client"` file is a client
   *reference* and throws when a server page calls it.** Moving `parseProfileTab`
   into `profile-tabs.tsx` silently emptied `/u/[handle]`; only 2 of that
   suite's 84 assertions caught it. Shared parsers now live in plain modules
   (`lib/url-params.ts`, `u/[handle]/tabs.ts`).
2. **`admin/loading.tsx` turned every admin `notFound()` into an HTTP 200** by
   wrapping the subtree in Suspense — even from `generateMetadata`. Deleted; the
   trap is documented in §7 and auth.md §13.
3. **A cross-user test was passing vacuously.** `community-images-tests.mjs`
   asserted a 404 its own broken setup was producing (the second character's
   publish had been failing the §10.2 avatar-provenance gate, which is
   publisher-scoped, because it borrowed the hero's avatar hash). Setup fixed,
   setup assertions added, and the assertion replaced with one that still means
   something.
4. **Six hand-built URL literals** were bypassing the builders, found by
   tightening `test:community-urls` to cover the new namespaces.
5. **`AppNav` lit two rows at once** on `/chats/import` once Import nested under
   Chats; matching is most-specific-wins now.

### From the API cutover

`url-inventory.md` §14.12's three "Unverified" items are now answered in that
doc as findings **F1–F4** (the tasks GET was an entitlement probe, not a read of
runs; the images GET was a model roster, so `/api/images/entitlement` was never a
real route; `/api/admin/users` POST touches Better Auth only; the studio uuid
tolerance had zero callers). **F5–F6** record the two places reality forced the
plan to change, and **F7–F8** are items 7 and 8 above.

Six defects surfaced and were **fixed in the commit that found them**:

1. **A codemod moved an import above `"use client"`.** That silently demotes the
   module out of the client graph and 500s every page mounting it. Invisible to
   typecheck, lint and all 665 vitest tests — only a live `next dev` route
   surfaced it. `client-cleanup-guard.mjs` now has a `directiveMisplaced` check,
   verified to reproduce the exact bug.
2. **Three assertions were passing vacuously by comparing a short ref to a uuid
   column** — a comparison that matches zero rows *silently*, so "this write left
   no rows behind" was true for the wrong reason. Fixtures now resolve the PK
   first. The same shape appeared in `chat-fork`, `persona-publish` and
   `avatar-replica`; assume it exists anywhere a suite hand-writes SQL.
3. **zod strips unknown keys, so a stale field name is a silent no-op, not a
   400.** The studio turn route's own cross-character isolation test went green
   while asserting nothing, because it sent the retired `referenceImageId`. That
   body is `.strict()` now.
4. **A phase-3.5 regression:** `character-publish-flow.tsx` still POSTed the
   retired `characterLineageId` to the avatar-apply route, which the new schema
   400s. Caught in phase 3.6, not by a test.
5. **Two stale test fixtures had been failing before the sweep** —
   `MemoryViewSchema`'s entity was missing the `ref` the chats cutover added, and
   `UsageRowSchema`'s row was missing the required-but-nullable task-attribution
   keys.
6. **A rotted drift guard:** `chat-import-tests.ts` grepped `next.config.mjs` for
   `middlewareClientMaxBodySize`, which Next 16 renamed — so it matched nothing
   and compared against `undefined` instead of catching real drift.

Two verification facts worth keeping, because both cost time to learn:

- **`npm run test:ci:http` needs each suite's OWN server, not one shared one.**
  Run against a single generic `next dev`, `test:images` fails 12 assertions —
  it arms `CHAR_IMAGE_SCREEN` and a specific `CHAR_FAKE_INFERENCE` format for its
  own server, and the screen assertions cannot pass without them.
- **`test:memory` fails 3 assertions locally** (`insufficient credits`) because
  the dev `char_catalog` has no funded credential. Environmental, pre-existing,
  and unrelated to any URL — but it makes `test:ci:db` fail-fast there, so the 11
  suites listed after it need running by hand.
