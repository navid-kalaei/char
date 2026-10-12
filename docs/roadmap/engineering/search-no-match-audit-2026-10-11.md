# Search boxes with no match: audit (2026-10-11)

Status: ⚠ **OPEN**. Investigation only, nothing fixed yet.

**Owner report:** on a page with a search box, a query that matches nothing
should show "no match found" plus a button to create a new entry. Instead
nothing seems to happen and unrelated entries stay on screen.

**Method:** every text search box in `src/` (14) was driven on a separate dev
server (`:3030`, own `NEXT_DIST_DIR`) as the QA account
(`nav-qa-step2@local.dev`), typing a query that matches nothing (`zzqxv`) and
reading the page after the debounce. Server routes were also called directly:
`GET /api/characters?q=zzqxv` and `GET /api/ideas/library?q=zzqxv` both return
`{"items":[],"total":0}`, so every server-side search filters correctly.
The problem is only in what the client shows.

The pattern to copy is the `/studio` finder (`src/components/studio/studio-finder.tsx`):
a count for each section ("MY CHARACTERS · 0 MATCHES"), a "No character named
'…' yet." line, and a "+ Create a new character" row (Enter also opens
`/ideas/new`).

---

## S1 — Memory drawer: no "no match" state (confirmed bug)

`src/components/memory-drawer.tsx` (chat room → Memory → 🔍)

- The filter (`matches`, ~L276) runs over Cast, Places and Facts only.
- `MemorySection` returns `null` for an empty list (~L734). When nothing
  matches, all three sections disappear and **no message is shown**.
- What stays on screen is the Scene card and the authored-lore footer
  ("Sander Yeo · 4, from the character"), and **the search does not filter
  either of them**. To the user it looks like the search did nothing, and the
  only things left have nothing to do with the query.
- The drawer already has a "+ Remember" form (`RememberForm`), which would be
  the natural create action for the empty state.

Reproduce: `/chats/k8u8tjrpe38j/prs9iv3eiu35` (the QA account's Sander chat)
→ Memory → search → type `zzqxv`.

## S2 — List pages: "no match" shown, but no create action

These show a correct no-match message. None of them offers a "create new"
action:

| Surface | File | What a query with no matches shows |
| --- | --- | --- |
| `/characters` | `src/app/(app)/characters/(index)/library-grid.tsx` | "No characters match '…'" + Clear search |
| `/ideas` | `src/app/(app)/ideas/ideas-index.tsx` | "No ideas match '…'" + Clear search |
| `/chats` | `src/app/chats/(index)/chats-view.tsx` | "No chats match '…'." |
| `/` Discover | `src/components/discover/discover-feed.tsx` | "No characters match '…' yet." |
| Studio session character picker | `src/components/studio/studio-character-picker.tsx` | "No matches." under each section |
| Studio community browse | `src/components/studio/studio-community-browse.tsx` | "No matches." |
| Studio home community grid | `src/components/studio/studio-home.tsx` | "No matches." |

Owner decision needed: which of these should get a create action, and what
"create" means on each (new character → `/ideas/new`, new idea → `IDEA_NEW_PATH`,
new chat → ?). For a public catalog like Discover or Studio community, a create
button may not make sense.

## S3 — `/s` Stories: typing does nothing until Enter

`src/components/community/stories-toolbar.tsx`. Built this way on purpose: the
URL is the source of truth, the input is uncontrolled, and the form submits on
Enter. While the user types, the old results stay on screen, which looks like
the bug in the owner report. After Enter it correctly shows "No stories match '…'."
The only list page that doesn't search as you type. The fix is a debounced
`router.replace`, or a visible hint that Enter is needed.

## S4 — `/studio`: the page under the finder is never filtered

The finder dropdown handles no matches correctly (see above), but the page
underneath it (My characters, Recent work, From the community) is not tied to
the query. It keeps showing every card behind the dropdown. That may be fine
because the dropdown covers it. Listed because it matches "I still see
unrelated entities".

## Checked and fine (no action)

- Model pickers: `src/components/model-picker-dialog.tsx`, `src/components/ui/model-select.tsx` ("No models match '…'")
- `/settings/usage` (`src/components/usage/usage-table.tsx`): "No usage recorded for these filters yet."
- Admin: users table, billing user search, admin chat viewer ("No users match", "No matching users", "No matches")
- Chat import character choice is a native `<select>`, not a search box.
- `/lorebooks`, `/personas`, `/images` have no text search.

## Open question

On this dev data, every list page behaved correctly. If the owner saw
unrelated rows on a list page (not the memory drawer), get the page and the
query. It may only reproduce with their data or on a phone.
