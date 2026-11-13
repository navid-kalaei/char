# UI URL inventory — every browser-facing URL, path param, and query param

*The client-side twin of `url-inventory.md` (which is API-first). One row per
URL a user can have in their address bar: what the page is, its path params and
their id format, and every query param it actually reads — accepted values,
default when the value is junk, and any conditional render/redirect the param
triggers.*

**Start at §2** — the whole map on one screen: every URL, the page behind it,
and the params it accepts. §3–§7 are the same rows with the per-param behavior
(defaults, redirects, 404-vs-fallback); §8 is the cross-cutting list of what is
left. §1–§10 record **what ships today**; §11–§16 are the scheme they implement
(principles, target map, migration table, blast radius) and are kept because
every rule there is the reason a rule here reads the way it does.

> **Status.** The scheme in §11–§16 SHIPPED on branch `url-redesign`
> (2026-08-21), pre-launch, as a hard cutover in five commits: param vocabulary
> + serializer collapse → the `/i` image namespace → the private trees →
> admin → the `/studio` redirect removal. There are **no legacy redirects**; a
> retired URL 404s. The one deliberate exception was §15.10's `user.short_id`
> mint, deferred with its reasoning recorded there. It has since landed:
> `/admin/users/<short>` and every admin `?user=`/`?admin=` param take
> `user.short_id` (re-verified 2026-09-27), so no page segment is a uuid.
>
> **What the cutover did NOT do lives in
> [`url-redesign-backlog.md`](url-redesign-backlog.md)** — the deferred mint,
> the unbuilt API redesign, and the three places where shipped behavior is
> narrower than §12. Read it before assuming a row below is fully built.

---

## 1. Id formats used in path segments

| token | format | resolves against |
|---|---|---|
| **short** | 12 chars, `a–z` minus `l`/`o` + digits `2–9` (`isPublicId`) | `published_*` PKs **and** the `short_id` alias on private tables |
| **handle** | `[a-z0-9_]`, set-once | community identity |
| **slug** | decorative, NFKD → `[a-z0-9-]` ≤60 (`slugify`) | never resolved; a wrong slug 308s to canonical |
| **tagKey** | lowercase alphanumerics only (`tagKey()`) | tags have no table — the key IS the id |
| **kind** | a `COMMUNITY_TARGET_KIND` verbatim, `chat_message` included | `/admin/moderation/<kind>/<id>` (§15.11) |
| **enum** | a fixed code-side key | `/admin/prompts/[task]` |
| **free text** | URI-encoded arbitrary string | analytics drilldowns (`[character]`, `[model]` — the §11.4 carve-out) |

Every other page segment on the platform is a **short** id. UUID page URLs were
retired 2026-08-03 — a UUID in a page URL 404s.

**Convention on junk values:** view state (sort, tab, filter, page) *falls back
to the default* (never 404 a crawler out of a good page); identity-bearing
params (`?version=` on `/p`) and unresolvable path identities *404*. Noted per
row where it matters.

---

## 2. At a glance — every page URL and what it accepts

Every `page.tsx` under `src/app`, one line each: **76 files, 75 URL rows**,
plus the one intercepting overlay, which has no URL of its own (Public, below).
Re-diffed against the page tree on 2026-09-27 (visual-regression session 4b).
The visual crawler reads this table, so a new page gets a row here in the
same change. Path params are shown inline as `<format>` (§1 for the formats);
the third column is every query param the page reads.
`—` = accepts nothing. **ᶜ** = read client-side after hydration, so it is
invisible to the server render. Two kinds: §11.10's one-shot handoffs, all
self-stripping, and list view state that seeds from the URL and writes back
with `replaceState` (`/chats`, `/ideas`, `/images`).

**Public** — `(public)` group: 18+/onboarding gates + `PublicShell`

| URL | page | accepts |
|---|---|---|
| `/` | Discover (the ranked grid) | `?tag=<tagKey>` `?q=<text>` `?sort=<key>` |
| `/c` | 308 → `/` (namespace root, §11.2) | — |
| `/c/<short>[/<slug>]` | Character page (public share anchor) | `?stories=top\|viewed\|new` `?comments=top\|new` `?highlights=reacted\|viewed` |
| `/i` | Global image gallery — the `i` namespace index | `?sort=trending\|new\|top\|viewed\|chatted\|commented` |
| `/s` | Global stories index — every live published chat | `?q=` `?sort=trending\|new\|viewed\|top\|messages` `?time=any\|day\|week\|month\|year` |
| `/i/<short>` | Published-image page (no slug — images have no name) | `?comments=top\|new` `?from=<shelf>` |
| `/p/<short>[/<slug>]` | Published persona | `?version=<seq>` `?chats=top\|viewed\|new` |
| `/s/<short>[/<slug>]` | Story (published chat) | `?comments=top\|new` |
| `/t` | 308 → `/` (namespace root) | — |
| `/t/<tagKey>` | Tag browse | `?tab=all\|characters\|images` |
| `/u/<handle>` | Public profile | `?tab=characters\|stories\|images\|personas` `?sort=top\|new` |
| `/terms` | Terms of Service | — |
| `/eighteen-plus` | 18+ lockout exit | — |
| *(overlay)* `/c/<short>[/<slug>]` | `(public)/@modal/(.)c/[id]/[[...slug]]`: the character page as a `RouteModal` over the grid. It is an intercepting route that renders only on a SOFT navigation from inside `(public)`. A hard load of the same URL is the page row above. So it is a flow state, not a crawl target. | same as `/c/<short>` |

**Auth / entry** — bare top-level routes, self-gating

| URL | page | accepts |
|---|---|---|
| `/login` | Sign in | `?next=<path>` `?social=discord&error=<CODE>` |
| `/signup` | Create account | `?next=<path>` `?social=discord&error=<CODE>` |
| `/two-factor` | Second-factor challenge | `?next=<path>` |
| `/onboarding` | First-run (handle + demographics) | `?next=<path>` |
| `/forgot-password` | Request a reset email | — |
| `/reset-password` | Complete a reset | `?token=<token>`ᶜ `?error=<any>`ᶜ |
| `/start/<short>` | Clone-then-go (redirect only; `?to=images` logged-out = the guest studio) | `?version=<seq>` `?to=chat\|images` `?prompt=<draft>` |

**Chats** — `src/app/chats/`: one gate layout, two shells

| URL | page | accepts |
|---|---|---|
| `/chats` | All conversations | `?view=conversations\|drafts\|archived`ᶜ (def `conversations`) `?sort=recent\|oldest\|messages\|character`ᶜ (def `recent`) `?time=any\|day\|week\|month\|year`ᶜ (def `any`) |
| `/chats/import` | Chat import (ST file/URL) | — |
| `/chats/<short>` | Chat room, latest thread | — |
| `/chats/<short>/<short>` | Chat room, specific thread | — |

**Studio** — `studio/layout.tsx`, its own shell

| URL | page | accepts |
|---|---|---|
| `/studio` | Studio home (always renders; resume is a card) | — |
| `/studio/<short>` | Resume-or-create (redirect only) | `?prompt=<text>` |
| `/studio/<short>/<short>` | Image-studio room | `?prompt=<text>`ᶜ `?topup=success`ᶜ |

**Signed-in app** — `(app)` group: auth + 18+/onboarding + `AppNav`

| URL | page | accepts |
|---|---|---|
| `/characters` | Your characters | `?sort=chatted\|az` (default newest) `?status=active\|archived` (the grid loads 48 at a time via `GET /api/characters`; paging and the search text are not URL state; the sort chips write `?sort=` with `replaceState`) |
| `/characters/new` | Manual creator (blank-card form) | — |
| `/characters/<short>` | Character editor (the bare member URL) | — |
| `/characters/<short>/lore` | Lorebook binding editor | — |
| `/ideas` | Ideas index (creator projects) | `?sort=newest\|opened\|cast`ᶜ (def `newest`) |
| `/ideas/new` | Spark — the one-sentence idea | — |
| `/ideas/<short>` | Idea workspace | — |
| `/ideas/<short>/spark` | Re-edit the idea's sentence | — |
| `/ideas/<short>/cast` | Cast list | — |
| `/ideas/<short>/cast/<short>` | Build / Ready screen | — |
| `/images` | My images | `?sort=newest\|oldest\|az`ᶜ (def `newest`) · `?subject=<ref>`ᶜ · `?status=all\|published\|unpublished`ᶜ (def `all`) |
| `/images/<short>` | One of your images — the private viewer (owner-only) | `?comments=top\|new` (def `top`) |
| `/favorites` | Saved content | `?tab=characters\|chats\|images` |
| `/inbox` | Notifications (marks read on visit) | — |
| `/personas` | Persona list | — |
| `/personas/new` | Create persona | — |
| `/personas/<short>` | Persona editor | — |
| `/lorebooks` | Lorebook list (newest first, 48 at a time via `GET /api/lorebooks`) | — |
| `/lorebooks/new` | Create lorebook | — |
| `/lorebooks/<short>` | Lorebook entry editor | — |
| `/settings` | App defaults | — |
| `/settings/account` | Account & security | `?enroll=2fa` |
| `/settings/billing` | Wallet & top-ups | `?topup=success\|cancelled`ᶜ |
| `/settings/billing/payments` | Payments record (money in + receipts) | — (client-side paging) |
| `/settings/billing/usage` | Spending record (day×category) | `?days=30\|90` |
| `/settings/connection` | Provider connection / BYOK | `?code=<oauth>`ᶜ |
| `/settings/usage` | Your usage log | `?q` `?provider` `?model` `?character=<ref>` `?chat=<short>` `?range=all\|24h\|7d\|30d\|custom` (def `all`) `?since` `?until` (only with `custom`) `?page` |

**Admin** — `(app)` group **+** `requireAdmin()` (admin + 2FA) per page

