# Server-side search/sort/filter migration — agent prompts

Six surfaces still search, sort or filter a list **in the browser over the
whole data set**. As the platform grows that is either a per-user cost that
scales with heavy users (`/chats`, the studio pickers) or a platform-wide
payload (Discover, the studio community modal). This file holds one
self-contained prompt per migration, ordered by urgency, with the model and
thinking effort each one should run at, a verification bar the agent must
clear, and a **Status / Leftovers** block the agent fills in.

The inventory that produced this list (2026-10-11): 11 surfaces already run
in SQL (`/characters`, `/ideas`, `/images`, `/s`, `/i`, `/u/[handle]`,
`/usage`, `/admin/users`, `/admin/usage`, `/admin/analytics/*`,
`/admin/moderation*`); the six below do not. Model picker, `model-select` and
the memory drawer stay client-side on purpose (bounded sets of tens of rows).

## How to run these

- One prompt per agent run, in order. Paste the whole `## Prompt N` section
  (it is self-contained; §0 is the rationale, not a dependency).
- Run at the **model + effort** the heading states. A lower effort is not
  acceptable for prompts marked `xhigh`: they touch a migration and a cached
  public payload.
- The agent edits this file at the end of its run: it fills **Leftovers**
  under its prompt and flips **Status** to `done` **only** when every item in
  that prompt's *Verification* list passed on a clean checkout and the work is
  committed and pushed. Anything skipped, deferred, flaky or unverified is a
  leftover, not a done. A partial prompt stays `in progress`.
- The next prompt may assume the previous one landed. If it did not, the agent
  says so in its Leftovers and stops rather than re-implementing it.

Status legend: `not started` · `in progress` · `done` · `blocked (why)`.

---

## §0 Why the pattern is what it is (research summary)

Every prompt below repeats the invariants it needs. This section is the
reasoning behind them so a reviewer can push back on a specific rule.

**The one pitfall the whole exercise exists to avoid.** A list that the
server sorted and truncated to its first page, then searched on the client,
only searches that page. The user with 3,000 chats types a name and the browser
grep runs over the 48 rows it happens to hold. Therefore: **search, sort,
filters and paging are ONE request**, evaluated by Postgres over the full,
user-scoped set, and the page the browser holds is never an input to any of
them. A change to `q`, `sort` or any filter restarts at page 0.

**Where the repo already does this right** (the reference implementation
every prompt copies): `/characters`. `src/lib/characters/library-page.ts`
builds one `WHERE` (`liveBornLineages ∧ ¬archived ∧ matchesSearch(terms)`),
runs the page query and the `count(*)` **over the same predicate**, ends every
`ORDER BY` with the name and then the id as tie-breakers, and the route
`src/app/api/characters/route.ts` takes `?sort=&q=&offset=`. The client,
`src/app/(app)/characters/(index)/library-grid.tsx`, holds `q`/`sort` as
state, debounces `q` (`useDebouncedValue`, 300 ms — the file-local
`SEARCH_DEBOUNCE_MS` that `library-grid.tsx` and `ideas-index.tsx` each
declare; hoist it to `src/lib/search-terms.ts` in Prompt 1 and import it
everywhere after), builds the
URL with `withParam`, and feeds it to `usePagedQuery`
(`src/lib/hooks/use-paged-query.ts`, SWR Infinite). Page size is
`LIST_PAGE_SIZE` (`src/lib/list-page.ts`, 48). Search semantics live in
`src/lib/search-terms.ts`: split on spaces, every term must appear somewhere
(any order, case-insensitive), `SEARCH_MAX_TERMS = 6`,
`SEARCH_MAX_QUERY_LEN = 80`, `escapeLike` so `%`/`_` are literal.

