# Homepage & Character Discovery — UX/UI Plan

> Working notes and suggestions for making the character homepage (`/`,
> `src/app/(public)/page.tsx`) a beautiful, engaging discovery experience that
> makes users *want* to explore and keep searching until they find the right
> character.
>
> Status: ideation / proposal. Nothing here is implemented yet — pick what you
> want and we'll build it in slices.

---

## 0. The core problem

The homepage currently merges the user's own characters and the public library
into **one undifferentiated, alphabetically-sorted grid**
(`src/app/(public)/page.tsx:106-120`). With tens of characters this becomes one
long, flat wall of cards with no hierarchy — it reads as an "endless scroll"
and a "database dump" regardless of the actual count.

**The fix is not pagination or limiting the count — it's structure, hierarchy,
and progressive disclosure.** A page feels great when it has a narrative and
always dangles a reason to click "just one more."

### What is NOT actually a problem (verified in code)

- **Image flooding** — avatars use `<img loading="lazy">`
  (`character-portrait.tsx:49`), so only on-screen cards fetch their art. Tens
  of cards do **not** cause a request flood.
- **Avatar caching** — the public-avatar route sets
  `Cache-Control: public, max-age=3600, stale-while-revalidate=86400`
  (`api/public-avatar/[id]/route.ts:17`).
- **DOM size** — tens (even low hundreds) of cards render fine; no
  virtualization needed at this scale.

### What IS a real (but separate) cost

- The homepage is `force-dynamic` and **uncached** (`(public)/page.tsx:16`,
  `characters.ts:10-13`). Every visit re-reads and re-parses the **entire**
  public library from SillyTavern server-side. The public set is admin-curated
  and changes rarely, so **caching `listPublicCharacters()`** (even a short
  revalidate window) is the highest-value performance fix — more so than
  pagination.

---

## 0.5. Information architecture: where do a user's characters live?

> **This is more foundational than the visual polish below.** It decides which
> surface is `/`, where custom-created characters belong, and where the user
> goes to pick someone to chat with. Settle this *before* layering on hero/rows/
> search, because where those features live depends on it.

### The core tension

Today there is **no dedicated "my characters" page**. The nav's first item,
"Characters," points to `/` (`components/app-nav.tsx:22`) — the *public*
homepage that **merges** the user's own cards and the public library into one
alphabetical grid (`(public)/page.tsx:106-120`). So a user's custom-created
characters live *only* on the public landing page, tagged "Yours" and
interleaved with public cards.

One route is doing two opposite jobs:

| Job | Wants to be… |
| --- | --- |
| **Public discovery / landing** | Big, growing, eye-catching, optimized for *exploring* others' characters |
| **The user's personal library** | Owned, stable, fast to return to, custom characters *front and center, never diluted* |

Merge them and, as the public library grows (especially once publishing lands),
the user's own creations become **needles in a haystack**.

### Recommended structure: split into two surfaces

1. **`/` → "Discover" / Home** — the public catalog + all the exploration polish
   below (hero, themed rows, search). For logged-in users, optionally a slim
   **Continue** strip at the top.
2. **`/library` (or `/characters`) → "My characters"** — the user's **own**
   characters only; their workspace, never mixed with public cards. Nav becomes
   two items: **Discover** and **My characters**.

Lighter-weight alternatives if a full split is too much now:
- **Tabbed single page**: `/` with "Mine" / "Discover" tabs (cheaper, but the
  two jobs still compete for the same default view).
- **Invert the default**: make the personal library the logged-in home, with
  discovery as a clearly-labeled "Browse the library →" destination (good if
  char is primarily a personal tool).

The driving question: **is char primarily a personal character workspace, or
primarily a discovery destination?** That answer decides which surface is `/`.

### The unified roster: how the user picks a character to chat with

Splitting Discover from My Library does **not** fragment the "who do I chat with
now?" view — because of how taking a public character works:

- `clonePublicCharacter` (`public-library.ts:74-90`) **copies** a public card
  *into the user's own ST library* (same path as a file import). Once "taken," a
  public character *becomes one of the user's own characters*; it physically
  lives in `listCharacters(userId)`.

So everything chat-able converges into one bucket. The governing rule:

> **Anything you can chat with lives in "My characters." Origin
> (created / imported / saved-from-public) is just a *badge*, not a separate
> location.**