| URL | page | accepts |
|---|---|---|
| `/admin` | 308 → `/admin/users` (gated first) | — |
| `/admin/users` | User table | `?q=<text>` `?has=chats` `?online=1` `?page=<int>` `?size=10\|25\|50\|100` `?sort=joined\|name\|chats\|messages\|tokens\|active` `?dir=asc` |
| `/admin/users/<short>` | User detail / actions (`user.short_id`) | — |
| `/admin/users/<short>/chats` | Chat viewer | — |
| `/admin/users/<short>/chats/<short>` | Chat viewer, one chat open | — |
| `/admin/usage` | Cross-user usage log | `?q` `?provider` `?model` `?user=<short>` `?range` `?since` `?until` `?page` (`/settings/usage`'s `?character`/`?chat` are dropped in admin mode) |
| `/admin/billing` | Billing ops | `?user=<short>` (server-read) |
| `/admin/analytics` | Analytics dashboard | `?tab=overview\|engagement\|characters\|models\|prompts\|images\|builds` `?range=7d\|30d\|90d\|all` (def `30d`) |
| `/admin/analytics/characters` | Character rankings | `?range=` `?q=<text>` `?sort=requests\|sessions\|users\|tokens\|name` `?dir=asc` `?page=<int>` |
| `/admin/analytics/characters/<key>` | Character drilldown | `?range=` |
| `/admin/analytics/models` | Model rankings | `?range=` `?q=<text>` `?sort=requests\|tokens\|cost\|users\|name` `?dir=asc` `?page=<int>` |
| `/admin/analytics/models/<slug>` | Model drilldown | `?range=` |
| `/admin/moderation` | Report queue | `?status=open\|resolved` `?sort=priority\|reports` `?kind=<targetKind>` `?reason=<reason>` |
| `/admin/moderation/<kind>/<id>` | Reported-target detail | — |
| `/admin/moderation/audit` | Moderation action log | `?action=dismiss\|remove\|ban` `?admin=<short>` (unknown ref ignored) `?range=7d\|30d\|all` (def `7d`) |
| `/admin/models` | Managed model catalog | — |
| `/admin/prompts` | LLM task list | — |
| `/admin/prompts/<taskKey>` | Prompt editor | — |
| `/admin/prompts/flows` | Flow playground (multi-stage runs, active vs latest prompts) | — |
| `/admin/promo` | Promo campaigns | — |
| `/admin/promo/<short>` | Campaign detail | — |

---

## 3. Public pages (logged-out reachable)

All in the `(public)` group → 18+/onboarding gates + `PublicShell` (the ONE
`AppShell` mount: full sidebar signed-in, guest sidebar logged-out). The per-visit 18+ `ConsentGate` is NOT a
group concern: it is mounted in the **root** layout (`src/app/layout.tsx`) and
covers every route on the platform, signed-in included, except the two exact
paths in `EXEMPT_PATHS` (`/terms`, `/eighteen-plus`) — which is why those two
must stay readable before consenting.

Every canonical redirect below is the ONE helper, `redirectToCanonical()`
(`lib/community/canonical.ts`): a 308 carrying the **entire** query string
(§11.9). No page hand-lists the params it remembers to keep.

| URL | page | path params | query params | conditional behavior |
|---|---|---|---|---|
| `/` | **Discover** — the one ranked grid + filter chips + spotlight + "Jump back in" | — | `tag` = tagKey (activates a chip) · `q` = free text (seeds search; words ANDed over `characterSearchFields` — name, description, personality, scenario, hook, tags, kinks/turn-ons/turn-offs — plus the blurb, chips and the creator's name/@handle; never greetings or prompt fields) · `sort` = a `DISCOVER_SORTS` key (def `recommended`) | client mirrors all three into `history.replaceState` so back/forward restores the view. `tag`/`q` are FILTERS — the first browse → filtering step PUSHES one entry; `sort` is not, so it always replaces (Back after six sort clicks leaves the page rather than walking orderings) and it survives a tag toggle and a Clear. All three are parsed server-side too, so a deep link renders sorted in the SSR pass |
| `/c` | **Namespace root** | — | — | 308 → `/`; Discover IS the character index (§11.2) |
| `/c/[id]/[[...slug]]` | **Character page** — the public share anchor (art hero, Start chat, stories shelf, highlights, gallery, comments, reactions, remix) | `[id]` = short · `[[...slug]]` = decorative | `stories` = `top\|viewed\|new` (def `top`) · `comments` = `top\|new` (def `top`) · `highlights` = `reacted\|viewed` (def `reacted`) | wrong/absent slug → 308 to canonical carrying the whole query · owner sees Edit · removed → tombstone stub (noindex) · archived → 404 · a SOFT navigation from any (public) page (a Discover card) renders the same body as an OVERLAY over the grid via the `@modal/(.)c/[id]` intercepting route — same URL, Esc/back/backdrop close; a hard load is the page |
| `/i` | **Global image gallery** — every published image, masonry, six sorts | — | `sort` (def `trending`; chip links) | `CHAR_GALLERY` off → plain **404**, and the OG override is withheld too |
| `/s` | **Global stories index** — every live published chat; the shared search + sort + time toolbar (`components/list-toolbar.tsx`). Rows are `StoryCards` (`components/community/story-card.tsx`): the whole card opens the story (a stretched title anchor), and the creator chip (`/u/`), the character name (`/c/`), Continue (the fork confirm) and Chat (`/start/`) are each their own anchor/button; the sorted-by metric always renders, zero included; the blurb line is the publisher's description, else the story's opening line (`storyOpenings` + `lib/community/excerpt.ts`, credited to the character) | — | `q` (free text, ≤80 chars, words ANDed over title/description/character name — never the publisher handle) · `sort` = `trending\|new\|viewed\|top\|messages` (def `trending`; `top` is labelled "Most forked", `top`/`viewed`/`new` rank exactly like the character shelf) · `time` = `any\|day\|week\|month\|year` (def `any`; means PUBLISHED within) | defaults are omitted (one canonical `/s`, built only by `storiesIndexUrl()`) · unknown values render the default view, never an error · a `?q=` page is `noindex` and its canonical stays bare `/s` · the toolbar `replace`s, so Back leaves the page |
| `/i/[id]` | **Published-image page** — full image, prev/next + filmstrip within the SHELF it was opened from (`?from=`; default = its character's gallery), the funnel back to `/c`, reactions, comments | `[id]` = short | `comments` = `top\|new` · `from` = `g:<sort>\|t:<tagKey>\|u:<handle>:<sort>\|m` (the shelf; absent = character gallery; server-read; junk or a shelf that doesn't contain the image FALLS BACK to the character gallery, never 404s — `image-neighbourhood.ts`) | unknown id → 404 · removed → tombstone stub · its character resolved server-side from the image row; a missing/archived character → 404 |
| `/p/[id]/[[...slug]]` | **Published persona** — current card, version timeline, Use-persona CTA, chats-using-it shelf | `[id]` = short · slug decorative | `version` = seq, 1–6 digits (def = current) · `chats` = `top\|viewed\|new` | `version` > current or garbage → **404** · removed → tombstone stub |
| `/s/[id]/[[...slug]]` | **Story page** — a frozen published chat, read end to end, fork CTA | `[id]` = short · slug decorative | `comments` = `top\|new` | removed → tombstone stub |
| `/t` | **Namespace root** | — | — | 308 → `/`; a tag has no index of its own |
| `/t/[tag]` | **Tag browse** — everything carrying one tag | `[tag]` = tagKey | `tab` = `all\|characters\|images` (def `all`) | any non-canonical spelling → 308 to the normalized key, carrying the query |
| `/u/[handle]` | **Public profile** — avatar, bio, tabs of published characters/stories/images/personas | `[handle]` = handle | `tab` = `characters\|stories\|images\|personas` (def `characters`) · `sort` = `top\|new` (def `top`) | own profile → inline edit controls. All four panels are in the SSR HTML; `tab` decides which is visible. `sort` is ONE reading mode across the tabs, and both params are emitted by the single builder `profileViewUrl()` — a tab link carries the sort and a sort link carries the tab, so neither can drop the other. Its values are `PROFILE_IMAGE_SORTS`, the same union a tapped image's `origin` carries, parsed by the same `parseProfileImageSort` |
| `/terms` | **Terms of Service** — consent-modal-exempt so it's readable before accepting | — | none | top-level route, self-gating |
| `/eighteen-plus` | **18+ lockout exit** — renders no user data, offers the configured safe exit | — | none | top-level; where every gate sends a stored minor |

## 4. Auth / entry pages

Bare top-level routes (outside every route group) — which is exactly why they
sit in `proxy.ts`'s `PUBLIC_PATHS` and must self-gate.

| URL | page | query params | conditional behavior |
|---|---|---|---|
| `/login` | **Sign in** — email+password + Discord | `next` = post-auth destination · `social` · `error` | `next` root-relative only via `safeNextPath`, falls back `/`; the login↔signup toggle preserves it · already signed in → `redirect(next)` · `social=discord` + Better Auth `error=<CODE>` → OAuth-failure banner (`BANNED_USER` → the ban message; `lib/auth/auth-errors.ts`) · `next` starting `/start/` adds the Discord-start attribution footer |
| `/signup` | **Create account** | `next` · `error` | same as `/login` (no signed-in redirect) |
| `/two-factor` | **Second-factor challenge** — after password, before a full session | `next` (sanitized) | proxy-public because only the short-lived 2FA cookie exists at this point |
| `/onboarding` | **First-run** — handle claim + birthdate/gender | `next` (sanitized) | **redirect matrix:** nothing left to collect → `redirect(next)` · admin still needing 2FA → `/settings/account?enroll=2fa` · stored minor → `/eighteen-plus` · no session → `/login` |
| `/forgot-password` | **Request a reset email** | none | — |
| `/reset-password` | **Complete a reset** (email link target) | `token` · `error` | read **client-side** via `useSearchParams` · no `token` → "invalid link" state · any non-empty `error` → link marked invalid/expired |
| `/start/[id]` | **Clone-then-go** — renders nothing signed-in; clones published `[id]` into the visitor's library, then lands in chat or studio. **Logged-out `?to=images` renders the GUEST STUDIO** (`components/studio/guest-studio.tsx`): the real composer over the public card + its public gallery, sign-in asked at the first SEND, never at the door | `[id]` = catalog short · `version` = published version seq · `to` = `images` (anything else = chat) · `prompt` = the guest's draft (trimmed, clamped to `STUDIO_TURN_TEXT_MAX`) | `?version=` also **skips the "already owned" fast path** · logged-out chat → `/login?next=<this URL>`; logged-out images + live id → 200 guest studio (`noindex`), unknown id → the same `/login` bounce (never a page that says the id exists) · a guest send → `/login?next=/start/<id>?to=images&prompt=<draft>` · minor → `/eighteen-plus` · un-onboarded → `/onboarding?next=<this URL>` (the draft rides along) · unknown/unpublished → 404 · counts a real start before redirecting · the studio landing forwards `?prompt=` as the session composer's seed (never auto-sent) · a PAID character the visitor has not unlocked → `/c/<id>?unlock=1` (the character page with the unlock dialog open; `unlock=1` is the only value, dropped in place when the dialog closes) |

## 5. Chats & Studio

**`/chats` is one tree with one gate mount and two shells** — the redesign's
answer to the route-group trap. `src/app/chats/layout.tsx` carries auth +
18+/onboarding for the index, the import tool AND every room; `(index)/layout.tsx`
mounts the standard `AppNav` shell, `[id]/layout.tsx` the forced 64px rail
(chat's art header owns the mobile viewport). Before the redesign `/chat/*` kept
its own copy of the gates while `/chats` and `/import` inherited `(app)`'s.
`studio/layout.tsx` is unchanged. **Every ref is a short id.**

| URL | page | path params | query params | conditional behavior |
|---|---|---|---|---|
| `/chats` | **All conversations**, across every character — the same shared toolbar as `/s`; view, window, search and sort run in SQL over the whole history (`chat-list-page.ts`), 48 rows per "Show more" via `GET /api/chats` | — | `view` = `conversations\|drafts\|archived` (def `conversations`; the state TABS — a chat is in exactly one, counts are unfiltered) · `sort` = `recent\|oldest\|messages\|character` (def `recent`) · `time` = `any\|day\|week\|month\|year` (def `any`; means last ACTIVE within) — all written with `history.replaceState`, defaults omitted. The search text is deliberately NOT in the URL (it is the user's own content; a private history list should not write it into browser history) | — |
| `/chats/import` | **Chat import** — ST-format file or URL → analyze → commit | — | none | — |
| `/chats/[id]` | **Chat room, latest thread** — the main product surface (portrait panel, transcript, model picker, memory drawer, gallery panel, publish flow) | `[id]` = lineage short | **none** | unresolvable ref → 404 · **unborn** character (a cast member still writing it) → redirect to `/ideas/…/cast/[memberRef]` |
| `/chats/[id]/[chatId]` | **Chat room, specific thread** | lineage short + chat short | none | same 404 + unborn redirect |
| `/studio` | **Studio home** — pick/browse a character to generate with | — | none | ALWAYS renders (§15.9); a returning user gets a "Jump back in" card, not a redirect |
| `/studio/[characterRef]` | **Resume-or-create** — renders nothing; finds/creates a session and redirects to its room | lineage short | `prompt` = free text, **forwarded verbatim** onto the room URL (else dropped) | malformed ref → 404 |
| `/studio/[characterRef]/[sessionRef]` | **Image-studio room** — generation canvas + chat thread + top-up sheet | lineage short + session short | `prompt` · `topup` | both read **client-side** · `?prompt=` seeds the composer once then is stripped via `router.replace` · `?topup=success` triggers a 5× balance/thread/library re-poll then strips itself · non-short or unknown `sessionRef` → redirect to `/studio/[characterRef]` |

## 6. Signed-in app pages

All at `src/app/(app)<URL>/page.tsx` — the group layout carries auth +
18+/onboarding + the `AppNav` shell — except the two trees whose members need
a different shell and therefore carry the same gates in their own root layout
(§14): `/chats/*` (`src/app/chats/`) and `/images/*` (`src/app/images/`).
Path refs are **short** ids.

**Your content**

| URL | page | path params | query params | conditional behavior |
|---|---|---|---|---|
| `/characters` | **Your characters** — grid + chat/edit/publish/archive actions. The header carries the My characters section strip (Characters · Ideas — `components/my-characters-tabs.tsx`, link tabs to `/ideas`); the former capped "Your casts" preview is gone (2026-10-11) — casts, building or stalled ones included, show only on `/ideas` | — | `sort` = `az\|newest\|chatted` (def `az`) · `status` = `active\|archived` (def `active`) (the first 48 cards render here; "Show more" appends the next 48 from `GET /api/characters`, sorted in SQL) | `status=archived` renders the same collection filtered to its archived members, with restore/delete row actions — a filter, not a sibling page (§15.4) |
| `/images` | **My images** — full-page library of your generated images; every tile is a link to `/images/<ref>` | — | `sort` = `newest\|oldest\|az` (def `newest`) · `subject` = a subject ref · `status` = `all\|published\|unpublished` (def `all`) | the arranging is CLIENT-side (`lib/images/arrange.ts`) — the whole library arrives in one payload (`IMAGE_LIST_LIMIT`, no pagination) — but the state is still URL state, written with **`history.replaceState`**, so a view survives a reload and can be linked into without a `force-dynamic` round-trip per chip. Back therefore leaves the page rather than unwinding chip clicks. `subject` is the subject's **ref**, never its name (a name would put the viewer's own content in browser history) and covers personas as well as characters. Unknown/stale values fall back to the default instead of rendering an empty grid |
| `/images/[ref]` | **Private image viewer** — the `/i/[id]` stage + rail with the OWNER's content: the subject + CTA pair (Open in Studio · Chat, straight to the owned lineage), the "made with" prompt/model/price + Reuse-in-Studio, then the publication zone — a PUBLISHED image mounts the real reactions + comments (one thread with the public page), Share (of the public URL) and "View public page" → `/i/<id>?from=m`; an unpublished one gets the Publish door. ‹ › + filmstrip over ALL your images in My-images order, ✕ → `/images` | `[ref]` = generated_image short | `comments` = `top\|new` (def `top`), the published image's thread sort (`parseCommentSort`) | owner-scoped: foreign / unknown / refused ref → **404** (never a redirect) · an image past the 200-row library cap renders as a shelf of one · rail shell, no footer |
| `/favorites` | **Saved content** | — | `tab` = `characters\|chats\|images` (def `characters`) | all three lists always load so the tab counts are real; the URL value is the PLURAL noun, derived from the kind union |
| `/inbox` | **Notifications** | — | none | **side effect: visiting marks the inbox read** |

**Creating characters**

| URL | page | path params | query params | conditional behavior |
|---|---|---|---|---|
| `/characters/new` | **Manual creator** — blank-card form + avatar-generation modal, bypassing the AI pipeline | — | none | the flow that directly creates a character, so it takes the collection's `new` |
| `/ideas` | **Ideas index** — every idea you have typed, as a list page (the same shared toolbar as `/chats`, filtered in the browser over the rows it already holds — `lib/characters/idea-list-arrange.ts`); the other tab of the My characters section strip, beside `/characters` | — | `sort` = `newest\|opened\|cast` (def `newest`; `opened` = last opened, `cast` = biggest cast) — written with `history.replaceState`, defaults omitted. The search text is deliberately NOT in the URL (same reason as `/chats`) | unknown values render the default view, never an error |
| `/ideas/new` | **Spark** — the one-sentence idea that starts the AI pipeline | — | none | submitting lands on `/ideas/<ideaRef>` |
| `/ideas/[ideaRef]` | **Idea workspace** — suggestions, the deal step, cast creation | idea short | none | unknown/foreign ref → 404 |
| `/ideas/[ideaRef]/spark` | **Spark, re-opened** on an existing idea's sentence | idea short | none | seeds from the ideas shelf the component already reads; an unknown ref seeds empty |
| `/ideas/[ideaRef]/cast` | **Cast list** for the idea | idea short | none | — |
| `/ideas/[ideaRef]/cast/[memberRef]` | **Build / Ready screen** — the build sheet (sections, portraits, rerolls) where a cast member is born into a real character | idea short + member short | none | the destination of every "unborn" redirect from `/chats/[id]` |
| `/characters/[id]` | **Character editor** (the whole card) — the bare member URL | lineage short | none | arriving from clone-to-edit shows a "private copy" banner, carried by a one-shot `sessionStorage` handoff rather than a URL flag (`lib/copied-to-edit.ts`) |
| `/characters/[id]/lore` | **Character↔lorebook binding editor** | lineage short | none | — |

**Personas · lorebooks**

| URL | page | path params | query params |
|---|---|---|---|
| `/personas` | **Persona list** (activate, publish, delete) | — | none |
| `/personas/new` | **Create persona** | — | none |
| `/personas/[id]` | **Persona editor** | persona short | none |
| `/lorebooks` | **Lorebook list** — newest first; the first 48 render here, "Show more" appends from `GET /api/lorebooks` | — | none |
| `/lorebooks/new` | **Create lorebook** | — | none |
| `/lorebooks/[id]` | **Lorebook entry editor** | lorebook short | none |

**Settings** — one hub layout: `<main>`, the H1 and the tab bar live there; each
page renders a `<section>` under it.

| URL | page | query params | conditional behavior |
|---|---|---|---|
| `/settings` | **App defaults** (author's-note default, memory model, …) | none | — |
| `/settings/connection` | **Provider connection / BYOK** — keys, provider+model picker, saved profiles | `code` (OAuth) | the OpenRouter **PKCE return target** (`CONNECTION_PATH`, so the code and the route can't drift): read via `window.location.search`, exchanged server-side, then scrubbed with `history.replaceState` so a refresh can't replay it. **Moving this path means editing the OpenRouter dashboard too** |
| `/settings/account` | **Account & security** (email, password, 2FA, delete) | `enroll` | `enroll=2fa` → the prominent forced-enrollment prompt. This URL is the constant `ENROLL_2FA_PATH` — where un-enrolled admins get bounced |
| `/settings/billing` | **Wallet & top-ups** (balance, spend overview, ledger, promo redeem, payment methods) | `topup` = `success\|cancelled` | read **client-side** · `success` (Stripe/NOWPayments return) polls balance+ledger 5× · `cancelled` shows "no charge was made" · anything else ignored |
| `/settings/billing/payments` | **Payments record** — non-debit ledger rows (top-ups/promo/refunds) + unfinished-attempt strip + Stripe receipt links | — | pagination is client state (offset), not yet a URL param |
| `/settings/billing/usage` | **Spending record** — wallet debits by day×category with per-charge drill-down | `days` = `30\|90` | server-parsed for first render; mirrored with `history.replaceState` |
| `/settings/usage` | **Your usage log** | `q` `provider` `model` `character` `chat` `range` (`all\|24h\|7d\|30d\|custom`, def `all`) `since` `until` (only with `custom`) `page` | the server parses them (`components/usage/usage-filters.ts`) and seeds the table; the client mirrors every change back with `history.replaceState`, so a filtered view is a link |

## 7. Admin pages

All at `src/app/(app)/admin<rest>/page.tsx` — the `(app)` group **plus**
`requireAdmin()` (admin + 2FA) at the top of each page.

**There is deliberately no `admin/loading.tsx`.** One used to sit beside the
layout and put the whole subtree inside a Suspense boundary, so any `notFound()`
an admin page threw — even from `generateMetadata` — flushed after the shell and
arrived as an HTTP 200 (auth.md §13). Admin is an internal tool where a correct
status beats a skeleton. A section that genuinely needs one can add its own, but
not a section that ever 404s.

| URL | page | path params | query params | conditional behavior |
|---|---|---|---|---|
| `/admin` | **Namespace root** | — | — | `requireAdmin()` FIRST, then 308 → `/admin/users`; a non-admin gets the gate's answer, never a redirect that admits the page exists |
| `/admin/users` | **User table** — search + operate on every account | — | `q` text · `has=chats` · `online=1` · `page` int ≥1 (def 1) · `size` = `10\|25\|50\|100` (def 25) · `sort` = `joined\|name\|chats\|messages\|tokens\|active` (def `joined`) · `dir` = `asc`, anything else = desc | `sort` maps to fixed SQL, never interpolated · every junk value silently falls back |
| `/admin/users/[userId]` | **User detail / actions** | **short** (`user.short_id`) | none | — |
| `/admin/users/[userId]/chats` | **Chat viewer** into that user's conversations | short | none | — |
| `/admin/users/[userId]/chats/[chatId]` | **Chat viewer, one chat open** | short + chat short | none | renders the parent page with the selection server-read; the Activity table's "Models by chat session" links here |
| `/admin/usage` | **Cross-user usage log** | — | `/settings/usage`'s set minus `character`/`chat`, + `user` (short ref) | same server-parse + replaceState mirror as the user-facing log |
| `/admin/billing` | **Billing ops** — ledgers, risk review, rails, integrity checks | — | `user` = the user's short ref | **server-read** and passed as a prop; the deep-link target of the payment-anomaly Discord alerts, so it must survive SSR |
| `/admin/analytics` | **Analytics dashboard** | — | `tab` = `overview\|engagement\|characters\|models\|prompts\|images\|builds` · `range` = `7d\|30d\|90d\|all` (def `30d`) | — |
| `/admin/analytics/characters` | **Character rankings** | — | `range` · `q` · `sort` = `requests\|sessions\|users\|tokens\|name` (def `requests`) · `dir` · `page` | — |
| `/admin/analytics/characters/[character]` | **Character drilldown** | free text, URI-decoded | `range` | the key is an aggregation bucket (`coalesce(character_name, character_id)`), not a row — the §11.4 carve-out · unknown key → 404 |
| `/admin/analytics/models` | **Model rankings** | — | `range` · `q` · `sort` = `requests\|tokens\|cost\|users\|name` · `dir` · `page` | — |
| `/admin/analytics/models/[model]` | **Model drilldown** | model slug, URI-decoded | `range` | unknown → 404 |
| `/admin/moderation` | **Report queue** (one row per reported item) | — | `status` = `open\|resolved` · `sort` = `priority\|reports` · `kind` = the 7-kind `COMMUNITY_TARGET_KIND` union · `reason` = 5-value union (unset = all) | strict `pick()`: an unlisted value is dropped, not defaulted |
| `/admin/moderation/[kind]/[id]` | **One reported target's detail** | kind (verbatim union value) + target id | none | a `<kind>` outside the union is an unresolvable path identity → **real 404**, decided in `generateMetadata` so the status is set before the first flush · a well-formed kind whose id has no reports → **200** "Not in the queue", because the real case is a stale link to an item already resolved |
| `/admin/moderation/audit` | **Moderation action log** | — | `action` = `dismiss\|remove\|ban` · `admin` = admin userId (validated against the real admin list, else ignored) · `range` = `7d\|30d\|all` | append-only view; no writes |
| `/admin/models` | **Managed model catalog** (edit/health/reload) | — | none | the tab LABEL is still "Char models"; only the path lost the jargon |
| `/admin/prompts` | **LLM task list** | — | none | — |
| `/admin/prompts/[task]` | **Prompt editor** (versions, rollback, runs) | task **enum** key | none | invalid key → 404 |
| `/admin/promo` | **Promo campaigns** | — | none | — |
| `/admin/promo/[id]` | **Campaign detail** (codes, redemptions) | campaign short | none | table paging goes to `/api/admin/promo/…/redemptions`, not the URL |

---

## 8. What is left

The ten smells §8 used to list are gone — §13 has the row-by-row account. What
remains is either a recorded carve-out or the one deferral:

1. **`/admin/users/<uuid>` is the last uuid page segment** (§8.9 in the old
   numbering). Deferred, not accepted: §15.10 records why, and every one of
   those URLs is builder-emitted so the mint is a change to `app-urls.ts` plus
   its resolvers, not a sweep.
2. **Analytics drilldown ids stay free text** — the key is a name-aggregation
   bucket a short ref cannot address (§11.4's explicit carve-out, §15.6).
3. **`?tab=characters` sits near `/characters`.** Real, and the alternatives are
   worse: promoting tabs to paths collides with the rankings pages, and renaming
   the values forks the union (§15.5).
4. **`/i` sits near `/img/<hash>`** (the bytes route). Different things; the
   one-letter/word split is the disambiguator (§15.1). `underPath` in `AppNav`
   matches on segment boundaries, so `/i` never lights on `/images`.
5. **`/start/<id>` is a GET with side effects.** The sanctioned singleton
   (§11.5/§15.8): it is what lets one share link survive login → onboarding →
   clone → land.
6. **Five params are still client-read** (`token` `code` `topup` `prompt`
   `error`). No longer a smell but a rule: §11.10 allows them precisely because
   an external redirect or an email can carry nothing else, and each strips
   itself after consumption. Anything a person would bookmark is server-read.

## 9. Hash fragments in use

`#stories` `#highlights` `#gallery` (character page) · `#chats` (persona page) ·
`#comments` (comment sort links) · `#msg-<seq>` and `#comment-<id>`
(moderation/report deep links into stories). All are scroll positions, never
render state (§11.13).

## 10. Where these URLs are minted

Never hand-spelled (fragility rule 3; `test:community-urls` fails a literal,
both the dynamic `` `/c/${…}` `` shape and a bare literal for a route that has a
constant — `/i` `/favorites` `/inbox` `/chats` `/characters` `/ideas`, plus the
retired `/gallery` `/library` `/import` `/connection`, which fail loudly rather
than 404ing in production):

- `src/lib/community/urls.ts` — `profileUrl` `/u/`, `personaUrl` `/p/`,
  `characterUrl` `/c/`, `publishedImageUrl` `/i/`, `startUrl` `/start/`
  (+`?version=`, `?to=`), `publishedChatUrl` `/s/`, `tagUrl` `/t/`,
  `ogImageUrl` `/og/`, `GALLERY_PATH` (`/i`), `FAVORITES_PATH`, `INBOX_PATH`.
- `src/lib/app-urls.ts` — `CHATS_PATH`, `chatUrl`, `CHAT_IMPORT_PATH`,
  `isChatRoom`, `studioUrl`, `CHARACTERS_PATH`, `CHARACTER_NEW_PATH`,
  `characterEditorUrl` (bare member, or `/lore`), `creatorIdea*Url`,
  `creatorIdeaSparkUrl`, `castMemberUrl`, `IDEA_NEW_PATH`, `personaEditorUrl`,
  `lorebookEditorUrl`, `characterAvatarUrl`, `CONNECTION_PATH`, and the admin
  builders (`ADMIN_USERS_PATH`, `adminUserUrl`, `adminUserChatsUrl`,
  `adminBillingUrl`, `adminModerationItemUrl`).
- `src/lib/auth/auth-paths.ts` — `AGE_RESTRICTED_PATH` `/eighteen-plus`,
  `ENROLL_2FA_PATH` `/settings/account?enroll=2fa`.
- **Query strings** come from ONE serializer, `src/lib/url-params.ts`:
  `buildSearchParams` (omit-on-default), `queryString` (a page's whole query,
  for canonical 308s) and `withParam` (set/drop one param on a path that may
  already carry a query or a `#fragment`). The five near-duplicates §8.10 listed
  are gone; `lib/community/canonical.ts` is the single canonical-redirect helper
  built on it.
- `?next=` is emitted by `proxy.ts`, `/start/[id]`, `/onboarding`, the auth-form
  toggle, the 2FA hop and eight logged-out community CTAs — and consumed **only**
  through `safeNextPath()`.
- `?topup=success|cancelled` is appended by `withTopupOutcome()` onto a
  `returnPath` already sanitized by `safeNextPath`.

---

# The scheme (§11–§16)

*§1–§10 above record what ships. This half is the SCHEME behind it — the rules,
the target map, the migration table and the blast radius. It was written
2026-08-20 as a proposal and implemented 2026-08-21; it is kept as-is (present
tense, "target" and "migration" wording included) because every rule here is the
reason a row up there reads the way it does, and because §13's table is the
record of what moved and why. Two things are marked where they diverge: §15.10
(the `user.short_id` mint, deferred) and §15.13 (claims that could not be
verified at writing time).*

**Reading it as law, not history:** §11 is the rule set a NEW page must satisfy.
§12–§14 describe the end state, which is now the shipped state. §15 is settled —
do not relitigate. §16 is the checklist any future URL move follows.

## 11. Principles

Each rule is falsifiable: point at a URL and check it.

1. **A path names a resource; a query names a view of it.** Every path segment
   is a namespace, a plural collection noun, a resource id, or `new`. Identity
   never rides a query param — with exactly one content exception, `?version=`
   (rule 6), plus the one-shot handoffs (rule 10). View state (sort, filter,
   tab, page, range, search) never rides a path segment.
2. **Every prefix resolves.** Deleting the last segment lands on the parent
   resource or its index: `/chats/<c>/<t>` → `/chats/<c>` → `/chats`. A bare
   public namespace root renders its index where one exists (`/i` = the image
   gallery), 308s to it where the index lives elsewhere (`/c` → `/`, `/t` →
   `/` — Discover is the character index and the homepage), and 404s where
   none does (`/s`, `/p`, `/u` — until a stories/personas/user-discovery
   index ships; the namespace root is where such an index lands).
3. **Share namespaces are single letters; everything else is a full word.**
   The public share anchors keep one-letter prefixes — `/c /s /p /u /t /i` —
   each mapping 1:1 to its OG kind. This is not just terseness: it hard-splits
   the public surface from the private word-namespaces (`/c/<id>` public vs
   `/characters/<id>` private can never collide or share a gate by accident).
   A full-word root path is session-gated, with the fixed public exceptions:
   `/terms`, `/eighteen-plus`, `/start`, and the auth flow — all platform/
   entry pages, never content: every public content surface is a letter
   namespace (which is why the gallery moves to `/i`, §15.14).
4. **One id currency in page URLs: short · handle · tagKey · task-enum.**
   UUIDs never appear in a page URL — the `user` table gets a short id so
   `/admin/users/<uuid>` dies. Slugs are decorative only (never resolved). The
   single carve-out: the admin analytics drilldowns keep free-text keys,
   because their key is an aggregation bucket (`coalesce(character_name,
   character_id)` — clones grouped by name, deleted characters included), not
   a row that could carry a short id.
5. **No verbs in paths.** `new` is the only reserved flow word inside a
   collection. The bare member URL IS its editor on private surfaces
   (`/characters/<id>`, `/personas/<id>`, `/lorebooks/<id>`) — no `/edit`
   suffix. `/start/<id>` is the single sanctioned action URL; it renders
   nothing and exists because a share link must survive the login/onboarding
   gauntlet.
6. **A conditional render with its own canonical identity is a route.** Own
   OG card, own share target, own prev/next identity → own path. That promotes
   the `?img=` lightbox to `/i/<id>`. A different *representation of the same
   resource* stays a query: `?version=` on `/p` selects a historical card of
   the same persona (like a git ref), so it stays a param — and, being
   identity-bearing, it 404s on junk (rule 11). Sorts, tabs, and section
   orderings are views, never routes.
7. **One vocabulary, one meaning per name.** The closed set:

   | param | meaning | values |
   |---|---|---|
   | `q` | free-text search/filter | text |
   | `sort` | a page's primary list order | per-page enum |
   | `dir` | sort direction | `asc\|desc` (junk → desc) |
   | `page` / `size` | pagination | int ≥1 / `10\|25\|50\|100` |
   | `tab` | visible segment of a multi-section page | **plural** collection nouns (+`all`) |
   | `range` | relative time preset | `7d\|30d\|90d\|all` |
   | `since` / `until` | absolute date bounds | ISO dates |
   | `status` | lifecycle filter | `open\|resolved`, `active\|archived` |
   | `kind` | target-kind filter | the union values **verbatim** (`chat_message` incl.) |
   | `reason` / `action` | moderation filters | their unions |
   | `user` / `admin` / `provider` / `model` / `character` / `chat` | scoped ref filters | short id (or catalog slug for `model`) |
   | `has` / `online` | boolean predicates | `has=chats` · `online=1` |
   | `tag` | tagKey filter on Discover | tagKey |
   | `version` | persona version seq (identity-bearing) | int seq |
   | `next` | post-auth destination | `safeNextPath` only |
   | `to` | `/start` landing | `chat\|images` |
   | `prompt` | `/start` (guest draft → studio seed) and `/studio/<ref>[/<session>]` composer seed | free text ≤ `STUDIO_TURN_TEXT_MAX`, never auto-sent |
   | `from` | the SHELF `/i/<id>` was opened from — its ‹ ›, filmstrip and ✕ answer from it | `g:<sort>` · `t:<tagKey>` · `u:<handle>:<sort>` · `m` (absent = the character's gallery; `imageOriginParam` / `parseImageOrigin`) |
   | `enroll` | settings/account prompt | `2fa` |
   | `stories` `comments` `highlights` `chats` | per-section sort on multi-list pages | per-section enum |
   | `token` `code` `error` `topup` `prompt` | one-shot handoffs (rule 10) | — |

   A page with ONE sortable list uses `sort`; a page with several names each
   sort after its section. No single-letter params. One name never has two
   meanings (hence `since`/`until`, not `from`/`to`, for dates — `to` is
   `/start`'s and `from` is `/i/<id>`'s shelf, never a date and never the old
   `/characters/new?from=<idea>` identity). Retired names: `t c h v img show
   window type userId copied` and the bare `chats=1`.
8. **Value dialect:** `tab` values are plural collection nouns
   (`characters|chats|images|stories|personas|all`); `kind`/filter values are
   the singular union constants, spelled exactly as the code union spells them
   — no URL-side aliasing into a second parallel list (fragility rule 5).
9. **Canonicalization, one policy:** every canonical redirect is a **308 that
   carries the entire query string** — slug wrong/missing/stale, tagKey
   normalization, namespace roots, all of it (fixes §8.4: `/t/Sci-Fi?tab=…` no
   longer loses its tab; `/p`'s slug 308 no longer drops params). Everything
   lowercase; uppercase in an id is a 404, uppercase in a tag normalizes. No
   trailing slashes (framework default).
10. **One-shot handoffs are client-read, self-stripping, and never page
    state:** `token` (reset email), `code` (OAuth PKCE), `topup` (payment
    return), `prompt` (composer seed), `error` (OAuth failure). They may exist
    only because an external redirect or email can carry nothing else, and
    they strip themselves after consumption. Anything a person would bookmark
    or share is server-read — which is why `/admin/billing?user=` and the
    usage filters graduate to real server-read params, and `?copied=1` (an
    arrival banner reachable only by internal navigation) is deleted from the
    URL entirely.
11. **404 policy, uniform:** an unresolvable path identity → 404, always —
    admin included (`/admin/moderation/<kind>/<id>` 404s for a target that
    never existed; a real target with no reports is a 200 empty state, which
    is a different thing). Identity-bearing query junk (`?version=`) → 404.
    View-state junk → silent default, never 404 (never bounce a crawler).
    Feature-flagged surfaces (the `/i` gallery under `CHAR_GALLERY`) 404
    indistinguishably from absence.
12. **Filterable list pages keep their filters in the URL.** If the API call
    behind a table takes filter params, the page URL carries the same filters
    (`/settings/usage`, `/admin/usage` graduate). Exceptions, deliberate:
    consent treatment (cookie state, never URL — 18+ platform invariant)
    and mid-mutation UI state.
13. **Hash fragments are scroll positions only** — `#stories` `#highlights`
    `#gallery` `#chats` `#comments` `#msg-<seq>` `#comment-<id>` all comply
    and stay. Anything that changes what renders is a param or a path.
14. **Page↔API symmetry:** where a page and an API route address the same
    resource, they use the same noun and the same id currency (short). The API
    side's uuid retirement is the companion redesign in `url-inventory.md`
    (§9.2/9.3/9.10 there).
15. **URLs are minted only by the central builders** (`community/urls.ts`,
    `app-urls.ts`, `auth-paths.ts`), and query strings only by ONE serializer
    (§8.10's five collapse into `buildSearchParams`).
16. **The publish wall: a share affordance emits only a public URL, and only
    for a published row.** Publishing mints a NEW short id in a `published_*`
    table, so a resource's public URL is never derivable from its private one
    — two id currencies, one per side of the wall. Share controls exist only
    on public surfaces (`ShareSheet` mounts on `/c` `/s` `/p` `/u`; its
    `path` prop is builder-minted by contract) or, on a private surface, only
    AFTER a successful publish, copying the public URL the publish API
    returned (`publish-chat.tsx`, `publish-persona.tsx`). An unpublished
    resource renders **Publish, never Share**, gated fail-closed by the
    published-row resolvers (`publishedCharacterForCard()`, the story-publish
    B1 checks). A private URL that escapes anyway (address-bar copy — the one
    channel no affordance controls) resolves only for its owner (owner-scoped
    404, rule 11) and unfurls no OG card (`/og` renders live public subjects
    only). A new share control anywhere must satisfy all three clauses.
17. **A `(public)` page's BODY is identical for every viewer; the session varies
    only the shell and the owner affordances.** The same URL must produce the
    same content for a logged-out visitor, a signed-in reader, the owner and a
    crawler — because a public URL is a promise about what is at it, and because
    §8.1's whole indexing argument collapses the moment a crawler and a reader
    see different pages (that is cloaking, and search engines treat it as such).
    What the session MAY change: the shell around the body (the guest vs
    signed-in sidebar), affordance state that is per-viewer by
    definition (the ☆'s filled/empty, which reaction glyphs are yours, whether a
    tap prompts sign-in), and OWNER controls added beside the content (Edit
    instead of Report, the creator's hidden-image tiles, the inline profile
    editors). What it may NOT change: which resource renders, whether it renders
    at all, or the text and images a crawler would index. The gates are the
    deliberate exception and they are redirects, not variant bodies: a stored
    minor gets `/eighteen-plus`, an un-onboarded user `/onboarding` — a different
    URL, which is honest, rather than a different page at the same one.

## 12. The target map

Same grouping and columns as §2. **ᶜ** = client-read one-shot (rule 10).
68 URLs total (65 today − 3 absorbed + 6 created).

**Public** — `(public)` group: 18+/onboarding gates + `PublicShell`

| URL | page | accepts |
|---|---|---|
| `/` | Discover | `?tag=<tagKey>` `?q=<text>` `?sort=<key>` |
| `/c/<short>[/<slug>]` | Character page | `?stories=top\|viewed\|new` `?comments=top\|new` `?highlights=reacted\|viewed` |
| `/i/<short>` | **Published-image page** (the extracted lightbox; no slug — images have no name) | — |
| `/p/<short>[/<slug>]` | Published persona | `?version=<seq>` `?chats=top\|viewed\|new` |
| `/s/<short>[/<slug>]` | Story | `?comments=top\|new` |
| `/t/<tagKey>` | Tag browse | `?tab=all\|characters\|images` |
| `/u/<handle>` | Public profile | `?tab=characters\|stories\|images\|personas` `?sort=top\|new` |
| `/i` | Global image gallery — the `i` namespace index (was `/gallery`) | `?sort=top\|new` |
| `/terms` | Terms of Service (consent-exempt) | — |
| `/eighteen-plus` | 18+ lockout exit (consent-exempt) | — |

Bare roots: `/c` and `/t` 308 → `/`; `/i` renders the gallery; `/s` renders the
stories index; `/p` `/u` 404 (rule 2).

**Auth / entry** — bare top-level routes, self-gating, proxy-public

| URL | page | accepts |
|---|---|---|
| `/login` | Sign in | `?next=<path>` `?social=discord&error=<CODE>` |
| `/signup` | Create account | `?next=<path>` `?social=discord&error=<CODE>` |
| `/two-factor` | Second-factor challenge | `?next=<path>` |
| `/onboarding` | First-run | `?next=<path>` |
| `/forgot-password` | Request a reset email | — |
| `/reset-password` | Complete a reset | `?token=`ᶜ `?error=`ᶜ |
| `/start/<short>` | Clone-then-go (the one action URL; `?to=images` logged-out = the guest studio) | `?version=<seq>` `?to=chat\|images` `?prompt=<draft>` |

**Chat & Studio** — `chats/layout.tsx` carries the auth/18+/onboarding gates
for the whole `/chats` tree; the index + import get the standard `AppNav`
shell, the rooms keep the rail variant. `studio/layout.tsx` unchanged.

| URL | page | accepts |
|---|---|---|
| `/chats` | All conversations | — |
| `/chats/import` | Chat import (ST file/URL) | — |
| `/chats/<short>` | Chat room, latest thread | — |
| `/chats/<short>/<short>` | Chat room, specific thread (leaf resolves; wrong parent 308s to canonical) | — |
| `/studio` | Studio home (always renders — the resume-last-session redirect becomes a "jump back in" card) | — |
| `/studio/<short>` | Resume-or-create (redirect only) | `?prompt=<text>` |
| `/studio/<short>/<short>` | Image-studio room | `?prompt=`ᶜ `?topup=success`ᶜ |

**Signed-in app** — `(app)` group: auth + 18+/onboarding + `AppNav`

| URL | page | accepts |
|---|---|---|
| `/characters` | Your characters (was `/library`; archived is a filter) | `?sort=chatted\|az` (default newest) `?status=active\|archived` |
| `/characters/new` | Manual creator (the blank-card form) | — |
| `/characters/<short>` | Character editor (bare member URL, no `/edit`) | — |
| `/characters/<short>/lore` | Lorebook binding editor | — |
| `/ideas` | Ideas index (creator projects) | — |
| `/ideas/new` | Spark — the one-sentence idea | — |
| `/ideas/<short>` | Idea workspace | — |
| `/ideas/<short>/spark` | Re-edit the idea's sentence (was `?from=`) | — |
| `/ideas/<short>/cast` | Cast list | — |
| `/ideas/<short>/cast/<short>` | Build / Ready screen | — |
| `/images` | My images | `?sort=newest\|oldest\|az` · `?subject=<ref>` · `?status=all\|published\|unpublished` |
| `/images/<short>` | Private image viewer | — |
| `/favorites` | Saved content | `?tab=characters\|chats\|images` |
| `/inbox` | Notifications | — |
| `/personas` | Persona list | — |
| `/personas/new` | Create persona | — |
| `/personas/<short>` | Persona editor | — |
| `/lorebooks` | Lorebook list (newest first, 48 at a time via `GET /api/lorebooks`) | — |
| `/lorebooks/new` | Create lorebook | — |
| `/lorebooks/<short>` | Lorebook entry editor | — |
| `/settings` | App defaults | — |
| `/settings/account` | Account & security | `?enroll=2fa` |
| `/settings/billing` | Wallet & top-ups | `?topup=success\|cancelled`ᶜ |
| `/settings/connection` | Provider connection / BYOK (was `/connection`) | `?code=<oauth>`ᶜ |
| `/settings/usage` | Your usage log (filters graduate to the URL) | `?since=` `?until=` `?provider=` `?model=` `?character=<short>` `?chat=<short>` `?q=` `?page=` `?size=` |

**Admin** — `(app)` group + `requireAdmin()` per page

| URL | page | accepts |
|---|---|---|
| `/admin` | 308 → `/admin/users` | — |
| `/admin/users` | User table (was at `/admin`) | `?q=` `?has=chats` `?online=1` `?page=` `?size=` `?sort=joined\|name\|chats\|messages\|tokens\|active` `?dir=` |
| `/admin/users/<short>` | User detail / actions (user rows get short ids) | — |
| `/admin/users/<short>/chats` | Chat viewer | — |
| `/admin/users/<short>/chats/<short>` | Chat viewer, one chat open (was `?chat=`) | — |
| `/admin/usage` | Cross-user usage log (filters graduate) | `/settings/usage`'s set + `?user=<short>` |
| `/admin/billing` | Billing ops | `?user=<short>` (server-read; the Discord deep-link target) |
| `/admin/analytics` | Analytics dashboard | `?tab=overview\|engagement\|characters\|models\|prompts\|images` `?range=` |
| `/admin/analytics/characters` | Character rankings | `?range=` `?q=` `?sort=` `?dir=` `?page=` |
| `/admin/analytics/characters/<key>` | Drilldown (free-text bucket key — rule 4 carve-out) | `?range=` |
| `/admin/analytics/models` | Model rankings | same set |
| `/admin/analytics/models/<slug>` | Drilldown | `?range=` |
| `/admin/moderation` | Report queue | `?status=open\|resolved` `?sort=priority\|reports` `?kind=<targetKind>` `?reason=` |
| `/admin/moderation/<kind>/<short>` | Reported-target detail (was `/item?kind=&id=`) | — |
| `/admin/moderation/audit` | Action log | `?action=dismiss\|remove\|ban` `?admin=<short>` `?range=7d\|30d\|all` |
| `/admin/models` | Managed model catalog (was `/admin/char-models`) | — |
| `/admin/prompts` | LLM task list | — |
| `/admin/prompts/<taskKey>` | Prompt editor | — |
| `/admin/promo` | Promo campaigns | — |
| `/admin/promo/<short>` | Campaign detail | — |

## 13. Migration table

One row per current URL, all 65, §2 order. `why` cites §11 rules (R) and §8
smells (S).

**Public**

| current URL | target URL | change | why |
|---|---|---|---|
| `/` | `/` | keep | R1/R3 — the index of the public catalog; already correct |
| `/c/<short>[/<slug>]` | `/c/<short>[/<slug>]` + `/i/<short>` | split | R6/S1 — `?img=` becomes the `/i` page; R7/S2 — `t,c,h` → `stories,comments,highlights` |
| `/p/<short>[/<slug>]` | `/p/<short>[/<slug>]` | param rename | R7/S2 — `v`→`version`, `t`→`chats`; R9/S4 — slug 308 now carries all params |
| `/s/<short>[/<slug>]` | `/s/<short>[/<slug>]` | param rename | R7/S2 — `c`→`comments` |
| `/t/<tagKey>` | `/t/<tagKey>` | param rename | R7/R8 — `show`→`tab`; R9/S4 — normalization 308 stops dropping the query |
| `/u/<handle>` | `/u/<handle>` | keep | URL keeps; R12/S5/S6 — tabs graduate to `?tab=characters\|stories\|images\|personas` (FOUR: the images tab went live in slice 5c and dropping it would have removed a working surface) |
| `/gallery` | `/i` | rename | R2/R3 — the gallery is the `i` namespace's index; kills R3's only content-page exception (§15.14) |
| `/terms` | `/terms` | keep | consent-exempt (`EXEMPT_PATHS` matches exact pathname); renaming buys nothing |
| `/eighteen-plus` | `/eighteen-plus` | keep | consent-exempt + `AGE_RESTRICTED_PATH`; every gate redirects here |

**Auth / entry**

| current URL | target URL | change | why |
|---|---|---|---|
| `/login` | `/login` | keep | R5 carve-out — auth flow is process, not resource; `next`/`error` canonical (R7/R10) |
| `/signup` | `/signup` | keep | same |
| `/two-factor` | `/two-factor` | keep | same; proxy-public by necessity (pre-session) |
| `/onboarding` | `/onboarding` | keep | same |
| `/forgot-password` | `/forgot-password` | keep | same |
| `/reset-password` | `/reset-password` | keep | R10 — `token`/`error` are the canonical one-shot email handoff |
| `/start/<short>` | `/start/<short>` | param rename | R5 — the one sanctioned action URL; R7 — `v`→`version` |

**Chat & Studio**

| current URL | target URL | change | why |
|---|---|---|---|
| `/chat/<short>` | `/chats/<short>` | rename | R3 — collections plural; kills the `/chat`-vs-`/chats` split namespace |
| `/chat/<short>/<short>` | `/chats/<short>/<short>` | rename | same; R2 — full delete-segment chain to `/chats` |
| `/studio` | `/studio` | keep | R1 — correct namespace; drop the state-dependent auto-redirect (§15.9) |
| `/studio/<short>` | `/studio/<short>` | keep | R2 — the linkable per-character entry; redundant-parent policy per §15.7 |
| `/studio/<short>/<short>` | `/studio/<short>/<short>` | keep | R2/R10 — hierarchy right, `prompt`/`topup` are legit one-shots |

**Signed-in app**

| current URL | target URL | change | why |
|---|---|---|---|
| `/library` | `/characters` | rename | R1/R3 — the collection index must share its members' namespace (`/characters/<id>` are its children) |
| `/chats` | `/chats` | keep | URL right; the page moves into the `chats/` layout tree (§16) so index + rooms share gates |
| `/characters/archived` | `/characters?status=archived` | merge | R1 — archived is a lifecycle filter of one collection, not a sibling resource |
| `/images` | `/images` | keep | R3 — plural word, private root; the public gallery is `/i` (R16 — the two sides of the wall no longer share a vocabulary). Its members `/images/<short>` (the private viewer, 2026-08-23) live in the same tree, `src/app/images/`, outside `(app)` — the `/chats` shape |
| `/favorites` | `/favorites` | param rename | URL keeps; R8 — tab values pluralize (`character`→`characters`, …) |
| `/inbox` | `/inbox` | keep | R1/R3 — correct as-is |
| `/characters/new` | `/ideas/new` + `/ideas/<short>/spark` | split | R1 — the spark creates an *idea*, not a character; R1/S8 — `?from=<idea>` was identity in a query, becomes the `/spark` child |
| `/characters/new/blank` | `/characters/new` | move | R1/R5 — the manual form is the flow that directly creates a character, so it takes the collection's `new` |
| `/characters/ideas` | `/ideas` | move | R1 — an idea is not a character; `ideas` was a pseudo-id polluting the `/characters` collection |
| `/characters/ideas/<short>` | `/ideas/<short>` | move | same |
| `/characters/ideas/<short>/cast` | `/ideas/<short>/cast` | move | same; hierarchy = ownership (idea owns cast) |
| `/characters/ideas/<short>/cast/<short>` | `/ideas/<short>/cast/<short>` | move | same |
| `/characters/<short>/edit` | `/characters/<short>` | rename | R5 — the bare member URL is the editor; `?copied=1` deleted (R10/S8) |
| `/characters/<short>/lore` | `/characters/<short>/lore` | keep | R1 — a real sub-resource (the binding set), correctly nested |
| `/personas` | `/personas` | keep | R1/R3 — already the pattern the rest now adopts |
| `/personas/new` | `/personas/new` | keep | R5 |
| `/personas/<short>` | `/personas/<short>` | keep | R5 — already the bare-member-is-editor shape |
| `/lorebooks` | `/lorebooks` | keep | R1/R3 |
| `/lorebooks/new` | `/lorebooks/new` | keep | R5 |
| `/lorebooks/<short>` | `/lorebooks/<short>` | keep | R5 |
| `/import` | `/chats/import` | move | R1 — it imports chats; a bare root verb-noun tool page joins its collection |
| `/connection` | `/settings/connection` | move | R1 — it is provider/BYOK *settings*; also un-pollutes the root (R3). OAuth callback URL changes (§16) |
| `/settings` | `/settings` | keep | R1 |
| `/settings/account` | `/settings/account` | keep | R1; `?enroll=2fa` stays (`ENROLL_2FA_PATH` unchanged) |
| `/settings/billing` | `/settings/billing` | keep | R1/R10 — `topup` is the canonical payment-return one-shot |
| `/settings/usage` | `/settings/usage` | keep | URL keeps; R12/S5 — filters graduate into the query (`since/until/provider/model/character/chat/q/page/size`) |

**Admin**

| current URL | target URL | change | why |
|---|---|---|---|
| `/admin` | `/admin/users` | move | R1/R2 — the table is the users collection; members already lived at `/admin/users/<id>` with no parent index. `/admin` 308s there |
| `/admin/analytics` | `/admin/analytics` | keep | R7 — `tab`/`range` already canonical; tabs stay query (§15.5) |
| `/admin/analytics/characters` | `/admin/analytics/characters` | keep | R7 — param set already canonical |
| `/admin/analytics/characters/<key>` | `/admin/analytics/characters/<key>` | keep | R4 carve-out — the key is a name-aggregation bucket, not a row |
| `/admin/analytics/models` | `/admin/analytics/models` | keep | same as characters |
| `/admin/analytics/models/<slug>` | `/admin/analytics/models/<slug>` | keep | R4 — catalog slug is a real stable key |
| `/admin/moderation` | `/admin/moderation` | param rename | R7 — `type`→`kind` (one name for the target-kind union, matching the detail page) |
| `/admin/moderation/audit` | `/admin/moderation/audit` | param rename | R7 — `window`→`range`; `admin` value uuid→short (R4) |
| `/admin/moderation/item` | `/admin/moderation/<kind>/<short>` | param→path | R1/S3 — the only page whose identity lived in the query; R11 — nonexistent target now 404s, real-but-unreported target is a 200 empty state |
| `/admin/billing` | `/admin/billing` | param rename | R7/R10/S7 — `userId`→`user`, uuid→short, client-read→server-read (it is a bookmarkable deep link, not a handoff) |
| `/admin/users/<uuid>` | `/admin/users/<short>` | rename | R4/S9 — the last uuid page segment dies; user rows get short ids |
| `/admin/users/<uuid>/chats` | `/admin/users/<short>/chats` | param→path | R4 for the id; R1/S7 — `?chat=` selected a resource, becomes the `/<chatRef>` child |
| `/admin/usage` | `/admin/usage` | keep | URL keeps; R12/S5 — filters graduate into the query (+`user=<short>`) |
| `/admin/char-models` | `/admin/models` | rename | R3 — internal jargon out of the path; the collection is "models" |
| `/admin/prompts` | `/admin/prompts` | keep | R1/R3 |
| `/admin/prompts/<task>` | `/admin/prompts/<task>` | keep | R4 — task enum is a legal id format |
| `/admin/promo` | `/admin/promo` | keep | R1/R3 |
| `/admin/promo/<short>` | `/admin/promo/<short>` | keep | R1/R4 |

## 14. New URLs the scheme requires

| URL | renders | group / gates |
|---|---|---|
| `/i/<short>` | The published-image page — the lightbox promoted: full image, prev/next within its character's gallery (context resolved server-side via `published-images.ts`'s one image→character resolver), link up to `/c/<id>`, own canonical + the existing OG kind `i`. No slug — images have no name | `(public)` — 18+/onboarding + `PublicShell`; **new `/i/` prefix in `proxy.ts`**; root consent gate applies as everywhere |
| `/images/<short>` | The private image viewer (2026-08-23): one of your images full-size, ‹ › + filmstrip over your whole library, ✕ back to `/images`; the published pill links out to `/i/<id>?from=m` | `src/app/images/layout.tsx` — auth + 18+/onboarding for the whole `/images` tree (the `/chats` shape); `(index)/layout.tsx` = `AppShell`, `[ref]/layout.tsx` = `RailShell`; owner-scoped 404 |
| `/ideas/new` | The Spark screen (one-sentence idea; today `/characters/new`) | `(app)` — auth + 18+/onboarding + `AppNav` |
| `/ideas/<short>/spark` | The Spark screen re-opened on an existing idea's sentence (today `/characters/new?from=`) | `(app)` — same |
| `/admin/users` | The user table (today rendered at `/admin`) | `(app)` + `requireAdmin()` |
| `/admin/users/<short>/chats/<short>` | The chat viewer with that chat open (today `?chat=`) | `(app)` + `requireAdmin()` |
| `/admin/moderation/<kind>/<short>` | Reported-target detail (today `/admin/moderation/item?kind=&id=`); `<kind>` = the 7-value `COMMUNITY_TARGET_KINDS`, verbatim | `(app)` + `requireAdmin()` |
| `/admin` (stub) | 308 → `/admin/users` | `(app)` + `requireAdmin()` before redirecting |
| `/i` | The global image gallery — the `i` namespace index (today `/gallery`; the `CHAR_GALLERY` flag still gates it as a 404) | `(public)` — 18+/onboarding + `PublicShell`; the new bare-`/i` + `/i/` proxy entries REPLACE the `/gallery` ones |
| `/c`, `/t` (roots) | 308 → `/` (rule 2) | both bare roots already pass the proxy (`pathname === "/c"` / `"/t"` in `isPublic`) |

Route-group consequences of the moves (the §13 rows): the `/chats` tree
becomes `src/app/chats/` with a `layout.tsx` carrying auth + 18+/onboarding
(as `chat/layout.tsx` does today) and two child layouts — standard `AppNav`
shell for the index + `/chats/import`, rail variant for the rooms. `/ideas`
and the renamed `/characters` pages stay in `(app)` (gates unchanged).
`/settings/connection` moves inside `(app)/settings/` (keeps `(app)` gates,
gains the settings layout). Nothing moves into or out of proxy-public except
the new `/i/` prefix.

## 15. Judgement calls

1. **`/i/<id>` standalone vs `/c/<id>/images/<imgId>` nested.** Chose
   standalone. Nesting keeps the ownership hierarchy visible but reinstates
   the two-ids-that-must-agree failure mode (§8.1's core defect) and fights
   the `[[...slug]]` catch-all on `/c`. The image→character edge is already
   single-sourced server-side, so the parent belongs in the page body, not the
   URL. `/i` also finally gives OG kind `i` its 1:1 page namespace (R3).
   Accepted cost: `/i` sits near `/img/<hash>` (bytes); they are different
   things and the one-letter/word split (R3) is the disambiguator.
2. **Keep the single-letter public prefixes vs spell them out.** Kept. The
   expansion candidate (`/characters/<id>` public) collides head-on with the
   private `/characters` namespace — one namespace, two gate postures, which
   is exactly the route-group trap. The letters buy brevity on the most-copied
   URLs *and* structural public/private separation.
3. **`?version=` stays a query vs `/p/<id>/versions/<seq>`.** Stayed. A
   version is a historical representation of the same persona (R6's line), it
   has no OG card of its own, and a path form would fight the slug catch-all.
   It keeps identity-bearing 404 semantics (R11).
4. **Merge `/characters/archived` vs keep the page.** Merged to
   `?status=archived`. The counter-argument — the archived view has different
   row actions (restore/delete) — describes row state, not a different
   resource collection. `/admin/moderation?status=` already models the same
   shape as a filter.
5. **`/admin/analytics` tabs stay query while `/admin/analytics/characters`
   is a page.** Kept both. The tab is a section of one dashboard (view
   state); the rankings page is a drill-down resource with its own filters.
   The near-collision (`?tab=characters` vs `/characters`) is real but the
   alternatives are worse: promoting tabs to paths collides with the rankings
   pages; renaming tab values forks the union (R8).
6. **Analytics drilldown ids stay free text.** Verified: the key is
   `coalesce(character_name, character_id)` (`admin-analytics.ts`) — clones
   grouped by name, deleted characters included. A short ref cannot address
   that bucket; forcing one would break the aggregation. Explicit R4
   carve-out rather than a violation.
7. **Redundant parent segments in `/chats/<c>/<t>` and `/studio/<c>/<s>` vs
   leaf-only URLs.** Kept the hierarchy — it powers the delete-segment chain
   (R2) and the two surfaces mirror each other. New policy: the leaf id
   resolves; a wrong-but-valid parent 308s to the canonical pair (same
   posture as slugs). Today `/chat/[id]/[chatId]` resolves both refs
   independently and **never cross-checks that the chat belongs to the
   lineage** (`chat/[id]/[chatId]/page.tsx` — both userId-scoped, so no
   leak, but a mismatched pair renders rather than correcting; what
   `ChatRoom` does with the mismatch is unverified).
8. **`/start/<id>` survives as a GET with side effects.** A verb URL that
   clones on visit violates R5's spirit, but it is the mechanism that lets
   one share link survive login → onboarding → clone → land, and both its
   redirect chain and its closed `to` set are correct. Sanctioned singleton,
   named in R5.
9. **`/studio` auto-redirect for returning users.** Recommend removal (home
   always renders; resume becomes a card). An index URL that unpredictably
   redirects away fails "a URL renders the same page" and hides the only
   browse surface. Judgement, not a URL-shape change — noted here because it
   is state-dependent routing.
10. **`/admin/users/<short>` requires minting short ids on the better-auth
    `user` table.** The alternative (keep uuid, admin-only surface) preserves
    §8.9 forever and keeps internal PKs in Discord webhook deep links. Chose
    the mint; it is the only schema change the whole scheme needs.

    **DEFERRED at implementation (2026-08-21), and this is the one part of the
    scheme that did NOT ship.** `user` is a Better Auth-owned table: its columns
    are created by `@better-auth/cli migrate`, not by a Drizzle migration
    (CLAUDE.md § Database), so adding `short_id` is a deliberate decision about
    a table the app does not own — a backfill for every existing row, a
    uniqueness index, and a resolution path that has to keep accepting uuids
    until every stored deep link (Discord billing alerts, the moderation audit's
    `?admin=`) has aged out. Nothing else in the redesign depends on it.

    So `/admin/users/<uuid>`, `/admin/users/<uuid>/chats[/<chatId>]`,
    `?user=<uuid>` and `?admin=<uuid>` still carry uuids, and §8.9 survives —
    scoped now to the three admin surfaces instead of the whole platform. Every
    one of those URLs is emitted by a builder (`adminUserUrl`,
    `adminUserChatsUrl`, `adminBillingUrl` in `app-urls.ts`), so the mint, when
    it happens, is a change to those functions plus the resolvers behind them,
    not a sweep of call sites.
11. **`chat_message` stays underscored in `/admin/moderation/<kind>/<id>`.**
    A hyphenated URL alias would be a second parallel list of the union
    (fragility rule 5). Verbatim union values win over URL aesthetics.
12. **Not changed, deliberately:** `/terms` + `/eighteen-plus`
    (consent-exempt by exact pathname — any rename edits `EXEMPT_PATHS` and
    buys nothing); the auth-flow URLs; `/favorites`/`/inbox`/`/images` as
    private root words; `?enroll=2fa` (renders a distinct prompt — page
    state, so a param, not a fragment); `/inbox`'s mark-read-on-visit (page
    semantics, out of scope for URL shape); `#`-fragment set (all true
    anchors, R13).
13. **~~Unverified~~ — all four ANSWERED during implementation (2026-08-21);
    the table is in [`url-redesign-backlog.md`](url-redesign-backlog.md).**
    A mismatched character/chat pair **404s** (`chat-room.tsx:62`) rather than
    rendering a confused room — which exposed that judgement 7's
    "wrong parent 308s to the canonical pair" is NOT implemented (backlog
    item 3). `/studio` home was indeed unreachable for a returning user, and
    now always renders (§15.9 shipped). The queue's kind filter and the item
    page's kind set are byte-identical: both import the same
    `COMMUNITY_TARGET_KINDS` (7 values incl. `bio`, no `account`), so they
    cannot drift. No OG card exists for a historical persona version — `/og`'s
    `p` card keys off the persona public id alone, as assumed.
14. **`/i` as the gallery vs keeping `/gallery`** (supersedes the earlier
    "keep" verdict). Chose `/i`: the gallery is the browse surface of the
    image namespace, and rendering it at the namespace root removes rule 3's
    only content-page exception, completes `/i/<id>` → `/i`, and sets the
    pattern the backlogged user-discovery page will want at `/u`. "Gallery"
    survives as the nav LABEL, not a path — and never as an API path: a
    future feed endpoint is `GET /api/community/images` (the resource is
    published images; "gallery" is presentation). Accepted cost: bare `/i`
    reads worse aloud than `/gallery`; gallery links are clicked and
    unfurled, not dictated.
15. **The publish wall (rule 16) — how true it is today.** Verified: the
    ShareSheet mounts only on `/c` `/s` `/p` `/u` and documents its `path`
    prop as builder-minted; the only copy-link on private surfaces is inside
    the publish flows (`publish-chat.tsx`, `publish-persona.tsx`), rendered
    after success and copying the publish API's returned public URL; story
    publishing is fail-closed on unpublished pieces ("isn't in the public
    catalog, so this chat can't be published yet"). The other clipboard
    writers (2FA codes, promo codes) copy no URLs. The residual channel is
    the address bar — uncontrollable by design, and defused by the id split
    (public short ≠ private short), owner-scoped 404s, and the OG route's
    live-public-only rendering. So the invariant holds by construction;
    rule 16 exists to make it survive the next share control.

## 16. Blast radius

An inventory, not a schedule.

**URL builders (the redesign's real diff):**
- `src/lib/community/urls.ts` — `GALLERY_PATH` becomes `/i`;
  `characterImageUrl` (`?img=`) deleted,
  replaced by an `/i/` page builder; `startUrl` emits `?version=`; section-
  sort param names (`stories/comments/highlights/chats`) become exported
  constants if links spell them.
- `src/lib/app-urls.ts` — `chatUrl` → `/chats/`; `characterEditorUrl` drops
  `/edit`; `creatorIdea*Url`/`castMemberUrl` → `/ideas/*`; new
  `charactersUrl` (ex-library), `importUrl` (`/chats/import`),
  `connectionUrl` (`/settings/connection`).
- `src/lib/auth/auth-paths.ts` — unchanged (`AGE_RESTRICTED_PATH`,
  `ENROLL_2FA_PATH` both survive verbatim).
- The five query-string serializers (§8.10) collapse into
  `buildSearchParams`.

**Gating & routing:**
- `src/proxy.ts` — add bare `/i` + the `/i/` prefix (public) and retire the
  `/gallery` entries. No other allowlist change:
  every rename/move stays on its side of the session wall.
- `src/components/consent-gate.tsx` — `EXEMPT_PATHS` untouched (`/terms`,
  `/eighteen-plus` keep their exact pathnames).
- Route groups — new `src/app/chats/` tree (gate-carrying layout + two shell
  variants, §14); `(app)/characters/*` restructure (bare-member editor,
  `new`, `?status=` merge); new `(app)/ideas/*`; `(app)/settings/connection`;
  `(public)/i/[id]`; admin: `users` index page, `moderation/[kind]/[id]`,
  `char-models`→`models` directory rename; delete `start`-style stub for
  `/admin` (redirect). Each moved page re-states its gates via its new
  layout per the route-group trap — the §14 table is the checklist.

**Public metadata & share surface:**
- `/og/[kind]/[id]` — kind set `c s p u i g t` unchanged; `i` now has a page
  namespace behind it. Canonical/OG metadata moves from the `?img=` branch of
  `/c` into the `/i` page.
- `src/app/sitemap.ts` + `src/lib/community/sitemap.ts` — today emits
  characters, stories, personas, profiles (verified; no image entries): add
  `/i/` entries for live published images; the `/gallery` static path
  becomes `/i` (still flag-conditional). OG kind `g` survives as the index
  card of the `i` namespace (id = sort, unchanged).
- `src/app/robots.ts` — no change (allow-all + sitemap pointer).

**Navigation & inbound links:**
- `AppNav` (three mounts — `(app)/layout.tsx`, `PublicShell`, chat rail):
  Library → `/characters`, Gallery → `/i` (label unchanged),
  import/connection entries, chats link unchanged in spelling but new tree.
- Emails: password reset (`/reset-password?token=` — unchanged),
  verification `callbackURL`s (`/login`, `/settings/billing` — unchanged),
  low-balance (`/settings/billing` — unchanged), priority-report (target
  public path — lightbox targets become `/i/<id>`).
- Webhooks/alerts: Discord billing alert deep link →
  `/admin/billing?user=<short>`.
- Payment returns: Stripe/NOWPayments `returnPath`s (`/settings/billing`,
  studio room) unchanged; `withTopupOutcome` unchanged.
- OpenRouter PKCE `callback_url` → `<origin>/settings/connection` —
  **provider-side dashboard config change**, not just code.
- Share intents (X/Reddit) — pick up new canonical URLs from the builders.

**Data:**
- Mint `short_id` on the better-auth `user` table (the scheme's only schema
  change) — populated for all rows, used by `/admin/users/*`, `?user=`,
  `?admin=`.

**Guards & tests:**
- `scripts/community-url-guard.mjs` (`test:community-urls`) — literal list
  re-pointed at the new builders; hand-built `/chats/…`, `/ideas/…`, `/i/…`
  literals become failures.
- `test:route-guard` — new admin pages (`/admin/users` index,
  `moderation/[kind]/[id]`) must show `requireAdmin`; allowlist review for
  the moved trees.
- Redirect/canonicalization tests — the carry-all-query 308 policy (R9)
  needs one shared helper + tests replacing the three per-page behaviors
  (§8.4).
- Runtime probes across user states (logged-out / un-onboarded / minor /
  onboarded / admin / admin-sans-2FA) for every moved route — the
  route-group trap's verification bar.
