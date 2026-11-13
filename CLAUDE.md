# Char — agent & contributor guide

Char is a multi-user AI character-chat app: Next.js (App Router) + Better Auth +
Postgres (Drizzle), with SillyTavern as a per-user inference/character engine.
The defining constraint is **strict per-user data isolation** — one user must
never read or modify another's data, by construction.

Read `docs/README.md` for the docs index. The two load-bearing architecture docs
are `docs/architecture/auth.md` (auth, isolation, **2FA**) and
`docs/architecture/zod-validation.md` (request validation).

---

## Building a feature — definition of done

For any request to implement, add, change, or wire up a feature/route/page/
component, **follow `docs/feature-playbook.md`** (the `/feature` Claude Code skill
auto-triggers it) — before writing code. It's the bar; don't wait to be told to
be careful. In short:

1. **Scope & plan first** — restate the goal; ask clarifying questions for
   genuine ambiguity or decisions the user owns (scope, security posture, data
   model) up front, not mid-build; for non-trivial work propose the approach and
   get a thumbs-up (prefer plan mode). Don't ask about things with a sensible
   default — state the assumption and proceed.
2. **Read the matching skill** — `claude-api` (Anthropic API),
   `vercel-react-best-practices` + `web-design-guidelines` (React/Next UI),
   `ai-sdk` (Vercel AI SDK), `stripe-best-practices` (payments). Read before
   writing, then conform.
3. **Match conventions** — the security invariants below; controlled inputs (no
   react-hook-form); derive on the server over client effects; no god components.
4. **Test both paths** — add/extend a `test:*` suite covering happy path AND
   failure/security edge cases (wrong input, unauthorized, no-bypass, lockouts,
   wrong-password gates); run `npm run test:route-guard` when adding routes.
5. **Verify** — `npx tsc --noEmit` + `npm run lint` clean; for UI, a `/browse`
   pass that includes an error path, not just success.
6. **Migrations, deploy & observability** — schema change → a reviewed Drizzle
   migration (Better Auth tables use `db:setup`); new env/build-arg/service/step →
   update `.env.production.example` + `docs/operations/deployment.md` (keep its §0
   agent runbook accurate) + `npm run check:env`; new failure paths → report via
   `src/lib/report-error.ts` (sanitized), traceability intact.
   **A new secret/credential/provider config ships WITH its pre-deploy
   validation**: a static check in `scripts/check-env.mjs` (pairing, env-mode
   guards, full-string format — strict enough to catch paste artifacts), plus a
   read-only LIVE preflight against the provider's API where one exists
   (pattern: `scripts/stripe-preflight.mjs`, run by `deploy.sh`; block on
   proven misconfig, warn on unreachable). What a preflight can't reach gets a
   documented post-deploy check (`docs/operations/stripe-webhooks.md` §verify).
7. **Update docs** — `docs/` and this file if an invariant changed.
8. **Report honestly** — what's tested vs. not; never claim "perfect."

---

## Code hygiene — the fragility guards (they prevent whole bug classes)

These conventions exist because each maps to a real recurring bug in
`docs/archive/code-quality/code-fragility-audit.md`. The ones marked *(lint)* are enforced by
`eslint.config.mjs` and fail `npm run lint` — a hit is a fragility guard, not
noise; fix the code, don't disable the rule (a genuine exception uses a scoped
`eslint-disable` + one-line rationale, see `instrumentation-node.ts`).

1. **Exhaustive `switch` over a finite union ends in `default: return
   assertNever(x)`** (`src/lib/utils.ts`) — a new variant becomes a compile
   error, not a silent wrong branch. *(lint: `switch-exhaustiveness-check`.)*
2. **Env flags/numbers go through `src/lib/env-flags.ts`** — `truthyEnv` /
   `disabledEnv` (so `=true`/`=on`/`=off` work, not only `=1`) and `numEnv` (so a
   garbage value falls back instead of `NaN`-disabling a guard). Never
   `process.env.X === "1"` or `Number(process.env.X)`. *(lint.)*
   **Exception — MODERATION settings have no defaults at all**
   (`src/lib/moderation-config.ts`): `CHAR_PUBLISH_SCREEN`, `CHAR_IMAGE_SCREEN`,
   `CHAR_CARD_SCREEN`, `CHAR_CSAM_SCREEN`, `CHAR_MODERATION_POLICY` and
   `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` are MANDATORY in every env file and
   parsed STRICTLY (only `on/1/true/yes` / `off/0/false/no`; anything else,
   including blank, throws). A default is a safety posture nobody typed — the
   image screen defaulted OFF and staging ran for months with the
   apparent-minor block disarmed. A missing value fails in three places,
   earliest first: `check:env` → compose `${VAR:?}` → the boot gate in
   `instrumentation.ts`, which refuses to start. There is no opt-out flag, so a
   new environment (CI included) states its posture; a disarmed screen logs a
   `⚠` and a `moderation.screen-disabled` breadcrumb, because an unscreened row
   stores `screen_verdict='allow'` like any other. A test process declares its
   posture with `setTestModerationConfig()` (`scripts/test-support.ts`) — never
   `delete process.env.CHAR_*_SCREEN`.
3. **Single-source constants + strings; import, never copy.** Name magic numbers;
   when two sites must agree, derive one from the other (`SAFETY_MARGIN`,
   `billing/timing.ts`) and pin it with a drift-guard test that fails if the bare
   literal returns (the audit's enforcement for magic numbers — `no-magic-numbers`
   lint is too noisy here). LLM prompts + duplicated wire/contract strings live in
   `src/lib/prompts/` (`docs/architecture/prompts.md`), derived from one schema —
   not scattered or re-typed. **A NAME the model is told is a single-source
   constant too**: `{{user}}` resolves ONLY through `resolveUserName`
   (`prompts/speaker-names.ts` — persona → account first name → `"you"`, never
   the literal `"User"`), and `ComposeArgs.userName` is REQUIRED so no call site
   can default one. A hand-copied `?? "User"` in ~10 modules is what made
   characters address the player as "User" — the style guard states the resolved
   name to the model verbatim. Drift guard: `prompts/speaker-names.test.ts`.