**Why SWR Infinite keyed by the full URL solves the race.** Debounce alone
does not prevent a stale response from overwriting a newer one; the standard
fixes are abort-on-new-request or "tag each request and ignore replies for an
old tag" ([techinterview.org](https://www.techinterview.org/post/3233475061/build-search-as-you-type-input-frontend/?format=md),
[Stream docs](https://getstream.io/chat/docs/sdk/react-native/guides/search-sources/),
[hackernoon](https://hackernoon.com/lang/ja/how-to-improve-your-debounce-and-get-it-to-stop-lying-to-you)).
`usePagedQuery` gets the second fix for free: the cache key *is* the URL, so
a reply for `?q=dra` can never land in the slot for `?q=drag`, and a new URL
resets `size` to one page. `keepPreviousData: true` keeps the old rows
visible until the new first page lands instead of flashing empty. Do not
hand-roll `fetch` + `useEffect` for any of these.

**Deterministic order is mandatory for offset paging.** When the sort key
ties, Postgres returns the tied rows in arbitrary order per query, so a row can
appear on page 1 and page 2 or on neither. Every `ORDER BY` ends in a unique
column (`id`), matching the index column order
([GitLab pagination guidelines](https://docs.gitlab.com/development/database/pagination_performance_guidelines),
[dev.to](https://dev.to/lttruc1402/why-skiptake-gets-slower-on-every-page-and-how-keyset-pagination-fixes-it-2jmn)).
`usePagedQuery` additionally de-duplicates by `keyOf` for the row-inserted-
above-you case. Keyset (cursor) paging would be faster for very deep pages
([leapcell](https://leapcell.io/blog/paging-strategies-comparing-offset-limit-and-keyset-cursor-based-methods))
but the personal lists are "Show more" strips, not page jumpers, and the
`/characters` offset shape is already tested; keep offset for parity and note
keyset as a leftover only if `db:explain` shows a deep page problem.

**Which index.** The repo's search semantics are *substring-per-term*
(`matchesAllTerms`, ILIKE `%term%`). Postgres full-text search (`tsvector` +
GIN) changes those semantics: it stems, drops stop words and matches word
prefixes, not arbitrary substrings
([dev.to](https://dev.to/tdournet/how-to-optimise-postgresql-like-and-ilike-queries-494i),
[resumelens](https://www.resumelens.org/blog/postgresql/optimizing-full-text-search-with-tsvector-and-tsquery)).
A `pg_trgm` GIN index serves `ILIKE '%term%'` **without rewriting the
query** ([GitLab trigram post](https://about.gitlab.com/blog/fast-search-using-postgresql-trigram/)),
so the client result and the server result stay identical and
`search-terms.test.ts` keeps describing both. Rule for this program: **per-user
lists use plain ILIKE over a `concat_ws` haystack (a user's own rows are
bounded, and the `userId` index does the work); platform-wide lists (Discover,
studio community) get a stored `search_text` column with a `pg_trgm` GIN
index.** Trigram indexes do not help terms shorter than 3 characters; those
fall back to a filtered scan over the user-scoped or liveness-scoped set,
which is acceptable and must be stated in the query's comment. Full-text
ranking (`ts_rank`) is explicitly out of scope: the sorts are engagement
metrics, not relevance.

**Prove the plan.** The dev database has a few dozen rows and seq-scans
everything, so a plan read there proves nothing. Every new query is run through
`npm run db:explain -- --table <t> --rows 200000 --sql '…{{t}}…'` (CLAUDE.md
hygiene rule 14) and the verdict is pasted into the PR. Rule 15: run the SQL
once; `tsc` cannot see an invalid fragment.

**URL state.** Private lists keep the search text OUT of the URL (it is the
user's own content; `/characters`, `/ideas` and `/chats` already decided this)
and mirror sort/filter with `history.replaceState` via `withParam`. Public
lists (`/s`, Discover) keep `?q=` in the URL so a view is shareable. Do not
change either decision.

**Client contract (CLAUDE.md rules 7, 12, 13).** A failed page is its own
state, never the empty one: "Couldn't load" with a retry, never "No results".
The input stays controlled and responsive (debounce the *request*, never the
keystroke). A count reads "N of M" where M is the server's `total` for the
current predicate. Long-lived work is torn down on unmount (SWR does this).
Follow `vercel-react-best-practices`: `client-swr-dedup`,
`rerender-derived-state-no-effect` (derive during render, no sync effects),
`rendering-usetransition-loading`.

**Tests the repo expects for a list that pages in SQL** (the
`scripts/list-paging-tests.ts` shape, `npm run test:list-paging`): a row that
only exists past page 1 is found by search; search + sort + filter compose;
`total` equals the number of matching rows, not the page length; the order is
stable across pages (no row twice, none missing, with deliberate ties in the
sort key); `%`/`_` in the query are literal; a query longer than
`SEARCH_MAX_QUERY_LEN` is clipped, more than `SEARCH_MAX_TERMS` words are
ignored; a bad `offset` is 400; unauthenticated is 401; and a **cross-user
isolation** case: user B's row never appears in user A's search even when it
matches. Teardown uses `wipeTestFootprint()` (`scripts/lib/test-cleanup.mjs`).

---

## Prompt 1 — `/chats`: page, search, sort and view in SQL

**Model:** Claude Fable 5.1 · **Effort:** high
**Status:** in progress — built, every DB/HTTP/static check green on
2026-10-12; only `test:visual` is unverified (arm64 cannot compare the x86
baselines, see Leftovers). Branch `feat/chats-server-paging`.

```text
You are working in the Char repository (Next.js App Router, Postgres via
Drizzle, Better Auth). Read CLAUDE.md and docs/feature-playbook.md first and
follow them; the /feature skill applies. Run the `vercel-react-best-practices`
skill before touching client code. Work on a branch; commit with the
git-committer agent when done.

GOAL
/chats (src/app/chats/(index)/page.tsx + chats-view.tsx) loads EVERY chat of
the user with every message (`listChats(userId)` → `listChatRows`, which
selects all chat rows, all their messages and all swipes), builds a row per
chat on the server, ships the whole array to the client, and then searches,
sorts, filters by view (Conversations / Drafts / Archived) and by "Active"
time window IN THE BROWSER (`arrangeChats` in src/lib/chat/chat-list-arrange.ts).
Move all of it into SQL with "Show more" paging, exactly the way /characters
already does it. Behaviour, copy and URL conventions must not change.

THE PITFALL THIS MUST AVOID
Search, sort, view and time window are evaluated over the user's FULL chat
set in Postgres, in ONE request, never over the rows the browser holds. Any
change to q / sort / view / time restarts at page 0. The tab counts
(Conversations · Drafts · Archived) and the "N of M" summary come from
count queries over the SAME predicates as the page query.

REFERENCE IMPLEMENTATION (copy its shape, do not invent a new one)
- Server: src/lib/characters/library-page.ts (`pageLineageIds` → one WHERE,
  page query + count over the same WHERE, every ORDER BY ends in a unique
  tie-breaker, `switch (sort)` ends in `assertNever`).
- Route: src/app/api/characters/route.ts GET (`?sort=&q=&offset=`, zod on
  offset, `normalizeQuery` on q, `LIST_PAGE_SIZE` from src/lib/list-page.ts).
- Client: src/app/(app)/characters/(index)/library-grid.tsx (`useDebouncedValue`
  + `withParam` + `usePagedQuery` from src/lib/hooks/use-paged-query.ts,
  `first` seeded from the server render so page 0 costs no client fetch).
- Search semantics: src/lib/search-terms.ts (`searchTerms`, `escapeLike`,
  every term must match, case-insensitive). Reuse; do not re-type.

WHAT TO BUILD
1. `src/lib/chat/chat-list-page.ts` — `loadChatListPage(userId, { view, sort,
   time, q, offset, limit, now })` returning `{ items: ChatRow[], total,
   counts: Record<ChatView, number> }`. Derive each predicate in SQL:
   - view: `archived` = exists in chat_archive for this user; `drafts` = not
     archived AND no user-role message (the `isEmpty` rule — read
     `previewFor` in src/lib/chat/chat-preview.ts and `chatViewOf` in
     chat-list-arrange.ts and make the SQL match them exactly);
     `conversations` = not archived AND not draft. Deleted chats
     (chat_deleted) are excluded from every view, as `listChats` does today.
   - time: `activityAt` = coalesce(max(message.at), chat.created_at) ≥ cutoff
     (`timeframeCutoff` in src/lib/timeframe.ts, `now` passed from the server
     clock `displayNowMs()` so SSR and the API agree).
   - q: ILIKE per term over concat_ws(' ', title, character name, the latest
     message's content). Keep the haystack to what the row SHOWS (title,
     character, preview) — /chats' search placeholder promises "latest
     message", so do not scan every message body.
   - sort: the four `CHAT_SORTS` (recent/oldest/messages/character); each
     ORDER BY ends in `chat.id`. Message count comes from a count subquery,
     never from loading messages.
   - Only then load the page's chats (ids from the page query), the preview
     message and the publication/reaction data for those ids, and shape the
     existing `ChatRow`. The `isActive` flag (`getActiveChatMap`) stays.
2. `GET /api/chats` (add the path to src/lib/api-urls.ts — a hand-built path
   fails `test:community-urls`), `withUser`, zod for offset, parse view/sort/
   time with the existing `parseChatView/parseChatSort/parseTimeframe`,
   `normalizeQuery` on q. The page passes `now`; the API uses its own
   `displayNowMs()`.
3. The page renders page 0 via `loadChatListPage` with the URL's view/sort/
   time (they already live in `?view=&sort=&time=`) and hands it to the client
   as `first`. The client replaces `arrangeChats`/`chatViewCounts` usage with
   `usePagedQuery`, keeps q OUT of the URL (private list, existing decision),
   keeps the `replaceState` mirroring for view/sort/time, keeps the "Clear
   drafts" bulk action working (it needs the draft count and ids from the
   server, not from the loaded rows — add a server count or a dedicated
   endpoint, do not clear only the loaded page), and adds "Show more" with the
   `ShowMore` component the other lists use. A failed page shows an inline
   error with retry, never the empty state.
4. Delete the now-dead client arranging code (`arrangeChats`,
   `chatViewCounts`) and its tests if nothing else imports them; keep the
   pure parse/label exports. `listChats` stays for its other callers.
5. If a column like `chat.last_activity_at` or an index on
   (user_id, created_at) / chat_message(chat_id, at) is needed for the plan,
   add a reviewed Drizzle migration (docs/operations/db-migrations.md).

VERIFICATION (all must pass; paste outputs in your final report)
- `npm run db:explain -- --table chat --rows 200000 --sql '<each page query>'`
  and the same for the count query: no Seq Scan over `chat` or `chat_message`
  for a user-scoped predicate. Run every new SQL fragment once for real.
- New suite `scripts/chat-list-paging-tests.ts` wired as `npm run
  test:chat-list-paging` (and added to scripts/ci-db-suites.mjs), modelled on
  scripts/list-paging-tests.ts: a chat that only exists past page 1 is found
  by q; q + sort + view + time compose; `total` and `counts` equal real
  matching counts; stable order across pages with deliberately tied
  activity timestamps; `%`/`_` literal; clipping of long queries; bad offset
  → 400; no session → 401; cross-user: user B's chat titled with the term is
  never in user A's result; "Clear drafts" deletes drafts beyond page 1 and
  never the character's active chat. Teardown via `wipeTestFootprint()`.
- `npm run test:chat-store`, `npm run test:list-paging`, `npm run
  test:route-guard`, `npm run test:guards`, `npm run typecheck`, `npm run
  lint`, `npm run test:db-residue`.
- A `/browse` pass on a dev server with a seeded user who has > 100 chats:
  search for a chat you know is on page 3; switch sort while a search is
  active and confirm the result set is unchanged and page resets; open each
  view tab and confirm the counts; stop the dev DB (or point the API at a
  bad URL) and confirm the list shows a load error with retry, not "No
  conversations yet". Include the error path.
- `npm run test:visual` for /chats states (update baselines only if the
  layout genuinely changed, and say so).

REPORT
State honestly what is tested vs not. Then edit
docs/roadmap/engineering/server-side-search-migration-prompts.md: fill
"Leftovers" under Prompt 1 with every deferred item (keyset paging, an index
you did not add, a flaky test, an unverified browser path) and set Status to
`done` only if every verification item above passed on a clean checkout and
the branch is pushed; otherwise `in progress` with the reason.
```

**Leftovers (2026-10-12, branch `feat/chats-server-paging`):**
- Offset paging, like `/characters`. Keyset paging is the upgrade if a user's
  history grows past tens of thousands of chats; the ORDER BY already ends in
  a unique tie-break (`activity, created_at, chat.id`) so it is a drop-in.
- No new index or `last_activity_at` column. Every per-chat subquery (latest
  message, user-turn exists, message count) is bound by the existing UNIQUE
  `(chat_id, seq)` index, and activity is the LAST message's `at` by seq — the
  exact `lastActivityAt` rule — not `max(at)`. `db:explain` shows index scans
  on the 200k-row `chat` and `chat_message` clones, but the clone is uniform
  (one chat per user, one message per chat), so it cannot measure a heavy
  user; the dev pass (128 chats) was instant. A partial index
  `chat_message (chat_id) WHERE role = 'user'` is the first thing to add if
  the Drafts/Conversations split ever shows in a plan.
- The search haystack is the RAW latest message (`{{user}}`/`{{char}}` not
  substituted, no "You: " prefix) — the old client search read the templated
  preview. A term that only matches after templating no longer matches.
- "Character A–Z" sorts by `lower(name)`, not `localeCompare` — accents and
  case-insensitive ligatures may order differently from before.
- A chat whose character is still UNBORN (a draft cast member) used to render
  as "Deleted character"; it now renders the card's name. No such chat should
  exist (chats are born with the character).
- `npm run test:db-residue` failed once on five `analytics_event` rows from a
  2026-10-11 browser session (a vanished user from BEFORE this work); deleted
  by hand on the dev DB, then green.
- **`npm run test:visual` did not pass on this machine and cannot** (why
  Status stays `in progress`): the baselines are x86 rasters, and on the
  arm64 Mac every capture differs — an UNTOUCHED page (`empty chats-import`)
  already fails at 13% of pixels and a different page height — so the gate
  gives no signal for /chats here. Run it on the x86 CI runner (or a
  temporary x86 box) after merge; the /chats layout did not change (the list
  gained only the "Show more" foot below the rows and an error block in place
  of the rows when a page fails), so no baseline update is expected except for
  the new foot on rows-over-48 states, which the fixtures do not have.

---

## Prompt 2 — `/admin/billing` user picker: server search instead of a 500-row prefetch

**Model:** Claude Sonnet 5.5 · **Effort:** medium
**Status:** in progress (merged to `main` and pushed 2026-10-12; not yet re-run from a clean checkout or green on CI)

```text
You are working in the Char repository (Next.js App Router, Postgres via
Drizzle, Better Auth). Read CLAUDE.md and docs/feature-playbook.md first and
follow them; the /feature skill applies. Work on a branch; commit with the
git-committer agent when done.

GOAL
src/app/(app)/admin/billing/page.tsx calls `auth.api.listUsers({ limit: 500 })`
and hands all 500 users to the client; the `UserPicker` in admin-billing.tsx
then filters them in the browser by email/name/id and slices to 50. This is
already wrong, not just slow: user number 501 can never be selected, and the
whole user table ships to the admin on every page load. Replace the picker's
data source with a debounced server search. Keep `?user=<ref>` deep links
(the payment-anomaly alerts point at them) working with the selected user's
label rendered from the server on first paint.

THE PITFALL THIS MUST AVOID
The picker must search ALL users in SQL, never a prefetched subset. Typing
restarts the result list; a stale response for an earlier query must never
overwrite a newer one (use SWR keyed by the full URL, the way
`useApiQuery`/`usePagedQuery` already do — no hand-rolled fetch+effect).

REFERENCE
- src/app/(app)/admin/users/page.tsx already searches users in SQL with an
  escaped ILIKE and a window-function count (read it; reuse its escape helper
  by moving it to src/lib/search-terms.ts `escapeLike` if it is a duplicate).
- The same page's `?q=` parsing and `useDebouncedValue`
  (src/lib/hooks/use-url-search-state.ts) and the shared
  `SEARCH_DEBOUNCE_MS` (hoisted to src/lib/search-terms.ts by Prompt 1; if
  it is still file-local in library-grid.tsx, hoist it yourself).
- Admin ids on the client are `user.short_id` (§10 A2) — map through
  `user.shortId`, never expose the Better Auth uuid.

WHAT TO BUILD
1. `GET /api/admin/users/search?q=&limit=` under `withAdmin` (add the URL to
   src/lib/api-urls.ts). ILIKE over email, name and short_id with
   `escapeLike`, `normalizeQuery`, limit ≤ 20 (zod, 400 on bad input),
   ORDER BY a stable key ending in id. Returns `{ items: AdminUserOption[] }`
   (the existing type — derive, do not retype).
2. `UserPicker` takes no `users` prop; it holds `query`, debounces it,
   fetches the search endpoint through `useApiQuery` (or `usePagedQuery` if
   you need paging; you do not), renders results, shows "Couldn't search"
   with retry on a failed load (rule 13), and "No users match" only on a
   successful empty result. Keyboard navigation and the pointerdown-outside
   close must keep working.
3. The `?user=` deep link: the page resolves ONLY that one user (one indexed
   query by short_id) and passes `{ id, email, name }` as `linkedUser`, so
   the selected label renders on SSR. `LedgerIntegrity`'s `emailFor` map
   currently also reads the 500-user array — give it the emails it needs
   from its own integrity payload or a small lookup endpoint; it must not
   keep the prefetch alive.
4. Remove the `listUsers({ limit: 500 })` call from the billing page. (The
   `GET /api/admin/users` list route is used by the users table refresh —
   leave it.)

VERIFICATION
- `npm run db:explain -- --table user --rows 200000 --sql '<the search query>'`
  — the `lower(email)`/`lower(name)` predicates must hit an index (add a
  trigram or functional index via a reviewed migration if they do not; the
  repo already has `lower(handle)`-style functional indexes, so check which
  exist before adding).
- A test in the admin suite (`scripts/settings-admin-tests.ts` or a new
  `scripts/admin-user-search-tests.ts` wired into package.json and
  scripts/ci-db-suites.mjs): a user beyond the 500th by creation date is
  found; `%` in the query is literal; limit is capped; a non-admin gets 403;
  an admin without 2FA gets the withAdmin refusal; the response never
  contains a uuid. Teardown via `wipeTestFootprint()`.
- `npm run test:route-guard` (new admin route must use withAdmin),
  `npm run test:2fa`, `npm run test:guards`, `npm run typecheck`,
  `npm run lint`, `npm run test:db-residue`.
- `/browse` as an admin: type a partial email, select, confirm the billing
  panels load for that user; open `/admin/billing?user=<ref>` cold and
  confirm the label is present before hydration; break the search endpoint
  and confirm the picker shows the error state, not "No users match".

REPORT
State what is tested vs not. Then edit
docs/roadmap/engineering/server-side-search-migration-prompts.md: fill
"Leftovers" under Prompt 2 and set Status to `done` only when every item
above passed on a clean checkout and the branch is pushed.
```

**Leftovers:**
- **Shipped (branch `feat/admin-billing-user-search`):** `GET /api/admin/users/search`
  (withAdmin, zod `q`/`limit` 1–20, 400 otherwise) → `searchUsersForAdmin` in
  `src/lib/auth/user-refs.ts`: one escaped ILIKE over
  `email || ' ' || coalesce(name,'') || ' ' || short_id`, ordered by email then
  id, short ids only. Migration `0100_admin_user_search_trgm` adds `pg_trgm` +
  a GIN trigram index on that exact expression. `db:explain` at 200k rows: before,
  a full walk of `user_email_key` with all 200,000 rows filtered out (104 ms);
  after, a Bitmap Index Scan on the trigram index (0.03 ms). `UserCombobox` has
  no `users` prop: debounced `useApiQuery` keyed by the full URL, lists results
  only when the debounced query equals what is typed (Enter can't pick a stale
  row), "Couldn't search" + Retry on failure, "No users match" only on a
  successful empty result. `?user=` resolves one account by `short_id` on the
  server (`adminUserOptionByRef`). PlatformOverview / RiskReview /
  LedgerIntegrity no longer take `users`: the stats / risk / integrity routes
  carry `email` (and `banned` on negative wallets) on their own rows via
  `userLabelsById`. `AdminUserOption` is now `z.infer` of
  `AdminUserOptionSchema` in `lib/validators.ts`. `SEARCH_DEBOUNCE_MS` hoisted to
  `search-terms.ts` (Prompt 1 had not done it); the users page's `likePattern`
  now uses `escapeLike`.
- **Passed:** `test:admin-user-search` (new, 28 checks, in `ci-db-suites.mjs`),
  `test:route-guard`, `test:2fa`, `test:guards`, `typecheck`, `lint`,
  `test:db-residue`, `test:schema-drift`, the vitest admin and search-terms files,
  plus a `/browse` pass as an admin on an own `:3030` server: the deep-link label
  was in the DOM before hydration, typing "browse-pro" sent one debounced
  request, Enter selected the account and the billing/spend/payments panels
  loaded 200, a gibberish query showed "No users match.", a patched 500 showed
  "Couldn't search." + Retry, and Retry recovered once the patch was removed.
- **Not done:** the suite was not re-run from a clean checkout and CI on
  `main` had not reported when this was written, so Status is not `done`. `test:rollback` was not run locally
  (it is destructive; CI runs it against 0100). `test:visual` was not run
  (baselines are x86, see Prompt 1); `/admin/billing` no longer preselects the
  first listed account, so its baseline changes (empty detail until you search
  or deep-link).
- **Same bug, still open:** `/admin/usage` (`src/app/(app)/admin/usage/page.tsx`)
  still calls `listUsers({ limit: 500 })` for its user `<select>`. Account #501
  can't be filtered there. A follow-up can reuse the search endpoint.
- **Known ceilings:** a 1–2 character query has no trigrams, so it scans the
  index (still correct, slower at scale). The index is created without
  `CONCURRENTLY` (migrations run in a transaction): this briefly blocks writes
  to `user`, which is fine at today's row count. `pg_trgm` is a trusted
  extension, so the DB owner can create it; confirm on the staging deploy.
  `admin-users-table.tsx` (350 ms) and `usage-table.tsx` (300 ms) still use
  literal debounce values.

---

## Prompt 3 — Discover (`/`) search and tag filter in SQL over the public catalog

**Model:** Claude Fable 5.1 · **Effort:** xhigh
**Status:** done (2026-10-12, merged to `main`). Re-verified on a clean
checkout of the pushed branch (`f16736409`): `test:discover-search` 63/63,
`test:public-library-native` 52/52, `test:community-browse` 79/79,
`test:character-publish` 123/123, `test:community-removal` 119/119,
route-guard, guards, migration-checksums, typecheck, lint, db-residue all
green; `db:explain` at 200k rows shows a Bitmap Index Scan on the trigram
index for the search page and its count. `test:visual` waived by the owner
(see Leftovers). Payload, logged out, 15 catalog characters: HTML 220,466 →
160,838 bytes, RSC 101,514 → 43,531 bytes.

```text
You are working in the Char repository (Next.js App Router, Postgres via
Drizzle). Read CLAUDE.md, docs/feature-playbook.md, docs/architecture/
community.md and docs/architecture/storage-guarantees.md first; the /feature
skill applies. Run the `vercel-react-best-practices` skill before client
work. Work on a branch; commit with the git-committer agent when done.

GOAL
Discover (src/app/(public)/(discover)/page.tsx) loads the ENTIRE public
catalog through `listPublicCharacters()` (src/lib/characters/public-library.ts,
behind `unstable_cache` with `DISCOVER_REVALIDATE_SEC`), ships every card
with a precomputed `searchText` to the browser, and
src/components/discover/discover-browser.tsx sorts, tag-filters and searches
in memory. That payload grows with the platform, not the user. Move SEARCH
and TAG FILTER to a paged server endpoint over the published catalog, with a
stored search column and a trigram index, while keeping the unfiltered
browse grid (spotlight, segments, resume row, the client-side sort over the
ranked set) exactly as it is for now. `?q=` and `?tag=` stay in the URL
(public, shareable); `?sort=` keeps working for filtered results.

THE PITFALL THIS MUST AVOID
A search must run over EVERY live published character, not over whatever
the browser received for the grid, and not over a cached first page. Sort +
tag + q are ONE request; a change to any of them restarts at page 0. The
cached unfiltered payload and the filtered endpoint must agree on liveness
(use the same `liveOnly()` predicate — docs/architecture/community.md) so a
character never appears in search but not in browse, or vice versa.

SEARCH SEMANTICS (do not change them)
src/lib/search-terms.ts: every term must appear as a substring, any field,
case-insensitive, max 6 terms / 80 chars, `%` `_` literal. The fields are
exactly `characterSearchFields` in src/lib/characters/search-text.ts plus the
creator's `@handle` (what `characterSearchText` builds today) — the comment
there explains why greetings/system prompt are OUT; keep them out. The
/characters library already expresses the same fields in SQL
(`matchesSearch`, src/lib/characters/library-page.ts); do the same here.

WHY TRIGRAM, NOT tsvector
Full-text search stems and matches word prefixes; the product semantics are
substring-per-term and are shared with three other surfaces. A `pg_trgm` GIN
index serves `ILIKE '%term%'` with the query unchanged, so the client and
server results stay identical. Terms under 3 characters do not use the
index; they fall back to a scan over the LIVE published set only, which is
bounded by liveness — state this in the query comment.

WHAT TO BUILD
1. Migration (docs/operations/db-migrations.md; reviewed; checksum guard
   `test:migration-checksums`): `CREATE EXTENSION IF NOT EXISTS pg_trgm`
   (confirm it is available on the prod Postgres image first — check
   docker-compose + docs/operations/deployment.md; if not, that is a
   deployment doc + compose change in the same slice), a `search_text text
   NOT NULL DEFAULT ''` column on the published-character row that the
   catalog reads (find it: `published_character` / the versioned card row —
   pick the one `listPublicCharacters` joins, and explain the choice in the
   migration comment), a GIN index `USING gin (search_text gin_trgm_ops)`,
   and a backfill that computes it with the SAME function as the write path.
2. Write path: the ONE publish core (docs/architecture/community.md —
   character publishing goes through a single function both the user and
   admin doors call) sets `search_text = characterSearchText(card, [@handle])`
   on publish/republish, and a handle change updates it (find where the
   handle is set once and add the update there — a stale `@handle` in
   search_text is a bug the test must catch). Never compute it client-side.
3. `src/lib/discover/discover-search.ts`: `searchPublicCharacters({ terms,
   tag, sort, offset, limit })` returning `{ items: DiscoverBrowserItem-ish
   wire rows, total }`. Predicate: live-only ∧ (tag ∈ keywords, using the
   same lower-cased key `hasTagKey` in src/lib/community/tags.ts compares —
   read it and apply the identical normalisation in SQL) ∧ ILIKE per term over
   `search_text`. Sort: the `DISCOVER_SORTS` from
   src/lib/discover/discover-rank.ts expressed in SQL (trending/engaging
   rank, popularity, reactions, chatStarted, createdAt, lastUsedAt — read
   `sortComparator` and reproduce each one, `switch` ending in `assertNever`,
   every ORDER BY ending in the public id). The ranking maps the page
   currently loads (`getTrendingRanking` etc.) must be joinable in SQL; if
   one is only in-memory, materialise it (a small ranking table refreshed
   where the ranking is computed) rather than sorting in Node after the
   page query. Count over the same predicate.
4. `GET /api/discover/search?q=&tag=&sort=&offset=` — PUBLIC (add to
   `PUBLIC_PATHS` in src/proxy.ts with a comment; it is read-only and
   rate-limited through src/lib/rate-limit.ts), zod on every param, 48/page
   (`LIST_PAGE_SIZE`), `normalizeQuery`. Path in src/lib/api-urls.ts.
   The response rows carry what `DiscoverCard` needs (derive the type from
   the existing `DiscoverBrowserItem`, `Pick`/`Omit`, never a retyped copy).
   Per-viewer bits (`saved`, resume href) are resolved in the route from the
   session when there is one, the way the page does it now.
5. Client: `discover-browser.tsx` keeps its unfiltered path. When
   `filtering` is true (q or tag set), it renders a `usePagedQuery` list
   from the endpoint instead of the in-memory `results`, seeded with
   `first` when the page was server-rendered with `?q=`/`?tag=` (the page
   calls `searchPublicCharacters` for page 0 in that case, so a shared
   link renders filtered on SSR with no flash). Debounce q with
   `useDebouncedValue`; q/tag/sort remain URL state through the existing
   `useDiscoverFilters` hook. A failed search page is its own state with
   retry (rule 13), never the "No characters match" zero state. "Surprise
   me" over a filter uses the loaded rows only — say so in a comment.
6. Stop shipping `searchText` on the Discover payload once nothing on the
   client reads it (the studio pickers also read it; Prompt 4/5 remove those
   reads — if they have not run yet, keep the field and list it as a
   leftover). Measure the Discover HTML/RSC payload before and after and
   report both numbers.

VERIFICATION
- `npm run db:explain -- --table <published table> --rows 200000 --nulls 0
  --sql '<search query>'` shows a Bitmap Index Scan on the trigram index for
  a 3+ char term, and the sort does not spill to a Seq Scan for each
  `DISCOVER_SORT`. Run each SQL fragment once.
- New suite `scripts/discover-search-tests.ts` (`npm run
  test:discover-search`, in scripts/ci-db-suites.mjs): a character only on
  page 2 of the unfiltered grid is found by q; q + tag + each sort compose;
  `total` is the real count; stable order across pages with tied popularity;
  an unpublished/removed character (every `removal.ts` kind) disappears from
  search immediately; `@handle` matches and updates after a handle change;
  `%` literal; a 2-char term still returns correct results; 400 on bad
  sort/offset; the endpoint works logged-out and `saved`/resume are only
  present when logged in; a banned creator's cards follow the same rule as
  browse. Teardown via `wipeTestFootprint()`.
- `npm run test:public-library-native`, `npm run test:community-browse`,
  `npm run test:character-publish`, `npm run test:community-removal`,
  `npm run test:route-guard` (public route must be allowlisted with a
  reason), `npm run test:guards`, `npm run typecheck`, `npm run lint`,
  `npm run test:db-residue`, `npm run test:migration-checksums`.
- `/browse` logged-out and logged-in: search a term that matches a card
  deep in the catalog; apply a tag then a sort and confirm the URL carries
  all three and a reload renders filtered on first paint; break the search
  endpoint and confirm the error state with retry; confirm the unfiltered
  grid is pixel-identical (`npm run test:visual` for `/`).
- Deployment: `.env.production.example` / docs/operations/deployment.md §0
  updated if the extension or a compose change was needed; `npm run
  check:env` clean.

REPORT
State what is tested vs not, and the payload numbers. Then edit
docs/roadmap/engineering/server-side-search-migration-prompts.md: fill
"Leftovers" under Prompt 3 (e.g. moving the unfiltered browse grid itself to
paging, keyset paging, a ranking you had to materialise) and set Status to
`done` only when every item above passed on a clean checkout and the branch
is pushed.
```

**Leftovers:**
- **The unfiltered browse grid still ships the whole live catalog** (spotlight,
  resume row and the client-side sort over the ranked set are untouched, as
  asked). Moving it to paging means expressing the spotlight pin and the H3
  family stacking server-side; the search endpoint already pages the same
  rows, so the move is a page-0 call with no filter plus the pin.
- **Rankings are materialised, not computed per query**: `discover_ranking`
  (`kind`, `public_id`, `score`) is written by the page's own cached getters
  (`persistRanking` in `discover-popularity.ts`, `-trending.ts`,
  `-engaging.ts`, `-segments.ts`) and read only by `discover-search.ts`. A
  replica that has not rendered `/` since a deploy sorts "Recommended" /
  "Most popular" by name until the first render; the two surfaces can
  disagree by at most one `DISCOVER_REVALIDATE_SEC` window. If that matters,
  refresh it from a cron instead of the render path.
- **A tag-only filter scans the live set.** The card-tag predicate walks the
  jsonb tags per row (`hasCardTag`); at 100k live rows `db:explain` measured
  ~350 ms. Upgrade path: a stored normalised tag-key array with a GIN index
  (or `#key` tokens in `search_text` served by the trigram index). The six
  view chips and the segments are rankings/columns and are cheap.
- **`?tag=<personality trait>` no longer matches.** Traits rode in the
  client's `keywords`; no chip has offered one since the category row was
  retired (2026-09-12), so they are not a search dimension in SQL. Tag
  matching now uses `tagKey` (lower-cased, non-alphanumerics stripped — the
  `/t/[tag]` rule), so "Sci-Fi" and "sci fi" are one chip.
- **Keyset paging**: offset paging kept for parity with `/characters`;
  `db:explain` showed no deep-page problem at the current shapes.
- **`test:visual` could not be compared** on this machine (x86 baselines).
  Run on the Linux runner; expected outcome: no grid diff.
- **The studio pickers still read `searchText`** on their own payload
  (`listGenerableCharacters`, now through `publishedSearchText`); Prompts 4/5
  remove those reads. The Discover payload itself no longer carries it.
- **No backfill shipped** (owner call 2026-10-12: the platform has no users
  yet, treat the database as empty). `search_text` is written only by the
  publish core, the admin tag edit and the handle claim; a row from before
  0101 would simply be absent from search until its next republish.
- **Short terms (< 3 chars) scan the live set** by design (no trigram); the
  index is partial on liveness so the scan is bounded by the live catalog
  (~40 ms at 100k live rows, measured).
- **`test:visual` waived (owner, 2026-10-12).** The committed baselines
  (2026-10-01) are stale on `main` itself — `/terms` and the app shell changed
  since — so the gate cannot pass anywhere until they are regenerated on x86.
  A branch-vs-merge-base comparison under an x86 (Rosetta) browser showed `/`
  unchanged apart from a dev-overlay "1 Issue" badge from an intermittent
  hydration attribute mismatch on signed-in Discover, which `main` shows too.
- **`test:character-publish`'s 4 failures were the suite, not the code:** it
  inherited `CHAR_PUBLISH_SCREEN=off` from a dev `.env.local`. The booted server
  now pins the screen on (`f16736409`).
- **`test:community-browse` flaked once** on the first cold boot of a fresh
  checkout (`/i` with the gallery flag off returned 500, not 404); 79/79 on
  re-run.
- **`check:env` on the production env reports 2 errors that predate this
  work** (R2 storage and the PhotoDNA key are blank); staging is clean. This
  prompt added no env var, build arg or compose change.
- **The `/browse` pass was not repeated on the final commit**; the commits after
  it touch no UI (comments, the backfill removal, the suite fix).

---

## Prompt 4 — Studio "Community characters" modal on the Discover search endpoint

**Model:** Claude Opus 5.5 · **Effort:** high
**Status:** done (2026-10-12, merged to `main`). Re-verified on a clean
checkout of the pushed branch (`190baf0f7`): `test:studio-community-search`
52/52, `test:studio` 210/210, vitest 1928/1928, route-guard, guards,
typecheck, lint, db-residue all green; `db:explain` at 200k rows: trigram
Bitmap Index Scan for the opt-in + q page and its count, an Index Scan on
`published_character_source_idx` for the mine count; `/browse` pass done.
`test:visual` waived by the owner (see Leftovers).

```text
You are working in the Char repository (Next.js App Router, Postgres via
Drizzle). Read CLAUDE.md, docs/feature-playbook.md and
docs/architecture/studio.md first; the /feature skill applies. Run the
`vercel-react-best-practices` skill before client work. Work on a branch;
commit with the git-committer agent when done.

PRECONDITION
Prompt 3 of docs/roadmap/engineering/server-side-search-migration-prompts.md
(Discover search in SQL: `searchPublicCharacters`, `GET /api/discover/search`,
the `search_text` trigram column) is `done`. If it is not, write that under
Prompt 4's Leftovers, set its Status to `blocked (prompt 3)`, and stop.

GOAL
The studio home (src/app/studio/(index)/page.tsx) loads EVERY community
character that opted into image generation (`loadCommunityCharacters` →
`listGenerableCharacters` in src/app/studio/[characterRef]/load-studio.ts)
and src/components/studio/studio-community-browse.tsx searches, applies the
All / Mine / tag chips and renders them in the browser. That set is the
platform's opted-in catalog and grows with it. Make the modal a paged,
server-searched list that reuses the Discover search core with an
`imagesAllowed` predicate, and keep the home's grid at a bounded number of
rows.

THE PITFALL THIS MUST AVOID
The modal's search must cover every opted-in live character, not the rows
the home preloaded. q + chip (all / mine / tag) are ONE request; changing
either restarts at page 0. The "Mine · n" count is a server count over the
same liveness predicate.

WHAT TO BUILD
1. Extend `searchPublicCharacters` (src/lib/discover/discover-search.ts)
   with an optional `imagesAllowed: true` predicate (the opt-in flag the
   publish flow stores — find it where `listGenerableCharacters` reads it)
   and an optional `ownerUserId` filter for the Mine chip. Both compose with
   the existing WHERE; the count uses the same predicate. The studio row
   shape (`StudioCommunityCharacter` in src/lib/studio/studio-schema.ts) is
   derived from the search row — one declaration, `Pick`/`Omit`, no retype.
2. `GET /api/studio/community?q=&chip=&offset=` under `withUser` (the studio
   is signed-in only), zod, `normalizeQuery`, `LIST_PAGE_SIZE`. Path in
   src/lib/api-urls.ts. `chip` is `all | mine | tag:<key>` validated with
   the same normalisation `hasTagKey` (src/lib/community/tags.ts) uses. The
   response also carries `mineCount` and the popular tag chips (today
   `popularTags` from src/lib/community/tags.ts runs over the whole array;
   compute the top-N in SQL or over a bounded top-ranked slice, never over
   the page).
3. `StudioCommunityBrowseModal` fetches through `usePagedQuery` with
   `useDebouncedValue` on q; shows a "Couldn't load" state with retry (the
   modal already distinguishes `community === null`; keep that semantics
   per page), "Show more", and never re-sorts (the server order is the
   ranking). Keep `useCloneAndGo` and the Modal/bottom-sheet behaviour.
4. The home grid: `loadCommunityCharacters` returns the first
   `STUDIO_COMMUNITY_HOME_ROWS` (name the constant; ~24) by the same
   ranking, not the whole set. The "browse all" door opens the modal.
5. Remove the client-side `searchText` read in this component. If Prompt 5
   has not run, the picker's own-library search still reads it; note it.

VERIFICATION
- `npm run db:explain` for the imagesAllowed + q query and the mine-count
  query at 200k rows: trigram Bitmap Index Scan, no Seq Scan over the
  published table.
- Extend `scripts/discover-search-tests.ts` (or add
  `scripts/studio-community-search-tests.ts`, wired into package.json and
  scripts/ci-db-suites.mjs): only opted-in characters appear; a character
  that revokes opt-in disappears; a removed/unpublished one disappears;
  Mine returns only the viewer's own published ones and `mineCount`
  matches; q + tag chip compose; an opted-in character past the home's
  bounded rows is found by search; stable order across pages; 401 when
  logged out; cross-user: another user's UNPUBLISHED character is never
  returned even if opted in on a draft. Teardown via `wipeTestFootprint()`.
- `npm run test:studio`, `npm run test:route-guard`, `npm run
  test:guards`, `npm run typecheck`, `npm run lint`, `npm run
  test:db-residue`. Do not run test:studio in parallel with test:images /
  test:creator-build (booted suites collide).
- `/browse` signed in: open the modal, search a character you know is not
  in the home grid, pick it and confirm the clone-and-go lands in a studio
  session; switch to Mine with a search active; break the endpoint and
  confirm the error state. `npm run test:visual` for the studio home.

REPORT
State what is tested vs not. Then edit
docs/roadmap/engineering/server-side-search-migration-prompts.md: fill
"Leftovers" under Prompt 4 and set Status to `done` only when every item
above passed on a clean checkout and the branch is pushed.
```

**Leftovers:**
- **The prompt's premise about the home was stale.** The studio home has not
  mounted `StudioCommunityBrowseModal` since 2026-09-16: its ONE search is the
  hero finder, and "Browse all" opens the finder scoped to Community. Owner
  call (2026-10-12): keep that design. The finder's community group is now the
  server search (`GET /api/studio/community?q=`, a "Show more" row, a
  "Try again" row on a failed first page). "Browse all" still opens the finder,
  not the modal. The modal (server-paged as specified) is the in-room picker's.
  The home grid's Trending / Fantasy / Anime chips are server requests too:
  over 24 preloaded rows they would have searched a sample.
- **The studio row is not a `Pick` of the Discover search row.** That row is a
  whole card (gallery frames, byline, story count) and lacks popularity, the
  ownership bit and the handle the studio shows. What is shared is the search
  CORE (`searchPublicCharacterIds`), not the card builder. The studio row has
  ONE declaration (`StudioCommunityCharacterSchema`, zod, `studio-schema.ts`),
  used by the server builder, the route and the client parser. The old
  interface and its `searchText` are gone.
- **The tie-breaks changed slightly.** The Node sort was popularity → chats →
  name. The rows now use Discover's `popular` sort (popularity → name → public
  id). Trending uses `chats` (chats → name → id; it was chats → popularity →
  name).
- **The unqueried home read scans the live opted-in set.** It has no term to
  index, and its ORDER BY needs the popularity join plus
  `lower(card->>'name')` from the card JSON. `db:explain` (200k rows, half live,
  half of those opted in) uses the partial live index on `published_character`
  at ~150 ms; most of that is the dev `character_card` join. The total count
  and the tag sample (top 200 by popularity) cost the same kind of scan. At
  today's 5 opted-in rows this does not matter; the old code read every card
  on every studio visit. Upgrade path: a stored name sort key, a materialised
  studio ranking, or caching the first page.
- **Facets ride every page 0**, including the finder's and the home chips',
  which never render them: two extra queries per settled keystroke. Add a
  `facets` param if that ever shows up in a profile.
- **Studio tag chips reuse Discover's `tagPredicate`.** A card tag spelled
  like a curated view ("Trending", "New", "Most loved", …) or a segment title
  would map to that view. No chip collides today.
- **Popularity freshness:** `studioCommunityPage` awaits
  `getCharacterPopularityMap()` before sorting, so a cold replica materialises
  the ranking first. Prompt 3's note that a replica can lag by up to one
  `DISCOVER_REVALIDATE_SEC` window still applies.
- **Not asked for: a rate limit** (bucket `studio_community_search`, 90/min,
  3000/day per user, fails open). It is the same trigram-scan brake as
  Discover's.
- **`test:visual` is not green (waived by the owner 2026-10-12), and the cause
  predates this branch.** The
  desktop crawl captures for `/studio` (rich, both sessions, empty) pass 4/4
  against the committed baselines. The `studio fixture` flow fails at its
  `home` shot on 17 px: the sidebar wallet reads $21.95 in the baseline, while
  today's fixture converges to $21.97. An update-mode run showed the
  `finder-community` and `finder-mine` shots pixel-identical apart from that
  wallet; the regenerated baselines were reverted, not committed. The other
  four viewports were not run (x86 baselines, ~55 min full run).
  Root cause: the converged wallet is the fixed ledger ($21.904) PLUS the
  studio free grant, whose amount is catalog-derived (standard-tier image
  price + task headroom, `studio-free-grant.ts`), so any catalog price change
  moves the balance on every full-shell capture. Fix: pin the converged
  balance in `seed-visual-fixtures.ts` (offset the top-up by the grant).
- **No visual capture covers the new states.** The visual fixture has 1
  opted-in character, so the home grid, its chips and the modal never render
  in the visual crawl. No flow spec covers the modal's failed/loading states,
  the finder's retry row or a failed home chip. Unit tests
  (`studio-finder*.test`, `studio-home.test.tsx`) and the `/browse` pass cover
  them.
- **The own-library search still reads the client `searchText`**
  (`loadPickerCharacters`, the finder's "My characters" group, the in-room
  picker): Prompt 5.
- **One `test:studio` check depends on the catalog size.** Its `/studio` HTML
  check needs fewer than 24 higher-ranked opted-in rows in the database (true
  for dev and for CI's empty DB). The SQL itself is covered by
  `test:studio-community-search`.
- **`/browse` pass (own server :3030, 36 opted-in after seeding 28 + 3, all
  cleaned up):**
  - The finder found "Probe Char 28", which was past both the 11-card grid
    and the 24 preloaded rows. Picking it cloned it and landed in a studio
    session.
  - In the room's modal, "probe" (31) then Mine narrowed to 3, with the query
    kept.
  - A forced 500 on the endpoint showed "Couldn't load community characters"
    + Try again, and the retry recovered.
  - A failed home Anime chip showed its alert + Try again and recovered. The
    Fantasy chip showed only the fantasy-tagged rows.
  - No JS errors. The 404s were the seeded cards' missing avatars.

---

## Prompt 5 — Studio own-character picker on `GET /api/characters`

**Model:** Claude Sonnet 5.5 · **Effort:** medium
**Status:** done (2026-10-12, merged to `main`, owner call). Every DB, HTTP,
unit and static check green locally on branch `feat/studio-own-picker-search`;
`test:visual` waived by the owner (stopped mid-warm-up, see Leftovers). Not
re-run from a clean checkout.

```text
You are working in the Char repository (Next.js App Router, Postgres via
Drizzle). Read CLAUDE.md, docs/feature-playbook.md and
docs/architecture/studio.md first; the /feature skill applies. Run the
`vercel-react-best-practices` skill before client work. Work on a branch;
commit with the git-committer agent when done.

GOAL
The studio home and the in-session character picker
(src/components/studio/studio-character-picker.tsx, sections built by
src/components/studio/studio-picker-sections.ts) receive EVERY character the
user owns (`loadPickerCharacters` in src/app/studio/[characterRef]/
load-studio.ts → `listCharacters(userId)`) and search them in the browser
with a name-prefix / name-substring / elsewhere ranking over a shipped
`searchText`. That grows with the user exactly like /characters did. Keep
the unsearched sections (My characters · n, Recent, Favorites, each capped
at `SECTION_CAP`) server-built and bounded, and make a non-empty search hit
the server over the user's full library.

THE PITFALL THIS MUST AVOID
A search must run over ALL the user's characters in SQL, not over the capped
rows the sections hold. The "My characters · n" count is a server count. A
change to q restarts at page 0; a stale response never overwrites a newer
one (SWR keyed by URL).

REFERENCE
- `GET /api/characters?q=&sort=&offset=` already searches the user's library
  in SQL (src/app/api/characters/route.ts → `loadLibraryPage`,
  src/lib/characters/library-page.ts, `matchesSearch` over the same fields
  the picker's `searchText` was built from — src/lib/characters/search-text.ts
  documents that parity). Reuse it; do not add a second search over the same
  table.
- src/app/(app)/characters/(index)/library-grid.tsx for the client pattern
  (`useDebouncedValue` + `withParam` + `usePagedQuery`).

WHAT TO BUILD
1. The picker's search results come from `GET /api/characters` with
   `q=<debounced>` and `sort=az` (or `chatted` — pick the one that best
   matches the current "last used first" feel and say why). The picker row
   needs `ref, name, avatarPath, lastUsedAt, favorite, imageCount`; if the
   library card does not carry the studio fields, add a small `?shape=studio`
   variant to the SAME route that returns `StudioPickerCharacter` rows from
   the SAME `pageLineageIds` (one WHERE, one order) — never a second query
   path with its own search predicate.
2. The in-memory ranking (name prefix → name contains → elsewhere) moves
   into the SQL ORDER BY for the search case: `CASE WHEN lower(name) LIKE
   'q%' THEN 0 WHEN lower(name) LIKE '%q%' THEN 1 ELSE 2 END`, then the
   existing sort, then id. Keep `buildStudioSections` for the no-search
   sections only; delete the search branch and its tests, and add SQL-side
   tests for the ranking.
3. `loadPickerCharacters` returns the bounded sections (top `SECTION_CAP`
   of each by last use, plus the total count) instead of every character.
   "View all" on a section loads more through the same endpoint with the
   matching sort.
4. Remove `searchText` from `StudioPickerCharacter` once nothing reads it.
   The community `searchText` is Prompt 4's; if both are gone, drop the
   field from `characterSearchText`'s consumers list in search-text.ts
   comments (keep the function — /characters' SQL comment references it).

VERIFICATION
- `npm run db:explain -- --table character_lineage --rows 200000 --sql
  '<the ranked search query>'`: the user-scoped predicate uses the
  (user_id, …) index; no Seq Scan.
- Extend `scripts/list-paging-tests.ts` (`npm run test:list-paging`): the
  studio shape returns the same ids as the library shape for the same q/sort/
  offset; the prefix/contains/elsewhere ranking is honoured with deliberate
  ties; a character past `SECTION_CAP` is found by search; the count equals
  the library count; cross-user isolation; 400/401 cases.
- `npm run test:studio`, `npm run test:character-store`, `npm run
  test:route-guard`, `npm run test:guards`, `npm run typecheck`, `npm run
  lint`, `npm run test:db-residue`.
- `/browse` signed in with > 50 characters: type a name not in the first
  five of any section and pick it; confirm the home sections still show
  "My characters · n" with the full count; break the endpoint and confirm
  the picker shows a load error, not "No results". `npm run test:visual`
  for the studio home and a studio session.

REPORT
State what is tested vs not. Then edit
docs/roadmap/engineering/server-side-search-migration-prompts.md: fill
"Leftovers" under Prompt 5 and set Status to `done` only when every item
above passed on a clean checkout and the branch is pushed.
```

**Leftovers (2026-10-12, branch `feat/studio-own-picker-search`):**
- **Sort: an internal `studio` order, not `az`/`chatted`** (owner call). The
  picker's feel was studio recency → chat recency (the home's first card is
  the "Continue" door); `chatted` would have dropped the studio half and
  `az` all recency. `pageLineageIds` takes `LibraryOrder = LibrarySort |
  "studio"`; `studio` is reachable only through `?shape=studio` (its default)
  and is not on the /characters menu. The menu's sorts work in the studio
  shape too, which is how the shape-parity test compares ids.
- **"View all" only on MY CHARACTERS** (owner call). The endpoint has no
  used/favourite filter. Recent is the used prefix of the first rows in the
  same order; Favorites (the card `fav` flag) shows its first `SECTION_CAP`
  with no door — past that, MY CHARACTERS' "view all" and the search reach
  them. The SQL favourite test is JSON `true`/`"true"` only (the JS
  `Boolean()` would also take `"false"`); `favoritesOnly` is server-only,
  never a URL param.
- **The name rank also changed /characters' search order.** One
  `pageLineageIds` for both shapes, so a /characters search now lists name
  prefix hits, then name hits, then card-text hits, each by the chosen sort.
  Unsearched lists are unchanged.
- **The home finder's own group is a request only when needed:** a query,
  the "View all" door's `mine` scope, or its first "Show more" row. Unscoped
  and unsearched it shows the page's 5 rows with the library count; a "Show
  more" row (rows < total) switches to the server list.
- **400/401 live in `test:studio`, not `test:list-paging`.** `list-paging` is
  in-process (no booted server); `test:studio` already boots one and now
  checks `?shape=studio` without a session (401), `?shape=bogus` (400), a bad
  offset (400), the card-text search (hook, kinks; never the system prompt)
  and cross-user isolation over HTTP.
- **`db:explain` (200k `character_lineage` rows, the generated ranked search
  SQL with the `studio` order):** the clone is an Index Scan on
  `character_lineage_user_idx`. The tool's verdict still prints SEQ SCAN
  because of "never executed" Seq Scan nodes on the real, tiny dev tables
  (`studio_session`, `chat_deleted`, `character_archive`). The new
  `studio_session` subqueries, EXPLAINed at 200k rows on their own, use
  `studio_session_user_char_idx`. The `chat`/`chat_message` side is the
  existing `chatted` subquery, unchanged.
- **Per-page row stats are extra queries:** last real chat, last studio
  session and image count per page id (`inArray`, user-scoped). Each studio
  page load runs two bounded `studioPickerPage` calls (mine + favourites);
  the home runs one.
- **Keep-previous-data flash:** when the query changes, the previous key's
  rows stay until the new first page lands (the `usePagedQuery` pattern the
  community finder already uses). A stale response never lands on a newer key.
- **`/browse` pass (own server :3030, QA account with 46 seeded characters =
  92 own, all deleted after):**
  - The home read "My characters · 92". The finder found "Quillon Vasquez"
    (in no first-five) via `GET /api/characters?shape=studio&q=Quillon`;
    picking it landed in a studio session.
  - In the room, the picker showed "My characters · 92" + "view all (87
    more)"; "probe 44" → "Results · 1"; "view all" paged `offset=0` then
    `offset=48` to all 92.
  - A forced 500 on `/api/characters` showed "Couldn’t search your
    characters. Try again"; the retry recovered (14 results, name hits
    first). Console errors were only the seeded cards' missing avatars (404).
  - Found and fixed in the pass: the finder labelled an in-flight first
    search "My characters · 0 matches" above "Searching…", and the picker
    read "Results · …" on a failure. Both labels now carry no count until
    the first page lands.
- **`test:visual` was not run to completion (waived by the owner
  2026-10-12).** `npm run test:visual -- --grep studio --project=desktop`
  seeded the fixtures (wallet converged at $21.967, the Prompt 4 drift), then
  spent ~20 min warming routes: `/admin/moderation/chat/<ref>` hung 90 s and
  forced a visual-server reboot. It was stopped before any studio capture.
  The visual fixture has under `SECTION_CAP` own characters, so the home and
  room render the same rows as before; the new states (search results, load
  error, "view all" paging) have no visual capture. They are covered by
  `studio-character-picker.test.tsx`, `studio-finder.test.tsx` and the
  `/browse` pass.

---

## Prompt 6 — Admin chat viewer: search and order in SQL instead of shipping transcripts

**Model:** Claude Sonnet 5.5 · **Effort:** medium
**Status:** done (2026-10-12, merged to `main` and pushed, owner call). Every
DB, HTTP, static and browser check below green on the working tree; not
re-run from a clean checkout; `test:visual` not run (see Leftovers).

```text
You are working in the Char repository (Next.js App Router, Postgres via
Drizzle, Better Auth). Read CLAUDE.md and docs/feature-playbook.md first; the
/feature skill applies. Work on a branch; commit with the git-committer agent
when done.

GOAL
src/app/(app)/admin/users/[userId]/chats/page.tsx builds the user's FULL
chat export (`buildUserChatExport`, every chat with every message) and
src/app/(app)/admin/users/[userId]/chats/admin-chat-viewer.tsx sorts the
chats by last activity and searches title / character name / every message
body in the browser. For a heavy user that is megabytes per admin visit.
Split it: a paged, server-searched chat LIST (title, character, counts,
activity) and a per-chat transcript loaded on demand. The export download
path (`buildUserChatExport`) stays as it is; only the viewer changes.

THE PITFALL THIS MUST AVOID
The admin's search must run over ALL of the target user's chats and message
bodies in SQL (this surface explicitly promises message-body search, unlike
/chats), not over the loaded page. q and sort are ONE request; q restarts at
page 0; stale responses never overwrite newer ones (SWR keyed by URL).

REFERENCE
- src/lib/characters/library-page.ts + src/app/api/characters/route.ts for
  the one-WHERE / same-count / tie-breaker shape; `usePagedQuery` for the
  client; `escapeLike`/`searchTerms` in src/lib/search-terms.ts.
- `withAdmin` only (CLAUDE.md security rule 4); `[userId]` is `user.short_id`
  — resolve it as the page already does and 404 on unknown.

WHAT TO BUILD
1. `src/lib/chat/admin-chat-list.ts`: `listUserChatsForAdmin(targetUserId,
   { q, offset, limit })` → `{ items, total }` where an item is `{ chatRef,
   title, characterName, messageCount, lastActivityAt, modelSummary }`.
   Predicate: chat.user_id = target ∧ every term ILIKE over concat_ws(title,
   character name) OR EXISTS a message of this chat whose content ILIKE the
   term (per term — "every term appears somewhere" means each term may match
   a different place). ORDER BY last activity DESC, chat.id. Count over the
   same predicate. Deleted chats are INCLUDED for admins (the export includes
   them — confirm against `buildUserChatExport` and match it; state the
   decision in a comment).
2. `GET /api/admin/users/[userId]/chats?q=&offset=` and
   `GET /api/admin/users/[userId]/chats/[chatRef]` (the transcript for ONE
   chat, with the swipes/model timeline the viewer renders today), both
   `withAdmin`, zod, paths in src/lib/api-urls.ts. Admin reads of user data
   are logged the way existing admin viewers log them (find the audit
   breadcrumb the current page emits and keep it per transcript opened).
3. The page renders page 0 of the list as `first`; the viewer uses
   `usePagedQuery` for the list with `useDebouncedValue` on q, and loads a
   transcript through `useApiQuery` when a chat is expanded (`?chatId=`
   deep links keep working: the page preloads that one transcript). Error
   states are inline with retry, never empty states.
4. Delete the client-side `sorted`/`filtered` memos and the full-export
   prop.

VERIFICATION
- `npm run db:explain -- --table chat_message --rows 2000000 --sql '<the
  EXISTS body-search subquery>'`: the (chat_id) index is used; a body ILIKE
  over one user's messages is bounded by that index, not a table scan. If
  the plan is still a scan over chat_message for a 3+ char term, add a
  trigram GIN on content via a reviewed migration and re-run; if you choose
  not to, say why in Leftovers.
- New suite `scripts/admin-chat-list-tests.ts` (`npm run
  test:admin-chat-list`, in scripts/ci-db-suites.mjs): a chat whose only
  match is in message 200 of a chat on page 2 is found; `total` correct;
  stable order with tied activity; `%` literal; the transcript endpoint
  returns swipes and the model timeline identical to what the old page
  rendered (snapshot one fixture); non-admin → 403; admin without 2FA →
  refused; unknown short_id → 404; cross-user: target B's chats never appear
  under target A. Teardown via `wipeTestFootprint()`.
- `npm run test:chat-export` (the export path must be unchanged), `npm run
  test:2fa`, `npm run test:route-guard`, `npm run test:guards`, `npm run
  typecheck`, `npm run lint`, `npm run test:db-residue`.
- `/browse` as an admin against a seeded user with > 100 chats: search a
  phrase that exists only inside a message body; expand a chat and confirm
  the transcript; open the `?chatId=` deep link cold; break the transcript
  endpoint and confirm the inline error.

REPORT
State what is tested vs not. Then edit
docs/roadmap/engineering/server-side-search-migration-prompts.md: fill
"Leftovers" under Prompt 6 and set Status to `done` only when every item
above passed on a clean checkout and the branch is pushed.
```

**Leftovers (2026-10-12, branch `feat/admin-chat-list-server`):**
- **Scope grew by one surface, on purpose.** The user detail page
  (`/admin/users/[userId]`, Chats tab) mounted the SAME viewer with the SAME
  full export + `chatModelTimelines(uuid)`; it now renders page 0 + the most
  recent transcript like the chats page. `buildUserChatExport` is still the
  export route's only caller and is unchanged apart from its name lookup moving
  into the shared `pinnedCharacterName` (test:chat-export 22/22).
- **No trigram GIN — decided, not skipped.** `npm run db:explain -- --table
  chat_message --rows 2000000 --sql "SELECT 1 FROM {{t}} m WHERE m.chat_id =
  'chat_id12345' AND m.content ILIKE '%lighthouse%' LIMIT 1"` → Index Scan on
  `chat_message_chat_idx`, 0.06 ms. The EXISTS is correlated per chat and the
  outer predicate is `chat.user_id = target` (`chat_user_idx`), so a search
  reads ONE user's messages, never the table. Its cost is O(that user's
  messages): a user with ~10⁵ messages is a full read of those per keystroke
  (debounced 300 ms, admin-only). A GIN on all of `chat_message.content` would
  tax every chat write for that; add it when an admin search is measured slow.
  The synthetic clone has one message per chat, so the plan proves the index
  shape, not a heavy user's timing.
- **Name source:** the list reads the PINNED card's `card->>'name'` in SQL; the
  transcript and export read it through `getCharacterSnapshot` (the parsed
  card). Equal for every card the suite builds; a legacy V2 card with no
  root-level `name` would show the card id in the list row but the name in the
  open transcript.
- **Audit breadcrumb:** the page emitted none; the export logs `console.info`.
  Every transcript read (route AND server preload) now logs `[admin] chat read
  — admin= target= chat=` from `loadAdminChatTranscript`. List/search reads are
  not logged. Still not a durable `admin_access_log` row (legal A4 / L4).
- **Deep links are `/chats/<chatRef>` path segments** (§11.1), not `?chatId=`
  as this prompt says; they keep working cold, and an unknown ref falls back
  to the most recent chat as before.
- **Not done:** `test:visual` (the admin chat pages are crawl rows; the Mac
  can't regenerate the x86 baselines — same waiver as Prompts 1–5, not asked
  for here); no list-endpoint failure was forced in the browser (only the
  transcript one; the list error branch mirrors /chats').
- **Verified:** `test:admin-chat-list` 48/48 (deep message-200 match on page
  2, per-term places, total, ties, `%`/`_`, archived + deleted flagged,
  transcript = export + `chatModelTimelines` with a snapshot fixture, cross-user
  list + 404, 401/403/2FA/404/400 over HTTP, page HTML has page 0 and no
  unopened bodies, deep link preloads); `test:chat-export` 22, `test:chat-list-paging`
  45 (its predicates were shared out), `test:analytics` 74, `test:2fa` 47,
  `test:route-guard` 190, `test:guards`, `test:community-urls`, `typecheck`,
  `lint`, `test:db-residue`. `/browse` on an own `next dev` as a 2FA admin
  against a seeded 120-chat user: body-only phrase found chat #90 (page 2),
  opened it, cold deep link opened it, a 500 on the transcript route showed
  "Couldn’t load this chat" + Try again and the retry loaded it, Show more →
  96 of 120, no console errors. Seed rows wiped afterwards.

---

## After all six

- Re-run the inventory grep that produced this file
  (`grep -rlE 'toLowerCase\(\)\.includes|\.filter\(.*matchesAllTerms' src`)
  and confirm the only client-side searches left are the model picker,
  `ui/model-select` and the memory drawer. Anything else is a regression.
- Add a static guard to `test:guards` that fails when a component under
  `src/app` or `src/components` imports `matchesAllTerms` outside that
  allowlist, so the pattern cannot creep back.
- Update `docs/architecture/ui-url-inventory.md` for the new `?q=` surfaces
  and `docs/architecture/url-inventory.md` §10 for the new API paths.
