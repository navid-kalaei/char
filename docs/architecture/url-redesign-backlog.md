# URL redesign — what is left

*Written 2026-08-21, straight after the page-URL cutover shipped
(`ui-url-inventory.md` §11–§16, branch `url-redesign`, seven commits). This is
the honest remainder: what the scheme specifies but the cutover did not build,
what it deliberately deferred, and what turned up along the way. Every item says
what is broken TODAY, not what it would be nice to have.*

**Nothing here blocks launch.** What remains is item 6 (unrelated and
pre-existing) and item 8 (a parked scope decision). Ticked items should be
deleted, not left ticked.

*Updated 2026-08-21 (second pass), after the API cutover
(`url-inventory.md` §10–§15, branch `api-url-redesign`, 14 commits, merged to
`main`). Items 1 and 2 are DONE and therefore deleted: the API redesign shipped,
and `user.short_id` shipped inside it — every admin page URL and admin API path
now names an account by that ref, so uuid is no longer any URL's id format.
Item 4's "needs a resolve step" note is resolved too: the `?character=`/`?chat=`
usage filters take short refs and resolve at the API boundary; only the UI
controls are missing.*

*Updated 2026-08-22 (fourth pass). Items **3**, **5** and **9** are DONE and
therefore deleted, and the numbering of what remains is left alone so links into
this file keep meaning the same thing:*

- *3 — the wrong-parent 308. Both trees now resolve the LEAF and 308 to canonical
  when the parent segment disagrees (`chats/[id]/[chatId]/page.tsx`,
  `studio/[characterRef]/[sessionRef]/page.tsx`), carrying the whole query
  through `redirectToCanonical`. `/studio`'s mismatch path turned out to be worse
  than `/chats`': it was a **307 to the wrong character's studio** that silently
  dropped the session, not a 404. Pinned by the new `npm run
  test:canonical-parent`, which also pins §10 A10 (a foreign leaf is
  byte-identical to an absent one) on both trees.*
- *5 — §12's `/u/<handle>` row now lists all four live tabs.*
- *9 — the script loader stubs `next/headers` and `next/navigation`
  (`scripts/stubs/`) instead of failing to resolve them, so a module a `.ts`
  suite imports can no longer die at IMPORT time for a reason unrelated to the
  test. The stubs **throw on use** rather than answering "no session" — a quiet
  answer would let a suite exercise an auth path and pass vacuously. `next/server`
  is mapped to its real file. Both halves are asserted in `test:short-ids`, and
  `current-user.ts`'s header now states the request-scoped/data-layer split.*

*Updated 2026-08-22 (fifth pass). Items **4** and **7** are DONE and therefore
deleted:*