4. **zod `safeParse` at EVERY external boundary** — not just request bodies:
   stored JSONB, provider/API responses, `localStorage`. Never `as T` a raw shape.
   **A PATCH body is never `Schema.partial()` over fields with `.default()`** — Zod 4
   still applies the default to an ABSENT key, so a one-knob save parses to the
   whole doc at defaults and the merge resets everything (it reset every user's
   settings on each pill tap until 2026-10-03). Strip defaults first, the way
   `SettingsPatchSchema` (`settings-schema.ts`) does.
5. **Closed sets are discriminated unions / derived types, not parallel string
   lists** compared with `===` (`ProviderDef` → derived `Source`). One list.
6. **Isolation is a data-layer property.** Every read/mutation of user data is
   scoped by `userId`, child tables included (no-`userId` child → scope via an
   owned-parent subquery). Add a cross-user isolation test — that, not the auth
   wrapper, is what catches an IDOR (the one live bug was `deleteLineage`).
7. **Never swallow a load error into an empty product state** — distinguish
   "couldn't load" from "empty" (`Loaded<T>`); an outage must surface, not read
   as "$0 / no data".
8. **DB access goes through the `db` client, scoped and lock-safe.** **Every
   destructive path honours the legal hold** (`src/lib/community/legal-hold.ts`,
   L1): a new hard delete of user data, or a sweep that erases it, calls
   `assertNotHeld` / `heldUserIdsSubquery` / `activeHoldForHash` like the nine
   existing doors, and code that deletes a user's sessions calls
   `preserveSessionsIfHeld` first. *(guard: `legal-hold.test.ts`.)* No raw
   `pgPool.query`/`pgPool.connect` in app code *(lint)*. Scope every user-data
   query by `userId` (rule 6). A read-modify-write that must stay correct across
   replicas goes through `mutateDoc` / `withChatTx` (advisory-locked transaction),
   never a naive read-then-write — see `docs/architecture/storage-guarantees.md`.
9. **Index access is `T | undefined`** (`noUncheckedIndexedAccess` is on) — `arr[i]`
   and `map.get(k)` may be absent, so guard (capture into a const + check), default
   (`?? x`), or use `.at()`. **Never `!` past it** — a non-null assertion silently
   defeats the flag *(lint: `no-non-null-assertion`)*; a genuinely-proven-safe
   assertion uses a scoped `eslint-disable` + one-line rationale.
10. **No `any` — including one you didn't write.** `strict` only bans an `any` you
    *type out*; it says nothing about one that leaks IN from an untyped boundary
    (`JSON.parse`, a `.catch(err => …)` param, a lib generic that defaults to `any`).
    Once one lands, everything derived from it is unchecked and `tsc` stays green.
    *(lint: `no-explicit-any` + the `no-unsafe-*` family — argument/assignment/call/
    member-access/return.)* The fix is `unknown` + a zod `safeParse` (rule 4), never
    a cast. Test files are exempt from `no-unsafe-*` only (mock generics are `any`
    at the source). Companion: `no-unnecessary-type-assertion` — a cast the types
    already prove is dead weight, and it hides the day the cast starts *lying*.
11. **A shape that crosses the wire has ONE declaration.** A client component must
    never hand-retype a server type; derive it (`z.infer`, `Pick`, `Omit`) or import
    it — `import type` is fully erased, so importing a server module's *type* into a
    client file is always safe. Zod schemas are pure and client-safe, so the schema
    is the natural shared half when the server module itself can't be bundled
    (`lib/validators.ts` is that seam). Two hand-maintained copies of one payload
    always drift: the usage-log row and its schema had silently diverged by five
    fields, so zod was stripping data the server really sent.

12. **Long-lived work in a client component is cancelled on unmount.** An
    `AbortController`, `setInterval`, `addEventListener`, observer, or a timer held
    in a `useRef` must be torn down by an effect that RETURNS a destructor
    (`useEffect(() => () => ctrl.abort(), [])`, as in `generate-wand.tsx`).
    Cancelling on the next keystroke is not the same thing: the leak is the request
    that outlives the component and resolves `setState` into an unmounted tree.
    *(guard: `npm run test:client-cleanup`.)*
13. **A failed load is its own state, never the empty/negative one** — the client
    half of rule 7. "Couldn't reach the server" must not render as "not
    available"/"none found", and it must not disable the only way forward: a
    mandatory step whose check is unreachable has to stay submittable (the server
    re-validates anyway). See `Status` in `src/app/onboarding/handle-form.tsx`.
    A failed ACTION is shown inline next to its control, which stays the retry
    (a failed confirm keeps its `ConfirmDialog` open with the reason) — never
    `alert()`, and a question is `ui/confirm-dialog`, never `confirm()`: on a
    phone both are a grey system box titled with the site's address.
    *(lint: `no-alert`.)*
14. **A new query is EXPLAINed at realistic scale before it ships.**
    `npm run db:explain -- --table <t> --rows 200000 --nulls <frac> --sql '…{{t}}…'`
    clones the real table's indexes into a temp table and gives a Seq-Scan verdict.
    The dev database has a few dozen rows and seq-scans everything, so a plan taken
    against it proves nothing. This is also the only way to catch that a functional
    index (`ON lower(col)`) is silently missed by a query comparing the bare column.
15. **Run a new query once, don't just typecheck it.** `tsc` cannot see that
    `= ANY(${arr}::text[])` compiles to invalid SQL (drizzle expands a JS array in a
    `sql` template into n placeholders). Raw-SQL fragments are only verified by
    execution.

16. **No named HTML entities in JSX text** — `&rsquo;`, `&apos;`, `&ldquo;`… Next/SWC
    drops the LEADING whitespace of any JSX text node that contains one
    (`{name} in the Studio&rsquo;s` rendered "Vossin the"), and uncommon ones
    (`&hairsp;`) render literally. tsc, eslint and vitest (esbuild) all pass; only
    the real build shows it. Use the real character (`’ “ ” … —`), `{">"}` or a
    bare `&`. *(guard: `npm run test:jsx-entities`, in `test:guards`.)*

