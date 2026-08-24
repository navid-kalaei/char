# Humane URLs on the private surfaces (short-id refs, no legacy)

Community architecture §7.1 gave every **public** share target a humane URL:
~12-char ids from an unambiguous alphabet plus a decorative, id-canonical slug.
This feature (2026-08-03) extends the same posture **inward** to the signed-in
surfaces — and, by owner decision the same day, retires UUID URLs entirely:
the short id is the ONLY form the pages resolve.

| surface | URL |
| --- | --- |
| chat room | `/chats/xx7wh8wcqvm9` · `/chats/xx7wh8wcqvm9/k3m2p4q8r7s9` |
| character pages | `/characters/xx7wh8wcqvm9/edit\|lore` (`…/images` retired — generation lives at `/studio/<ref>`) |
| creator idea | `/ideas/<ideaRef>` (`creator_idea.short_id`) · index at `/ideas` |
| creator cast | `/ideas/<ideaRef>/cast` — the idea's finish line |
| cast member sheet | `/ideas/<ideaRef>/cast/<memberRef>` (`creator_cast_member.short_id`) — a member whose idea ≠ the path's idea is a 404, never a redirect (canonical-URL rule) |
| persona editor | `/personas/<short>` |
| lorebook editor | `/lorebooks/<short>` |

The creator's API tree mirrors the pages at `/api/ideas/…` — the API cutover
the same day moved it out from under `/api/characters/`, so page and API agree
(detail, `deal`, `cast` commit, and the member's `card` / `look` / `portrait` /
`portraits` / `avatar` / `sections/<key>/reroll|retry|restore`). The character's
own refs (`characterRef`, internal lineage id) never appear on the creator wire
until the member is READY — an unborn character cannot be addressed at all
(birth-at-ready; see `docs/architecture/data-storage.md` §creator).

A UUID (or any other non-alias ref) in these URLs is a plain 404, exactly like
a ref that doesn't exist. There is no redirect layer.

## Design (ref column, internal keys untouched)

- **The UUID PK stays the internal key everywhere** — FKs, advisory locks,
  doc-store keys, API params, and client→API calls are untouched. The humane id
  is a `short_id text NOT NULL UNIQUE` column on `character_lineage`, `chat`,
  `persona` and `lorebook` (migration `0041`, DO-loop backfill) — and on
  `generated_image`, whose short id is what `/api/images/<ref>` takes and what
  the private viewer `/images/<ref>` resolves (`myImageUrl`). Only the PAGE
  URL layer speaks short ids.
- **One generator.** `src/lib/short-id.ts` (moved from `community/public-id.ts`)
  mints for both the published_* PKs and the private refs: 32-char alphabet
  (no `0/O/1/l`), 12 chars, DB unique constraint as the only arbiter. Private
  creates do not retry a collision (~1e-11 at any realistic scale) — the failed
  request is the retry.
- **Resolution is by stored value, userId-scoped.** Each domain exports a
  resolver (`resolveLineageRef`, `resolveChatRef`, `resolvePersonaRef`,
  `resolveLorebookRef`) matching `short_id = ref` under the session `userId`
  (fragility rule 6 — someone else's ref is null, same as a missing one).
  Internal id → short lookups go through the domain reads (`getLineage`,
  `getPersona`, `getLorebook`, the session's own `shortId`), never the
  resolvers.
- **Every emitter hands out short refs natively** — there is no fallback layer
  to lean on:
  - **No view type carries a `shortId` field beside its `id` any more.** For
    `Persona`, `Lorebook`, `LorebookEntry`, the studio session/turn, the
    generated image and the comment, the `id` **is** the ref (API cutover,
    2026-08-21); `Character` joined them in the follow-up that closed F7, and
    `GeneratedImageView` carries `characterRef`. Chats keep the split
    *explicitly* rather than by accident: `ChatSession` is the INTERNAL domain
    object (uuid `id` + `shortId`) and `ChatWire` is what crosses the boundary,
    with one `id` that is the ref — the studio two-type shape
    (`StudioSessionRow` / `studioSessionWireSchema`), since a chat is genuinely
    both an internal object (extraction, summarisation, billing, advisory
    locks) and a wire payload. `chatToWire()` is the single place the uuid is
    dropped.
  - **The counterpart maps are ref-keyed at the PRODUCER.**
    `getResumeChatMap`, `getResumeInfoMap` and `getActiveChatMap` return
    `Map`s keyed by character ref and valued with a chat ref (`ResumeInfo`
    carries `chatRef`); `listPublishedSourceRefs`, the studio activity and
    image-count maps and the lorebook junction (`Lorebook.characterRefs`) do
    the same. That is deliberate: a map keyed in one id space and read in the
    other compiles fine and returns `undefined`, and the read sites `?? id` the
    miss into a rendered raw id. Fixing it at the producer — inside functions
    the suites cover — beats fixing it at each page, and `Map` over `Record`
    means `x.get(c.id)` forces a human onto the line the day a currency flips,
    where `x[c.id]` would compile forever.
  - Create/clone/import API responses include the ref (`POST /api/characters`,
    `…/clone`, `/api/chats/import/*`, chat creation, chat-import commit
    outcomes, persona/lorebook creates).
  - The chat room tree threads a `characterRef` prop (page → ChatPanel →
    ChatMenu/HistoryDropdown/MemoryDrawer). The `editRef`-beside-`id` split the
    list actions used to carry is gone: one ref prop now serves the link AND the
    API call, because since the API cutover both take the same id.
  - `/start` resolves the clone's ref before redirecting; fork/remix APIs
    return short-ref URLs.
- **No slugs on private URLs.** In `/chats/[id]/[chatId]` a name-slug is
  grammatically ambiguous with the chatId segment, and private editors aren't
  share targets; the slug's memorability job is done by the public pages.

## What retiring legacy URLs costs (accepted by the owner)

- Pre-change bookmarks/browser history with UUID URLs 404.
- Legacy pre-lineage chats (null `lineageId`, resolved via the old cardId shim)
  are no longer reachable by URL — the owner re-imports if needed.
- The destructive migration **rollback round-trip** (`test:rollback`, 0041 down
  → up) re-mints every alias; fine on the throwaway CI DB it's documented for,
  but running it against a dev DB rotates that DB's URLs.

## URL emission & tests

`src/lib/app-urls.ts` is the private twin of `community/urls.ts` — `chatUrl()`,
`characterEditorUrl()`, `personaEditorUrl()`, `lorebookEditorUrl()` — and the
static guard (`npm run test:community-urls`) fails any hand-built
`/chats/… /characters/… /ideas/… /personas/… /lorebooks/…` template outside it.

`npm run test:short-ids` (in the CI DB list): mint-shape, short-resolves /
UUID-does-NOT-resolve, cross-user isolation for all four tables, alias
stability across the chat metadata upsert, and refs carried on store reads.
Runtime probes: short → 200, UUID → 404, wrong-user ref → 404, `/start` →
`/chats/<short>` directly.