- *4 — the usage log's character/chat filters have UI. Two `Select`s on
  `/settings/usage` (user mode only; `/admin/usage` is cross-user, where a
  picker over one account's library would be meaningless), carried through the
  page URL as humane short refs, verified live: selecting a character rewrites
  the URL to `?character=<ref>`, the totals drop from 932 requests to the 2 that
  character actually has, and a reload reproduces the filtered view from the URL
  alone. The API query the table fetches was ALSO extracted out of the
  `"use client"` table into `usage-filters.ts` as `usageApiQuery` — it was a
  second hand-maintained copy of the same field list, which is exactly why the
  node test had re-typed it a third time (fragility rule 3). One declaration
  now, and `test:url-search-state` round-trips every field of `UsageFilters`
  through both serializers, so a filter added without a parse/serialize entry
  fails there.*
- *7 — `npm run test:route-contract` (86 assertions) covers the ideas tree's 14
  handlers and all five admin catalog/prompt doors over HTTP. It deliberately
  does NOT re-test behaviour the store suites already own; it pins the WIRING a
  store test structurally cannot see, with three probes per handler: no cookie →
  401 (proves the path never drifted into `PUBLIC_PATHS`), wrong method while
  SIGNED IN → 405 (Next answers 405 only when the file is at that path — a moved
  file answers 404; the session is required because `proxy.ts` 401s a
  cookie-less probe before Next route-matches), and unknown-but-well-formed refs
  → the resolver's own status (a 500 there means a path param stopped parsing).
  Plus §10 A10 no-oracle on `ideaRef`, the zero-balance 402 on both money doors,
  and the full four-state admin gate matrix. Nothing it does mutates shared
  state — the admin probes pick arguments that reach the store and are refused.*

**What the fourth pass found on its own** — a defect much larger than the item that
uncovered it. `test:canonical-parent` could not get any redirect out of the
studio: every status was 200. The cause was `studio/[characterRef]/loading.tsx`,
the **same** Suspense-flush trap `admin/loading.tsx` had already shipped once
(§7). The sweep that followed found six more shadowed pages —
`/characters/<unknown>`, `/ideas/<unknown>`, `/personas/<unknown>` and
`/lorebooks/<unknown>` had all been answering **200 instead of 404**, verified by
HTTP probe before and after. Six `loading.tsx` files were deleted, and
`test:route-guard` grew invariant 3 so it cannot come back: no `loading.tsx` at
or above a page that calls `notFound`/`redirect`/`permanentRedirect`, allowlisted
as exact pairs.

Three of those skeletons were then RESTORED without giving the status back up, by
moving the index into an `(index)` route group so the boundary stops covering its
siblings (`characters`, `personas`, `lorebooks` — the shape `chats/(index)/` and
`(public)/(discover)/` already used). `ideas` deliberately got none: its index is
a sync server component around a `"use client"` child, so it can never suspend
and its old `loading.tsx` was only ever painting over the `[ideaRef]` pages.
`ideas/[ideaRef]/cast` and `studio/[characterRef]` stay skeleton-less — a group
cannot help when the pages UNDER the boundary are the ones that 404; that needs
an in-page `<Suspense>` placed after the redirect decisions. Full write-up:
auth.md §13.

*Updated 2026-08-21 (third pass), after the follow-up that closed the API half's
two deliberate carve-outs — F7 (the character/chat id currency) and F8 (the
wand's `runId`), branch `url-refactor-finish`. Both are DONE and therefore
deleted, and the remaining items renumbered; what is left is two coverage gaps
and one hazard the migration walked into. See `url-inventory.md` §14.12 for what
that follow-up cost and the one bug it caused.*

---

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

## 8. The URL guard covers `src/` only, so `scripts/` can spell a dead path

**Status:** scope decision taken during the cutover; the consequence is real.

`community-url-guard.mjs` walks `src/` (`scripts/community-url-guard.mjs:38`).
The ~40 script suites hold hundreds of `/api/…` literals that no guard checks —
half of them are plain `.mjs` run without the TS loader, so they cannot import a
builder behind the `@/` alias, and wiring them up means either ~15 npm-script
edits or a duplicated builder (a fragility-rule-3 violation).

The mitigation used was "a stale path 404s loudly at test time", which held: every
family's suites were swept and re-run. But it is a weaker net than the one `src/`
gets, and it only fires for paths a suite actually exercises.

- [ ] Decide: extend the guard to `scripts/` with a literal allowlist, or accept the gap and say so in the guard's header

*Note (2026-08-22): `test:route-contract` narrows this a little — every
`/api/ideas/*` and admin catalog/prompt path is now spelled in a suite that
FAILS if the route moved (the 405 probe), so a stale literal in those two
families cannot sit unnoticed. The other ~38 suites are unchanged; the decision
above still stands.*

---

## Resolved while doing the work

§15.13 listed four claims that could not be verified when the scheme was
written. All four are now answered:

| §15.13 claim | Answer |
|---|---|
| What `ChatRoom` renders for a mismatched character/chat pair | It never renders a confused room. It used to **404** (`chat-room.tsx:62`); since 2026-08-22 the page resolves the leaf first and **308s to canonical** (old item 3) |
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
plan to change, and **F7–F8** — the character/chat id currency and the wand's
`runId` — were CLOSED on 2026-08-21 by the follow-up documented in
`url-inventory.md` §14.12. They used to be items 7 and 8 here; the items below
were renumbered when they were removed.

That follow-up also surfaced two defects of its own, both recorded in §14.12
rather than here because neither is open work:

6. **A cross-unit invariant broke silently.** Repointing
   `usage_event.character_id` from the pinned cardId to the lineage — right for
   the usage page and the `?character=<ref>` filter — emptied the Discover usage
   fan-in, which joins that column against
   `published_character_version.card_id`. Popularity, trending, engaging and
   segments all read zero, taking their k-anonymity floor with them. Both
   columns are `text`, so nothing typechecked differently. Migration `0063`
   gives the pinned snapshot its own `usage_event.card_id`.
7. **`npx tsc --noEmit` is not `npm run typecheck`.** It skips
   `tsconfig.scripts.json`; six suites were type-broken and invisible until both
   projects ran.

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