17. **Viewport z-index and Escape have ONE owner each.** A portal dialog's
    z-index is a token from the stacking ladder in `globals.css` (`z-shell` <
    `z-overlay` < `z-dialog` < `z-consent`), never a bare `z-50`: every portal
    dialog was `z-50` under a `z-60` route overlay, so Remix/Report opened
    UNDER the sheet. Escape/Tab/scroll-lock go through `lib/hooks/dialog-stack`
    (the three dialog hooks register; the topmost layer acts) — never a new
    `document` keydown listener, which is how one Escape used to close a nested
    dialog AND the overlay. The UI primitives are **Base UI** (`@base-ui/react`,
    shadcn's `base-*` style — Radix was removed 2026-10-04) and follow the same
    rule: a bottom sheet is `ui/drawer` (swipe-down to dismiss; mounted
    NON-modal with Base UI's Escape cancelled, so the caller's dialog-stack
    layer stays the owner), and `ui/dropdown-menu` / `ui/popover` register a
    no-op layer while open so their Escape never also closes the dialog
    beneath. Never mount a second modal focus trap. *(guard: `npm run
    test:z-layers`, in `test:guards`; `dialog-stack.test.tsx`.)*

18. **A thumbnail row's NON-thumb cells have ONE declaration, and a picker row
    has ONE order.** Six surfaces show generated-image thumbs (chat filmstrip,
    studio library strip, character library, portrait rail, cast Ready card,
    sidebar "YOUR LATEST"). Their LAYOUT differs on purpose — fixed quarters,
    `flex-1`, a scroll track, a wrapping row, a two-column grid — so there is
    deliberately **no shared strip component** (it would need six booleans). What
    is shared is the two non-thumb cells, `PendingImageTile` (the dashed
    arriving tile; `waiting` stops its spinner when a job is PARKED, because a
    tile spinning through a rate-limit window lies exactly like the word
    "rendering") and `OverflowTile` (the dashed, EMPTY `+N` door — never a thumb
    under a scrim, which still reads as "an image"), both declared only in
    `components/images/image-states.tsx`. And the reading order:
    **`[action] → pending → thumbs → +N`**, with `+N` in the terminator seat. A
    TRANSCRIPT row (the studio thread) is not a picker — it appends
    chronologically and correctly trails its pending tiles. All of this was
    already prose in source comments and drifted anyway: `+N` emitted before the
    placeholders put the door mid-row, the filmstrip shipped the scrim an owner
    call had rejected on another strip, and five modules hand-rolled a pending
    tile — one of them 364 lines under the shared component's own export.
    *(guard: `npm run test:image-strips`, in `test:guards`.)*

19. **A standard page opens with `<Page>` and titles itself with `<PageTitle>`**
    (`src/components/page.tsx`) — never a hand-written
    `<main className="container mx-auto … py-10">` or title classes. The shell
    owns the side gutters, the width tier and the vertical padding WITH its
    phone step (24px on a phone, 40px from `sm`). 41 pages each spelled their
    own and drifted to three paddings, none with a phone step, so a phone got
    desktop air under a 56px header. Art-directed public detail pages and
    Discover are the exception (own widths/clearances). The width tokens in
    `globals.css` are plain `rem` ceilings — a `vw` term there trims a phone
    page on top of the gutter. *(guard: `page.test.ts`.)*

20. **Every JS reader/writer/forwarder of chat text branches on `isPrivateChat`**
    (`lib/chat/private-chat.ts`) — traces, summaries, embeddings, extraction, previews,
    search, export, admin views, publishing, image prompts, logs, emails. Code that holds only
    a chat id uses `memory/private-guard.ts`; SQL masks read the column in the two list
    queries (`chat-list-page.ts`, `admin-chat-list.ts`) and nowhere new. A sink that forgets
    writes a private chat's text somewhere readable, and `tsc` cannot see it. A new
    sink also gets a canary in `npm run test:private-chat-leak` and a row in the sink table of
    `docs/architecture/private-chats.md` §5.

21. **The server never receives, derives or holds a passphrase, recovery key or key, never
    imports the client crypto, never decrypts `enc:v2:`.** A private chat's text columns
    (message, swipe, title, note) hold an envelope or nothing — refused by the route (400
    `plaintext_refused`) AND by the store (`PlaintextRefused`), because a route-only check is
    skipped by the next caller. Wire schemas name no secret (the wrapped forms and proofs are
    fine). *(guard: `npm run test:private-crypto-guard`, in `test:guards`.)*

22. **A private turn composes from the request and persists nothing; its failures leak no
    text.** Traces are redacted in ONE place (`traceGeneration`, whose `private` arg is
    required); chat-path error logs go through `errForLog`; provider error bodies are
    never logged or reported for a private turn (Sentry attached POST bodies and pg row
    values to events until 2026-11-12 — now scrubbed at the source for everyone). A managed
    private turn is pinned per request to strict zero-retention hosts
    (`inference/private-inference.ts`: `only`, not just `zdr: true`) and **fails closed** when
    the roster is unknown or empty; `servedHost` is the truth, so a new model/host/key is
    checked on a real private turn per environment (`docs/architecture/private-chats.md` §6).

23. **`hardDeleteChat` is a destructive door:** `assertNotHeld` first (and again INSIDE its
    transaction), listed in `DOORS` (`legal-hold.test.ts`), used for every full chat delete
    (Make private) — never a raw `DELETE FROM chat`, which misses
    `vector_memory`/`chat_archive`/`chat_deleted`. The unpublish tombstone, prompt blanking and
    delete are ONE transaction, and a Make-private finalize deletes only if the chat's
    `version` still equals the `originalVersion` the browser copied (`ChatChangedError` → 409
    `copy_mismatch`, nothing written): the original is the user's only copy until that
    commits, so a read-then-delete across requests would destroy a message added in between.
    `nativeInsert` (`memory/vector-store.ts`) is the ONE `vector_memory` insert and is guarded
    on the chat existing and not being private (row-locked `EXISTS`); `vector_memory` has no
    FK, so an unguarded embed racing a delete re-creates the deleted chat's text forever.
    *(guards: `chats.hard-delete.test.ts`, `npm run test:make-private`.)*

24. **The Privacy pass has ONE entitlement predicate and ONE money path.**
    `privateChatsEntitled` (`privacy/entitlement.ts`) answers every gate; a Premium tier joins
    there, never as a second check at a call site. It is bought only through
    `withPaidOnlyDebit` (paid balance — never promo/welcome credit; the debit and the row it
    buys commit together). "Paid" counts every promo grant with money left, expired or not.
    Price, period, grace and retry live in `privacy/pass-config.ts` (drift test fails on a bare
    literal). A lapsed pass is enforced in the routes and store, never only in the UI. A
    deleted or banned account is never renewed (`auto_renew` off + the sweep's guard). *(guards: `pass-config.test.ts`, `npm run test:privacy-pass`.)*

25. **Emails about private chats or the pass carry no chat text, title or character name** —
    the template's parameters make it impossible (`email/templates.ts` `privacyPassEmail`);
    a new one takes only what a receipt needs. The low-balance email omits the character on a
    private turn.

26. **Paid characters have ONE access predicate, ONE price function, ONE price writer and ONE
    money path.** `canUseCharacter` (`community/character-unlocks.ts`) answers every door that
    hands out a usable copy of a public character (clone, remix, fork) and the character page's
    preview; a new door calls it before writing anything and answers 402 `character_locked`
    (`characterLockedResponse`). What something costs is `effectivePrice`
    (`community/character-pricing.ts`) — never the columns. The price and sale columns are
    written only by `setCharacterPrice` (plus a new publication's birth price), which owns the
    ladder, the free → paid conditions, the 30-day sale rule and the audit row. An unlock is
    bought only through `unlockCharacter` → `withPaidOnlyDebit` (never promo or welcome credit),
    and undone only through `reverseUnlock`. A lineage copied from a paid character is stamped
    (`unlock_id`) and never publishable (`paid_source`). Who may price is `mayPriceCharacters` —
    the one seam a marketplace widens. A locked viewer's render carries no definition text beyond
    the ≤240-character teaser. Docs: `docs/features/paid-characters.md`. *(guards:
    `character-pricing.test.ts`, `npm run test:character-unlock`.)*

Full rationale + the enforcement/prevention analysis:
`docs/archive/code-quality/code-fragility-audit.md`.

**Automated enforcement.** `npm run test:guards` runs the fast static guards
(`test:route-guard`, `test:client-cleanup`, `test:migration-checksums`, and
`test:visual-crawl-guard` — a new `src/app` page needs a visual-crawl row or an
exclusion in `tests/visual/crawl.urls.ts`). Two Claude
Code hooks in `.claude/settings.json` make them unskippable: a `PostToolUse` hook
typechecks after every TS edit (async — no added latency, only interrupts on
failure), and a `Stop` hook runs `lint` + the guards before work is handed back,
skipping instantly when nothing under `src/`, `scripts/`, `migrations/`, `tests/`
or a root config is uncommitted. Scripts live in
`scripts/hooks/`; disable temporarily with `/hooks`.

---

## Security & auth — non-negotiable (read before adding any route or page)

The auth and two-factor gates are correct centrally, but a **new feature that
ignores these rules opens a hole**. Full detail + rationale:
`docs/architecture/auth.md` §12. The rules:

1. **Identity comes only from the verified session.** Never read `userId` from a
   request body, query param, or path. Use the helpers in
   `src/lib/auth/current-user.ts`.

2. **Every API handler is wrapped in `withUser` or `withAdmin`** — never a bare
   `GET/POST`, never a hand-rolled session check:
   ```ts
   export const POST = withUser(async (req, ctx, userId) => { ... });   // any signed-in user
   export const GET  = withAdmin(async (req, ctx, userId) => { ... });  // admin + 2FA-enrolled
   ```

3. **Every protected page calls `requireUserId()` / `requireAdmin()`** at the top.

4. **Admin surfaces use `requireAdmin` / `withAdmin` ONLY.** Do not check
   `role === "admin"` by hand — those helpers are also where **2FA enforcement**
   lives, so a hand-rolled check silently skips the 2FA gate. (2FA is optional for
   users, **required for admins**.) If you MUST branch on admin inside a
   `withUser`/`getSession` route (e.g. an admin-only setting on an otherwise
   user-facing endpoint), use **`isActiveAdmin(user)`** (admin AND 2FA-satisfied),
   never a raw `role === "admin"` — the raw check lets an un-enrolled admin keep
   admin powers. (This was a real gap: an un-enrolled admin could write instance
   settings incl. `commissionPercent` via `PUT /api/settings`.)

5. **Making a route public is a deliberate edit to `src/proxy.ts`** (`PUBLIC_PATHS`
   / `isPublic`), with a comment. That file is the single allowlist. A public
   route must do its own verification (signature, etc.).

6. **Validate every request body with zod** via `readJsonBody`. Wrappers gate
   *who*; zod gates *what*. **An uploaded image goes through
   `readValidatedImage`** (`src/lib/image-validation.ts`) and the route stores
   its `.bytes` — never the File. It decodes and RE-ENCODES the upload, which is
   the only thing that keeps a polyglot (PNG header + appended script) and
   EXIF/GPS out of bytes we serve from our own origin; a magic-byte check alone
   does not. The one exception is built in (bytes this user generated on Char
   stay verbatim, so the §10.2 provenance hash survives — matched by sha256 of
   the upload, which is a master's key for everything delivered since the
   2026-10-27 WebP cutover; a master re-encoded IN PLACE that day kept its old
   key, so an EXISTING image becomes an avatar through `POST
   /api/images/[id]/avatar`, which copies under the row's hash — **a key is
   never recomputed from stored bytes**, see `community.md` §3.3). The same call runs the
   **CSAM hash screen** (`lib/images/csam-screen.ts`, L19) on the bytes it
   returns — a match is sealed in `upload_quarantine` and reported, never
   stored or served — so a new upload route that stores bytes WITHOUT it is the
   hole. The card-import path is the one other door. *(guard: `npm run
   test:upload-seam`, in `test:guards`.)*

7. **To change who must use 2FA**, edit the single predicate `twoFactorRequired()`
   in `src/lib/auth/current-user.ts` — and add the same enrollment check to
   `requireUserId`/`withUser` if the new cohort isn't admins. (Planned: privacy-
   bundle users will be required — see `docs/architecture/auth.md` §11.)

8. **After touching auth/2FA, run `npm run test:2fa`** and, for tenancy, the
   store suites that assert cross-user isolation (`npm run test:secrets`,
   `test:character-store`, `test:chat-export`, `test:characters-native`). Rules
   2 and 4 are also enforced statically
   by **`npm run test:route-guard`** (every admin route must use `withAdmin`;
   every API route must reference an auth check or be explicitly allowlisted) —
   if you add a route, this is what catches a missing guard.

9. **Never redirect to user-supplied input directly.** Any `?next=` / return URL
   goes through `safeNextPath()` (blocks `//host`, backslash-normalized `/\host`,
   and control-char strip bypasses). Unit-tested in `safe-redirect.test.ts`.

10. **Internal LLM tasks (the screens) never resolve through user task-bindings
    or BYOK** — "generation may be BYOK; judgment never." The `userSelectable`/
    `byok` flags in `src/lib/prompts/tasks.ts` are CODE-ONLY policy (they decide
    whether `runTask` skips the wallet — never admin/DB-editable), and every
    resolution path goes through `lib/prompts/task-binding.ts` (binding API,
    runTask, creator deal). A BYOK task run writes ZERO wallet rows; queued jobs
    freeze their resolved model + price at enqueue. Docs:
    `docs/architecture/prompts.md` §Task→model bindings. Suites:
    `test:task-exec` (bindings/BYOK/isolation), `task-model-pins.test.ts`
    (flag snapshot).
    **A safety classifier that runs on the USER'S connection is this rule
    broken** — and it hides, because the managed cohort's `source: "char"` is a
    routing placeholder: it builds a keyless client, 401s, and a fail-open catch
    reads that as "allowed". That was card import for months (audit F1). The
    three screens — `image_screen`, `publish_screen`, `card_screen` — all resolve
    the active prompt row's pin on the PLATFORM credential and are
    `cogsClass: "platform"`. Fail-open, where a screen has one at all, must
    distinguish "the provider is down" from "our gate is misconfigured"
    (`isInfraFailure` in `characters/card-moderation.ts`); a rejected credential
    is the second, never the first. Suite: `test:card-moderation`.

11. **Any URL the server fetches on a user's behalf goes through `src/lib/ssrf.ts`** —
    import-by-URL (`safeFetch`) AND the BYOK connection fields (`reverseProxy`,
    `customUrl`, `azureBaseUrl`; ONE list in `lib/connection/byok-urls.ts`), vetted
    on save (400) and again at the inference seam before every non-managed call.
    `managed: true` is the only exemption (operator-configured catalog credential).
    BYOK was exempt wholesale until 2026-10-07 and any user could stream
    Postgres/GlitchTip/cloud-metadata back through the chat. Local Ollama in dev:
    `CHAR_ALLOW_PRIVATE_BYOK=1`, which `check:env` refuses in staging/prod.
    Open follow-up (DNS-rebinding TOCTOU, resolve-then-pin):
    `docs/roadmap/engineering/ssrf-request-filtering-agent-migration.md`.

12. **Private (zero-access) chats and the Privacy pass:** `docs/architecture/private-chats.md`
    is the contract (promise and its limits, sink table, "when you add…" checklist) and
    `docs/features/privacy-pass.md` the pass. Do not claim more than the promise: plaintext
    exists in server memory and at the model host during a reply, metadata is visible, BYOK
    turns have no zero-retention guarantee. Disabling 2FA is refused while an account holds a
    pass or a private chat (`twoFactorLockedByPrivate`; `twoFactorRequired()` itself is
    unchanged). After touching any of it run `npm run test:private-crypto-guard`,
    `test:private-chat-leak`, `test:privacy-pass`, `test:make-private`.

> ### ⚠️ The route-group gating trap (caused a real access-control bug)
> **Gates are bound to LAYOUTS / route groups, not to "being authenticated" — a
> page placed outside a gated group inherits NO gate.** The onboarding gate had
> this hole in three routes at once (`/`, `/chat`, `/start`). There is no single
> choke point for pages; the 18+ lockout (`isMinor` → `/eighteen-plus`, checked
> FIRST) and the onboarding gate (`needsOnboarding` → `/onboarding`) are enforced
> in FIVE places: `(app)/layout.tsx`, `(public)/layout.tsx`, `chats/layout.tsx`, `images/layout.tsx`,
> and `start/[id]/page.tsx`. APIs enforce the 18+ lockout centrally
> (`withUser`/`withAdmin` → 403 `age_restricted`). Therefore:
> - **Adding a new route group or top-level route is the dangerous moment.**
>   Explicitly decide which gates apply (auth? 18+/onboarding? admin? consent-
>   modal exemption?) and wire them.
> - **The app SHELL has the same multi-places problem as the gates.** `AppNav` is
>   the shell (sidebar + mobile chrome wrapped around the page body) and is
>   mounted in **NINE** places, all through ONE definition —
>   `src/components/app-shell.tsx`, which exports `AppShell` (full) and
>   `RailShell` (= `AppShell variant="rail"`): `(app)/layout.tsx`, `PublicShell`
>   (`src/components/public-shell.tsx` — the named door every public page uses;
>   since 2026-08-26 it just mounts `AppShell`, which renders the full sidebar
>   signed-in or the GUEST sidebar logged-out (public destinations plain, the
>   signed-in feature pages under a "WITH A FREE ACCOUNT" header, auth CTAs;
>   account plumbing and authed hooks off — `guest` prop on `AppNav`);
>   Discover (`/`), `/u/[handle]`, `/c`, `/s`, `/p`, `/i`, `/t` and the app-wide
>   404 `src/app/not-found.tsx` all mount it), `chats/(index)/layout.tsx`
>   (the full shell for `/chats` + `/chats/import`), `images/(index)/layout.tsx`
>   (My images) and `studio/(index)/layout.tsx` (the studio home, a tab-bar
>   destination) — all via `AppShell` — then the rail mounts: `chats/[id]/layout.tsx`
>   (forced `variant="rail"`: 64px icon rail, no mobile chrome — chat's art
>   header owns the mobile viewport), `images/[ref]/layout.tsx` (the private image
>   viewer), `studio/[characterRef]/layout.tsx` (studio sessions), and the
>   signed-in image lightbox `(public)/i/[id]/page.tsx` — the chat room, both
>   viewers, the studio session and the lightbox
>   share the ONE `RailShell` in `src/components/app-shell.tsx`. Same for
>   `AppThemeShell` — and `src/components/app-shell-mounts.test.ts` enforces it:
>   `app-shell.tsx` is the only module allowed to import `AppNav`/`AppThemeShell`.
>   A shell change made in only one place makes the others silently diverge. See
>   `docs/architecture/app-shell-and-navigation.md`.
> - **`/chats` is the worked example of splitting gates from shells.** Its rooms
>   need a different shell from its index, and a route group binds ONE shell to
>   ONE gate — so `chats/layout.tsx` carries the gates for the whole tree and the
>   two child layouts carry only the shell. Copy that shape rather than
>   duplicating gates the way `/chat` vs `/chats` used to.
> - **Enforce gates in a LAYOUT, not a page** — `redirect()` from a layout is a
>   clean 307; from a `force-dynamic` page it degrades to a 1-second `<meta refresh>`.
> - **`proxy.ts` only checks session-cookie PRESENCE** (not validity, not
>   onboarding), and `PUBLIC_PATHS` bypass it entirely — a proxy-public route must
>   self-gate (see `/start`).
> - **Verify with runtime probes across user states** (logged-out / authed-not-
>   onboarded / stored-minor / onboarded / admin / admin-without-2FA), never by
>   reading code alone.
> Full architecture + the gate matrix + the 18+ platform invariant (birthdate
> write-path validators, immutability hook, consent modal): `docs/architecture/auth.md` §13.

---

> ### ⚠️ What reaches the model is measured, not reasoned about (2026-09-05)
> Four failures shipped past typecheck, lint, 900+ tests, `check:catalog` and the
> margin sweep, and each was visible within 16 paired samples on the real model:
> a `[Continuity]` block appended AFTER the user's turn made DeepSeek V4 Pro
> return an empty completion on ⅓ of turns; a host pin was dead at the OpenRouter
> ACCOUNT level (guardrail) so 100% of traffic ran on the slowest host under the
> margin floor; a "thinking room" multiplier assumed reasoning scales with reply
> length (it doesn't) and cut replies to 43 tokens; the two fastest hosts by a
> 10-token probe regurgitated prompt boilerplate on the real prompt. Therefore:
> - **Anything that changes what is sent to the model** — a block appended after
>   the user's newest message, a routing pin (`providerPrefs`), a token/reasoning
>   heuristic, a prompt-template edit — **runs `npm run prompt:ab` on the real
>   composed prompt before merge** (bars: empties ≤ 1/16, instruction leaks 0,
>   no rise in `length`). Method + the three failure classes:
>   `docs/archive/benchmarks/deepseek-v4-pro-provider-survey-2026-09-05.md`.
> - **Managed turns are cost-plus** (provider
>   cost × `MARGIN_TARGET`, clamped at `PRICE_CEILING_FACTOR` × the estimate —
>   `src/lib/billing/cost-plus.ts` is the ONE seam every charge/hold site calls;
>   never `quoteFromTokensPriceMicro` a managed charge directly).
> - **Pinning or re-pinning a host follows `docs/operations/provider-selection.md`** —
>   two hosts that both pass the gates, cost off the worst pinned host, an adult
>   replay with zero `content_filter`, `npm run provider:survey` first.
> - **`servedHost` on the settle ledger is the only truth about who serves.**
>   `check:catalog` cannot see an account guardrail or a host that drifted;
>   a pin can be silently dead while every static check passes.
> - **Keep the model's behaviour visible through every layer we add:**
>   `finish_reason`, `reasoningTokens`, `servedHost`, `attempts` land on every
>   `chat_reply` trace. A new seam must not drop them.
> - A prompt must **end on the user's turn** (`pushTail()` in `prompt-composer.ts`).
>   A reasoning model's thinking is NOT boundable through OpenRouter
>   (`reasoning.max_tokens` and `effort` measured inert on DeepSeek V4 Pro) — the
>   only lever is off/on. Chat turns on `char-deep-0813` run with reasoning OFF
>   (catalog `reasoningInChat: false` → `forChatTurn()` in `char-catalog.ts`);
>   never widen `max_tokens` "for thinking room" and call it a fix.

## Where code lives in `src/lib`

`src/lib` is organized **by domain folder**, not as a flat dump — a new module goes
in the folder that owns its concern, imported by its **exact path** (`@/lib/chat/chats`,
`@/lib/memory/summariser`). Do **not** add per-domain barrels; the only `index.ts`
barrels are the pre-existing `inference/` and `entity-extraction/` ones. The domains:
`auth` · `billing` · `connection` · `inference` · `prompts` · `chat` · `chat-import` ·
`memory` (summarisation, vector store, entity/memory jobs) · `entity-extraction` ·
`characters` (cards, store, trust, moderation, public library, card import) ·
`lorebooks` · `personas` · `settings` · `analytics` · `discover` · `discord` ·
`studio` (the chat-driven image studio — sessions/turns, the server-only prompt
seam, the zero-balance queue; `docs/architecture/studio.md`) ·
`email` · `crypto` · `db` · `hooks` · `images` (generated-image bytes in R2,
the `/img/[hash]` serving contract, the provenance gate, and the §10.3 crossover
that COPIES a picked image's bytes into the avatar store — never a pointer) · `community` (the public/social layer —
handles, profiles + the §10.2 profile avatar + bios, persona publishing + the
fail-closed `publish_screen`, the shared social tables (reactions, content
reports + the 24 h-SLA admin email), `targets.ts` (the ONE "is this a live
public thing?" resolver every polymorphic social write goes through), character
publishing (the ONE publish core both the user and admin doors run through —
and note the ONE "is this card any published version of a live character"
predicate, `publishedCharacterForCard()`, lives beside the catalog in
`characters/published-catalog.ts` and is shared by the chat-publish gate, its UX
twin, and the public-avatar gate), image publishing (`published-images.ts` — the
`/i` gallery + image-page reads plus the ONE "which public character does this
image land on" resolver, and the tombstone that purges the CDN and drops the R2 object only
when nothing references it), the browse surfaces (`gallery.ts` — the global feed
plus the `CHAR_GALLERY` launch gate and its 24-image nav threshold; `tags.ts` —
PURE and client-safe, because a tag has no table and `tagKey()` is the ONE
normalizer three call sites used to each own), removal (`removal.ts` — the §5
cascade matrix lives THERE and nowhere else: every removal kind — author
delete, moderation remove, account deletion, ban — executes through its
executors, with auto-flagging/audit/notification as moderation-only extras;
per-table `liveOnly()` helpers are the liveness predicate every list read
imports), public ids/urls, and the shared
unions + zod schemas every later community slice extends; see
`docs/architecture/community.md`).

**The root is reserved for genuinely cross-cutting, domain-agnostic primitives** —
`utils`, `validation`, `validators`, `env-flags`, `now`, `relative-time`, `user-paths`,
`client-ip`, `api-client`, `report-error`, `sentry-scrub`, `text-limits`, `ssrf`,
`rate-limit`, `image-validation`, `short-id` (the §7.1 humane-id generator, used by
both published_* PKs and the private short_id URL aliases), `url-params` (the ONE
query-string serializer — `buildSearchParams`/`queryString`/`withParam`; every
canonical 308 and filter chip is built from it, see
`docs/architecture/ui-url-inventory.md` §11), `app-urls` (the private PAGE
URL builders — `chatUrl`/`characterEditorUrl`/… — the twin of `community/urls.ts`;
hand-built `/chats/…`-style paths fail `test:community-urls`; see
`docs/features/humane-urls.md`), `api-urls` (the same rule for `/api/…`: every
API path in `src/` is spelled there exactly once, and a hand-built one fails the
same guard — see `docs/architecture/url-inventory.md` §10 A12). If a new file belongs to a domain, put it in that
folder; only add to the root when it is truly used across domains with no domain home.
Intra-`lib` imports use the `@/lib/...` alias (never `../sibling`), so a file moves
without touching its own import lines.

## Database & migrations

- App tables are Drizzle-managed (`migrations/`, applied at boot). To add one, see
  `docs/operations/db-migrations.md`.
- **Better Auth owns its own tables** (`user`, `session`, `account`,
  `verification`, `rateLimit`, `twoFactor`). They are created by
  `@better-auth/cli migrate`, not Drizzle — run `npm run db:setup` (auth migrate
  then Drizzle). Do **not** hand-write a Drizzle migration for an auth/plugin
  table; add the plugin to `src/lib/auth/auth.ts` and re-run `db:setup`.

## Deployment & observability

- **Deploying?** `docs/operations/deployment.md` — its **§0 "Agent runbook"** is
  the executable read-and-deploy path (migrate before boot, gated `./scripts/deploy.sh`,
  smoke).
- **CI/CD (deployment.md §0b + docs/archive/cicd/cicd-devops-proposal.md):** push to
  `staging` auto-deploys to staging via the self-hosted runner; prod deploys are
  MANUAL only (`deploy-prod.yml` dispatch or on-host `deploy.sh`). Real env
  files live SOPS/age-encrypted in git (`.env.production.enc`/`.env.staging.enc`
  — edit with `npm run env:edit -- <file>`, never commit plaintext), and so does
  the managed model + image catalogs (`data/{char,image}-models.<env>.enc.yaml`,
  secrets-only cipher — edit with `npm run catalog:edit -- <file>`; `deploy.sh`
  decrypts, validates, and syncs them into the `char-data` volume — no host-side
  copy — and FORCE-re-imports the char catalog into Postgres, so git is its
  source of truth and `/admin/models` edits last only until the next deploy;
  locally, `npm run catalog:local` seeds the dev DB from the staging file,
  keeping the local key). `deploy.sh`
  takes an unconditional pre-migration backup (no skip flag) and ENV+SHA-tags
  images (`char-app:<env>-<sha>`, `:<env>-previous` = rollback — the `<env>` half
  matters because staging and prod share one docker daemon and `NEXT_PUBLIC_*`
  is baked in at build time). `npm run ci:local` predicts
  CI before pushing; the DB suite list is single-sourced in
  `scripts/ci-db-suites.mjs` (never copy it into YAML). Nothing PR-triggered may
  ever run on the self-hosted runner. Keep §0 + `.env.production.example` accurate when a feature adds env vars,
  build args, services, or steps. Every `NEXT_PUBLIC_*` must be wired Dockerfile
  ARG + compose build arg or it's silently empty in prod; run `npm run check:env`.
- **Private chats are gated by `CHAR_PRIVATE_CHATS`** (ships OFF; unset = no new private
  chats/purchases and existing private chats go read-only) and the pass sweep cadence is
  `CHAR_PRIVACY_PASS_INTERVAL_MS` (compose default hourly; `0` = nothing renews and no mail
  is sent, but passes still go to grace and lapse — state is derived from the clock;
  `check:env` warns). Post-deploy, read `servedHost` on a real private turn's ledger row in
  each environment (`docs/operations/deployment.md`).
- **Payment methods are switched by `CHAR_PAYMENT_RAILS`** (mandatory in every
  deploy env file; `check:env` + compose `:?`). Keys alone no longer activate a
  rail — active = listed AND keyed (`activeProviderIds()`). The switch gates only
  NEW checkouts and the buttons; webhooks/reconcile/refunds key off
  `configured()` so switching off never strands an in-flight payment. A new
  rail also joins `RAIL_KEYS` in `check-env.mjs` (drift-guarded).
- **Uploads have a PLATFORM body ceiling, not just your route's cap.** Because we have
  middleware (`src/proxy.ts`), Next buffers each request body up to
  `experimental.proxyClientMaxBodySize` (`next.config.mjs`) and **TRUNCATES past it** —
  the default 10 MB silently broke chat import, and still caps the 25 MB
  `/api/import/upload` advertises. A route cap above this value is a cap you cannot
  honour: size yours under it (see `src/lib/chat-import/limits.ts`), and raise the
  config deliberately — it bounds how much any POST can make us buffer.
  **The key is `experimental.*`, not root** (and was renamed from
  `middlewareClientMaxBodySize` in Next 16): a root-level key is dropped with only a
  startup warning, silently restoring the 10 MB truncating default. That regression
  shipped once. `npm run test:body-ceiling` (in `test:guards`) now fails on both
  halves — value drift against `MAX_REQUEST_BODY_CONFIG`, and a key Next would drop
  (validated against **Next's own config schema**, so a future rename trips it too).
- **Analytics/replay (18+ masking invariant):** PostHog autocapture + masked
  session replay are on (`docs/features/behavior-tracking.md`). Any NEW surface
  rendering chat/persona/prompt text or generated images gets `ph-no-capture`
  on its container — and note that `createPortal` ESCAPES a parent's block, and
  rrweb masks text but never attributes (no user content in `aria-label`/`alt`
  on unblocked elements). Long-running flows: emit `job_*` via
  `emitJobEvent` (`lib/analytics/job-lifecycle.ts`) and set/clear the client
  `activity` super-property (`setActivity`); event props stay metadata-only.
- **Errors/observability:** report failures via `src/lib/report-error.ts`
  (Sentry → self-hosted GlitchTip); never leak raw provider/ST errors to the
  client — classify with `src/lib/upstream-error.ts`, scrub with
  `src/lib/sentry-scrub.ts`. New integrations document their config in
  `.env.production.example` + deployment §8. **`SENTRY_DSN` is boot-REQUIRED in
  every environment, dev included** (`src/lib/observability-gate.ts` refuses to
  start on a missing/invalid/unreachable backend; `check:env` +
  `check:glitchtip` block deploys first). The only opt-out is the explicit
  `CHAR_ALLOW_NO_OBSERVABILITY=1` (CI runners set it) — a suite that boots a
  server either inherits `.env.local`'s DSN or sets that flag.

## Dev server etiquette

Leave a running `next dev` alone. For tests/verification that need a server, boot
a separate one on another port with an isolated `NEXT_DIST_DIR` (the test scripts
do this), and never run `next build` against the live `.next`.

**Local Langfuse (derived trace platform, iteration 6).** The prompt-management trace
sink runs as a local self-hosted Langfuse stack: `npm run langfuse:up` / `:down` /
`:logs` (compose `docker-compose.langfuse.yml`, web on `http://localhost:3100`, secrets
in gitignored `.env.langfuse.local`). It must be **up** or `test:langfuse` silently
skips. Full runbook — env setup, ports, troubleshooting: **`docs/operations/langfuse-local-dev.md`**.
Container runtime is **Colima** (`colima start`; 8 GB RAM floor). The unrelated
`~/typescript/langfuse/` directory is a **different project** — never start/stop/touch it.

## Tests

`npm test` (vitest) plus focused suites: `npm run test:2fa` (two-factor security),
`npm run test:route-guard` (static: every admin route uses `withAdmin`, every API
route is auth-guarded or allowlisted), `npm run test:e2e:smoke` (storage
round-trip), `npm run test:billing`, and the many `test:*` scripts in
`package.json`. Verify type safety with **`npm run typecheck`** and `npm run lint`.

**Private chats / Privacy pass suites** (booted, own server + DB; never in parallel):
`npm run test:private-chat-leak` (canary absent from every column, dump, log, trace;
recoverable only with the key), `test:privacy-pass` (purchase/renewal/grace/lapse/clawback and
the lapse gate over HTTP), `test:make-private` (copy → verify → hard-delete, copy-out, publish a
copy). Static: `test:private-crypto-guard` (in `test:guards`).

**UI changes also need `npm run test:visual`** — the visual-regression gate
(screenshots every page/state at five viewports in four auth states against
committed baselines; `npm run seed:visual` seeds the fixture accounts it
reads from `.visual/fixtures.json`). Docs: `docs/testing/visual-regression.md`
(the contract), `docs/testing/visual-triage.md` (the fix list) and
`docs/testing/device-checklist.md` (the real-device pass for what emulation
can't see — run before a release).

**`scripts/**/*.ts` is checked exactly like `src/`.** `npm run typecheck` runs
BOTH projects (`tsconfig.json` + `tsconfig.scripts.json`) and is the single
command CI, `ci:local`, and the post-edit hook all call — never `npx tsc
--noEmit` alone, which silently skips ~90 suite/ops files. The type-aware lint
block covers `scripts/**/*.ts` too. This closed a real hole: `scripts/` sat
outside both nets, so a suite asserting cross-user isolation could type-drift
against the very store it tests and stay green (it had — `getLedger(user, 200)`
was passing a number where the API takes `{ limit }`, so "every debit" assertions
only ever inspected the default 50 rows). Two carve-outs, mirroring the one for
`src/**/*.test.ts`: the `no-unsafe-*` family is off (`await res.json()` is `any`
at the source in an HTTP probe), and `no-non-null-assertion` is off (in a suite a
bad `!` throws inside the run that was asserting it — noisy, not silent).
`no-explicit-any` and `no-unnecessary-type-assertion` still apply.

**A DB-backed suite never hand-rolls its cleanup.** Teardown calls
`wipeTestFootprint()` from `scripts/lib/test-cleanup.mjs` (the ONE delete list —
a new user-keyed table gets added there, nowhere else), and
`npm run test:db-residue` — wired as the last step of both CI suite lists —
fails when any suite leaves rows referencing a user that is neither alive nor
product-tombstoned. See `docs/operations/test-db-hygiene.md`.

**Stripe testing:** use only named test tokens (`tok_…`/`pm_card_…` from
docs.stripe.com/testing) — never post a raw card number to the API, even a test
one (blocked + emails the account owner an advisory). Live-fire webhook recipe
(CLI `listen`/`trigger`, EFW via `tok_createIssuerFraudRecord`):
`docs/architecture/billing-reserve-and-reasoning.md` §7.

## Git / committing

When asked to commit ("commit", "commit this", "commit the changes", "smart
commit", etc.), **use the `git-committer` agent** (the Agent tool with
`subagent_type: "git-committer"`) — do not run `git commit` directly. It reviews
the working tree, groups related changes into small atomic commits, and writes
Conventional Commits messages. Commit only when the user asks; if on the default
branch, branch first.