| Surface | Contains | Purpose |
| --- | --- | --- |
| **Discover** (`/`) | Public characters the user **doesn't own yet** | *Acquire* — browse, then "take" |
| **My characters** (`/library`) | **Everything owned** — custom + imported + saved-from-public | *Choose & chat* — the unified roster |

```
Discover (/)              →  take a character  →  copied into…
                                                      │
                                                      ▼
My characters (/library)  =  custom + imported + saved-from-public
   ├─ Continue        (active chats — fastest re-entry, getResumeChatMap)
   ├─ everything else (one searchable/sortable grid; origin = badge only)
   └─ Archived
```

Refinements that make this seamless:
- **Mark "saved" cards in Discover** — a public character already in the user's
  library shows **"Saved ✓"** and links straight to chat (don't let them
  re-clone). The homepage already dedupes owned vs public
  (`(public)/page.tsx:103-118`); carry that into the split.
- **Provenance as a badge, not a bucket** — show "Saved from library" vs
  "Created by you" on cards, but keep them in **one** searchable grid.
  Sub-grouping by origin is optional polish; the unified flat list is the
  must-have.
- **Continue strip everywhere** — the fastest "pick who to talk to again" draws
  from this same roster and belongs at the top of both Home and My characters.

---

## 1. Lead with a hero, not a grid

Open the page with **one large, cinematic featured character**:

- Full-bleed / large card art, character name, a one-line hook, and a prominent
  "Start chatting" button.
- Rotates — daily, or random per visit — so the top of the page feels alive.
- A grid says "database"; a hero says "look at *this* one." The card art is the
  product's best visual asset; make it big.

---

## 2. Themed rows (Netflix / Spotify style)

Replace the single grid with several **horizontally-scrolling rows**, each
telling a small story and acting as a different "doorway":

- **🔥 Trending now** — powered by PostHog open/chat events (already tracked via
  `components/track-character-open.tsx`).
- **✨ New this week** — recently added cards.
- **🎭 Because you chatted with [X]** — characters sharing traits/tags with one
  the user already used.
- **🌙 Staff picks** — admin-flagged in the public-library account.
- **One row per popular tag** — "Fantasy", "Sci-fi", "Romance", "Mentors", …

Horizontal scroll caps vertical page height **and** signals "there's more
sideways," which invites exploration. This is the single biggest lever for
"explore more."

---

## 3. Sectioned layout instead of one wall

Even without full themed rows, split the merged grid into meaningful sections
with headers and clear hierarchy:

- **Continue** — characters the user has active/resumable chats with (shown
  first; this is what a returning user wants). Resume map already exists
  (`getResumeChatMap`).
- **Your characters** — the rest of the user's own library.
- **Discover** — the public library.

Instant hierarchy; the page gains a narrative instead of being a list.

---

## 4. Make tags the rabbit hole

Tags/traits are the exploration graph and are **already stored and displayed**
on every card.

- Make every trait chip **clickable** → "show me everything like this."
- Click "Fantasy" → filtered view → spot a card tagged "Adventure" → click that
  → three hops deep without meaning to. That chain is the discovery loop.

---

## 5. Variable reward: "Surprise me"

- A prominent **🎲 Surprise me / Shuffle** button that drops the user into a
  random character. Unpredictable novelty removes choice paralysis and rewards
  curiosity.
- A **Discover feed that reshuffles each visit**, so the page never looks the
  same twice.

---

## 6. Social proof creates pull

Lightweight signals that make a character look worth opening:

- **🔥 Popular / Trending** badges (from aggregated PostHog opens).
- Chat counts ("1.2k chats", "Chatted with today"). Per-user real chat counts
  already exist (`(public)/page.tsx:92-98`); cross-user popularity needs PostHog
  aggregation.
- **New** badges on recent additions.

People want what others want; a "busy"-looking character begs to be opened.

---

## 7. Search that invites instead of waits

A blank search box is a dead end. Make it active:

- Big, inviting placeholder: *"Search 200+ characters — try 'detective',
  'space', 'cozy'…"*
- **Suggested / popular search chips** under the box as one-tap entry points.
- **Live results as you type** (pattern already exists in
  `app/(app)/chats/chats-view.tsx:38-65`).
