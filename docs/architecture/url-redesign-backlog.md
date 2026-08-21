# URL redesign — what is left

*Written 2026-08-21, straight after the page-URL cutover shipped
(`ui-url-inventory.md` §11–§16, branch `url-redesign`, seven commits). This is
the honest remainder: what the scheme specifies but the cutover did not build,
what it deliberately deferred, and what turned up along the way. Every item says
what is broken TODAY, not what it would be nice to have.*

**Nothing here blocks launch.** Items 1–2 are recorded decisions; 3–5 are
places where the shipped behavior is narrower than §12; 6 is unrelated and
pre-existing. Ticked items should be deleted, not left ticked.

---

## 1. `user.short_id` — the only unshipped part of the scheme

**Status:** deferred by decision (§15.10 carries the full reasoning).

`/admin/users/<uuid>`, `/admin/users/<uuid>/chats[/<chatId>]`,
`/admin/billing?user=<uuid>` and `/admin/moderation/audit?admin=<uuid>` still
carry raw better-auth uuids. That makes uuid the platform's last page-segment id
format (§1) and keeps internal PKs inside the Discord payment-anomaly deep
links.

Why it did not ship with the rest: `user` is a **Better Auth-owned table** — its
columns come from `@better-auth/cli migrate`, not a Drizzle migration
(CLAUDE.md § Database & migrations). Adding a column there is a deliberate
decision about a table the app does not own, and it needs three things the
cutover did not: a backfill for every existing row, a unique index, and
resolvers that keep accepting uuids until every stored deep link has aged out.

**When it is done**, the change is contained: every one of those URLs is emitted
by a builder in `src/lib/app-urls.ts` (`adminUserUrl`, `adminUserChatsUrl`,
`adminBillingUrl`) plus the `?admin=` option list in
`admin/moderation/audit/page.tsx`. No call-site sweep.

- [ ] Mint `short_id` on `user` (migration + backfill + unique index)
- [ ] Point the four builders at it; keep uuid resolution as a fallback
- [ ] Drop the uuid row from `ui-url-inventory.md` §1 and the §15.10 deferral note

## 2. The API redesign is not built

**Status:** deliberately out of scope for this cutover.

`url-inventory.md` §10–§15 proposes the REST twin of this scheme (uuid
retirement on API routes, the same noun/id vocabulary). **None of it shipped.**
Page URLs moved; API routes keep their paths exactly. The visible consequence is
that a page and its API can disagree — `/ideas/<ref>` is served by
`/api/characters/ideas/<ref>`, and `/i/<id>` by `/api/community/images/<id>`.

That is survivable (an API path is not a shared link) but it means
`url-inventory.md`'s page-side rows are now stale; `ui-url-inventory.md` is the
current map. The README pointer says so.

- [ ] Decide whether the API redesign is worth doing pre-launch at all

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

Note the id currency: the API filters on the **internal** `characterId` /
`chatId`, while §11.4 wants short ids in a URL. The graduation needs a resolve
step, not just a new input.

- [ ] Add character + chat filter controls to `components/usage/usage-table.tsx`
- [ ] Carry them as short ids in the page URL, resolving to internal ids at the API boundary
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