- **Helpful zero-result states** that suggest alternatives ("No 'pirate' yet —
  try 'adventure'?") so a dead search becomes another doorway.
- Sticky search/sort bar at the top; sort options: Recently used / Newest / A–Z.

---

## 8. Infinite scroll for the Discover feed

- For the **public discovery feed specifically**, infinite scroll beats
  pagination for engagement — no "end of page" decision point that makes people
  stop; it just keeps flowing.
- Keep **Continue** and **Your characters** finite and tidy; only the discovery
  feed should feel endless.
- Cheaper hedge if not doing infinite scroll: a **"Show more"** soft cap (render
  first ~24–40, button reveals the rest). No lost state, shorter initial page.

---

## 9. Sensory polish ("premium" feel)

- **Motion**: cards fade/slide in as they enter view; gentle hover lift (already
  have `-translate-y-0.5` on cards — lean into it).
- **Rich card art**: gradient scrim + hover preview of the blurb / first line so
  users get a taste without committing.
- **Consistent card heights** (avatars already use fixed `aspect-[3/4]`) so rows
  align cleanly.
- **Skeletons on load** — reuse `components/loading-skeletons.tsx`.
- **Warm, confident color story** in the hero and section headers.
- **Friendly empty/zero states** (partly present at `(public)/page.tsx:145`).

---

## 10. The psychology, in one line

**Hierarchy** (themed rows/sections) + **novelty** (shuffle, reshuffled feed) +
**social proof** (trending/counts) + **frictionless next step** (clickable tags,
infinite scroll) = a page that always has a reason to click again.

---

## Suggested build order (most "wow" per effort)

0. **Decide the IA first (§0.5)** — Discover vs My Library split, and confirm the
   unified-roster model. Foundational: it determines which surface is `/` and
   where everything below lives. Don't skip.
1. **Hero spotlight + themed horizontal rows** — transforms list → destination;
   the change users feel the moment they land.
2. **Clickable trait chips → filtered discovery** — builds the rabbit hole using
   data already stored.
3. **Active search with suggestion chips + sort** — turns finding into part of
   the fun.
4. **Sectioned layout** (Continue / Yours / Discover) — adds hierarchy.
5. **Show-more cap or infinite scroll** on the Discover feed — kills the long
   scroll feeling.
6. **(Perf) Cache `listPublicCharacters()`** — biggest bang-for-buck server fix
   at this scale; pairs naturally with the above.
7. **(Phase 2) Trending / social-proof badges** — once PostHog open events are
   aggregated.

---

## Appendix A — Where this sits in the broader roadmap

From an earlier whole-product gap scan, the top next steps were:

1. Character discovery / search / filtering (homepage is alphabetical only) —
   **this document**.
2. Self-serve public-library publishing (today it's a manual, admin-curated
   shared account via `PUBLIC_LIBRARY_USER_ID`; users can't publish their own
   characters). Pairs with discovery: publishing makes the library grow,
   discovery makes a grown library usable.
3. Memory controls UI (summarisation + vector recall work but are invisible /
   untunable to users).
4. Mobile + accessibility polish on chat (desktop-biased side-rail layout,
   hover-revealed actions).
5. Chat branching / rewind (biggest missing SillyTavern power-feature; large
   effort — defer until the social/discovery loop is solid).

## Appendix B — Glossary (chat branching & rewind)

- **Rewind** — jump the conversation back to an earlier message to take a
  different path. char has a *destructive* version today: `deleteFrom(index)`
  (`chat-panel.tsx:226`) deletes a message and everything after it. True rewind
  is *non-destructive* — later messages survive on a side path.
- **Branching** — a chat becomes a tree of alternate timelines instead of one
  line.
  - **Swipes** — local variants of a single reply you flip between (◀ 2/4 ▶).
    char's `regenerate()` (`chat-panel.tsx:206`) currently overwrites the old
    reply instead of keeping it — so it's a swipe with no memory. The greeting
    carousel `cycleGreeting()` already proves the swipe UI pattern.
  - **Checkpoints / branches** — a global fork of the whole conversation from a
    chosen message, saved as a separate explorable timeline.
- **Why large effort**: chats are stored as a *flat linear array*
  (`src/lib/chats.ts`). Branching needs a *tree* model (parent pointers, sibling
  variants, a "current path" head) touching storage, the chat API, and the UI.
  Swipes alone (retain prior rolls, no full tree) are a medium-effort subset and
  a cheaper entry point.
