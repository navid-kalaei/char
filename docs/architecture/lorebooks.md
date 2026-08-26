# Lorebooks — how lore reaches a chat, and how it binds to a character

*Current truth as of 2026-06-29. Design rationale + roadmap:
[`docs/archive/memory/memory-and-dynamic-characters.md`](../archive/memory/memory-and-dynamic-characters.md)
§7 / §7.0. This doc is the "how it works today" companion.*

A **lorebook** (a.k.a. world-info) is a set of **entries**. Each entry holds a
chunk of text (the *content*) plus *keywords*. The content is injected into the
model's prompt **only when a keyword shows up in recent chat** (or always, if the
entry is marked "always include"). That's how a story can carry a lot of reusable
lore without paying for all of it on every turn — it costs tokens only when
relevant.

The engine for this is deep and good (`src/lib/lorebooks/lorebooks.ts`, ST-parity). The
thing that was broken was the **UX**: lorebooks were a free-floating database with
no connection to a character. This doc explains the model after the redesign.

---

## 1. The big idea: lore belongs to the character

Before, the only way to attach a book to a character was a checkbox list *inside
the lorebook editor* — backwards from how people think ("I want **this character**
to know **this lore**"). Now you bind lore **from the character**, and the
standalone `/lorebooks` page is a secondary "manager".

```
        BEFORE                                  AFTER
  ┌────────────────┐                     ┌────────────────────┐
  │   /lorebooks   │  (the only door)    │  Character editor  │  ← primary door
  │   flat list    │                     │  "Lore" section    │
  │   entry counts │                     │  attach / create   │
  └───────┬────────┘                     └─────────┬──────────┘
          │ checkbox list of                       │ binds the book
          │ your characters                        ▼
          ▼                               ┌────────────────────┐
   "a lorebook for what?"                 │   /lorebooks       │  ← advanced manager
   (no character in context)              │ leads with WHO it's│
                                          │ attached to        │
                                          └────────────────────┘
```

---

## 2. The three ways lore reaches a chat

A book can fire into a chat's prompt by **three** independent paths. The app now
explains all three in-app (the "How does lore get into a chat?" panel, the shared
`LorebookBindingPaths` component).

```mermaid
flowchart TD
    subgraph Sources["A lorebook can be bound 3 ways"]
        G["🌐 GLOBAL<br/>lorebook.globallyEnabled = true"]
        C["👤 CHARACTER-LINKED<br/>lorebook_character junction row"]
        P["🎭 PERSONA-LINKED<br/>persona.lorebook = name/id ref"]
    end

    G -->|every chat| M
    C -->|chats with that character| M
    P -->|when that persona is active| M

    M["Merged book set for this turn<br/>(prepare-chat-turn.ts)"]
    M --> SEL["selectEntries()<br/>keyword + constant match"]
    SEL --> PROMPT["Entries injected into the prompt<br/>(prompt-composer.ts)"]
```

| Path | Stored as | When it fires | Set from |
|---|---|---|---|
| 🌐 **Global** | `lorebook.globallyEnabled` | **Every** chat you have | Lorebook editor |
| 👤 **Character** | `lorebook_character` junction | Chats with that character | **Character editor → Lore** (new) or lorebook editor |
| 🎭 **Persona** | `persona.lorebook` (free-text name/id) | When that persona is active | Persona editor |

In all three cases, an entry only enters the prompt when its **keyword** matches
recent chat (or it's marked **always include**). Binding controls *which books are
considered*; keywords control *which entries inside them fire*.

---

## 3. Data model

Three tables (`src/db/schema/lorebook.ts`). Per-user isolation is enforced through
`lorebook.userId`; the entry and junction tables carry no `userId` and are scoped
**transitively** (any direct query must join back to `lorebook`).

```mermaid
erDiagram
    lorebook ||--o{ lorebookEntry : "has (CASCADE delete)"
    lorebook ||--o{ lorebookCharacter : "linked via"
    character ||..o{ lorebookCharacter : "linked via (by lineageId)"

    lorebook {
        text id PK
        text userId "ownership / isolation root"
        text name
        bool globallyEnabled "🌐 global path"
        text description
    }
    lorebookEntry {
        text id PK
        text lorebookId FK
        text title "label only"
        text_array keys "🔑 fire when these appear"
        text content "what gets injected"
        bool constant "always include"
        int  priority
        int  scanDepth
        bool caseInsensitive
        bool matchWholeWord
        text_array secondaryKeys
        int  selectiveLogic
        int  position
        int  depth
        bool useProbability
        int  probability
    }
    lorebookCharacter {
        text lorebookId FK
        text characterId "= character lineageId"
    }
```

Note the **two different "world" concepts** that are *not* linked in the schema:

- the relational **`lorebook_character` junction** — the **source of truth for
  injection**, and
- the character card's free-text **`world`** field — **import-only metadata**
  (kept for ST export) that **never drives injection**. The character editor now
  labels it as such.

---

## 4. Binding lore from the character (the new surface)

`src/app/(app)/characters/[id]/CharacterLoreSection.tsx`, rendered as its own
card on the edit page — deliberately **outside** the versioned character form, so
attaching lore is immediate and never bumps a character version.

```mermaid
sequenceDiagram
    actor U as User (on character editor)
    participant UI as CharacterLoreSection
    participant API as /api/characters/[id]/lorebooks
    participant LIB as lib/lorebooks.ts
    participant DB as Postgres

    Note over API: withUser + zod + ownership-gated
    U->>UI: attach / forget / create a book
    UI->>API: PUT { lorebookIds:[...] }  (or POST { name })
    API->>API: resolveLineageRef(userId, ref)  ← verify ownership
    API->>LIB: setLorebookLinksForCharacter()  /  createLorebook()
    LIB->>LIB: ownedBook() per id  ← verify each book is yours
    LIB->>DB: replace this character's junction rows
    API-->>UI: fresh { attached, available, globalCount }
    UI-->>U: chips update instantly (no character save)
```

The route exposes three verbs, all `withUser` + zod + per-user isolation:

| Verb | Body | Does |
|---|---|---|
| `GET` | — | returns `{ attached, available, globalCount }` |
| `PUT` | `{ lorebookIds: string[] }` | replaces the character's attached set |
| `POST` | `{ name: string }` | creates a new book pre-attached |

Lib seam (`src/lib/lorebooks/lorebooks.ts`): `lorebookIdsForCharacter` (junction-only,
excludes globals), `setLorebookLinksForCharacter` (the ownership-checked inverse
of the lorebook-side link), `characterLoreView` (the GET payload).

---

## 5. The `/lorebooks` page — relationship first

Reframed from an entry-count database into a "show me what each book is attached
to" manager. Each book leads with a **chip** for how it fires; the entry count is
demoted to a muted secondary line.

```
┌──────────────────────────────────────────────────────────────┐
│ Salt Dog Lore        [ 👤 Marra ]                 Open  Delete │
│ 2 entries                                                      │
├──────────────────────────────────────────────────────────────┤
│ Spare Notebook       [ Unlinked · won't inject until attached ]│
│ 0 entries                                                      │
├──────────────────────────────────────────────────────────────┤
│ Fantasy World of Vartania   [ 👤 Rosalia ]        Open  Delete │
│ 40 entries                                                     │
└──────────────────────────────────────────────────────────────┘
```

The page resolves names server-side: junction → character names, and
`persona.lorebook` free-text refs → persona names (matched by id or
case-insensitive name).

---

## 6. The entry editor — progressive disclosure

An entry has ~16 fields. First-timers were drowned. Now the default view is plain
**pin / edit / forget** language; the full ST engine is tucked behind an
**Advanced** disclosure (nothing removed — authored & imported books keep every
knob).

```
┌─ Entry ─────────────────────────────────────────────┐
│ Name            "Vartania"   (just a label)          │   ← BASICS
│ What to remember  […]        ≈117 tokens             │     (always shown,
│ Bring it up when these words appear: Vartania, …     │      plain language)
│ [📌 Always include]  [✓ Enabled]                     │
│ ▸ Advanced — matching, position & priority           │   ← DISCLOSURE
│     priority · scan depth · secondary keys ·         │     (collapsed by
│     secondary logic · position · depth ·             │      default; full
│     case-insensitive · whole-word · probability      │      power inside)
└──────────────────────────────────────────────────────┘
```

| Basics (plain language) | Maps to field |
|---|---|
| Name | `title` |
| What to remember | `content` (the injected text) |
| Bring it up when these words appear | `keys` |
| 📌 Always include | `constant` |
| Enabled | `enabled` |

| Advanced (hidden) | Field |
|---|---|
| Priority · Scan depth | `priority` · `scanDepth` |
| Secondary keys · Secondary logic | `secondaryKeys` · `selectiveLogic` |
| Position · Depth | `position` · `depth` |
| Case-insensitive · Whole word | `caseInsensitive` · `matchWholeWord` |
| Use probability · Chance % | `useProbability` · `probability` |

---

## 7. Imported cards: embedding → real lorebook

A character card (PNG/JSON) can ship an **embedded `character_book`**. Previously
this was kept in the card JSON but **never turned into a real lorebook** — so its
entries were silently inert (the injection path never reads `card.character_book`).
Now the import **ingests** it.

```mermaid
flowchart LR
    PNG["Imported card<br/>(PNG/JSON)"] --> SAN["sanitizeCardPng()<br/>card-sanitizer.ts"]
    SAN --> STORE["Store character<br/>(createLineage)"]
    SAN --> BOOK{"card has<br/>character_book<br/>with entries?"}
    BOOK -->|no| DONE["done"]
    BOOK -->|yes| ING["importCharacterBook()<br/>lib/lorebooks.ts"]
    ING --> CREATE["create relational lorebook<br/>+ attach to character<br/>+ map ST→loob entries"]
    CREATE --> INJECT["now injects via selectEntries()"]
```

The mapping is faithful (ST → loob): `comment`→title, `case_sensitive`→inverse
`caseInsensitive`, `secondary_keys`, `constant`, `enabled`, `position`,
`probability`, book `scan_depth`, etc. It's **best-effort** — a failure here logs
and never fails an otherwise-good import (`src/lib/characters/import.ts`).

> **Example:** importing `rosalia.png` (which ships a 40-entry book named "Fantasy
> World of Vartania") now produces a real attached lorebook with all 40 entries,
> visible in the character's Lore section and on `/lorebooks` as "👤 Rosalia · 40
> entries".

---

## 8. Security & isolation invariants

- Every `/api/characters/[id]/lorebooks` and `/api/lorebooks/*` handler is
  `withUser` + `readJsonBody`+zod (no bare handlers, no hand-rolled session
  checks). Identity comes only from the session.
- Character ownership is verified **before** any link is written — the route
  resolves the humane `characterRef` with `resolveLineageRef(userId, ref)`,
  which matches `short_id` AND `user_id`, so the resolve IS the gate; each
  lorebook id is re-checked with `ownedBook()` inside the lib. A body that
  pre-links characters carries `characterRefs`, resolved the same way
  (`ownedCharacterIds`), never raw lineage uuids. A user can never attach/read another user's book or character (returns
  404; covered by `npm run test:character-lorebook`).
- Entry/junction tables have no `userId`; any direct query **must** join back to
  `lorebook` to stay user-scoped.

---

## 9. Key files

| Concern | File |
|---|---|
| Schema (3 tables) | `src/db/schema/lorebook.ts` |
| Engine + binding lib | `src/lib/lorebooks/lorebooks.ts` (`selectEntries`, `lorebooksForCharacter`, `lorebookIdsForCharacter`, `setLorebookLinksForCharacter`, `characterLoreView`, `importCharacterBook`) |
| Gather + merge for a turn | `src/lib/chat/prepare-chat-turn.ts` (`mergePersonaLorebook`) |
| Inject into prompt | `src/lib/prompts/prompt-composer.ts` |
| Character-side route | `src/app/api/characters/[id]/lorebooks/route.ts` |
| Character Lore UI | `src/app/(app)/characters/[id]/CharacterLoreSection.tsx` |
| 3-paths explainer (shared) | `src/components/lorebook-binding-paths.tsx` |
| Manager list | `src/app/(app)/lorebooks/(index)/page.tsx` |
| Entry editor | `src/app/(app)/lorebooks/[id]/editor.tsx` |
| Import ingestion | `src/lib/characters/import.ts` → `importCharacterBook` |
| Tests | `scripts/character-lorebook-tests.ts` (`npm run test:character-lorebook`), `scripts/lorebook-tests.ts` (merge unit) |

---

## 10. The automatic counterpart — dynamic memory (shipped)

The **manual** surface (this doc) is the *authored* tier. Its **automatic**
counterpart — a self-writing "Memory" panel (Cast / Places / Facts with pin /
edit / forget, "Remember this" capture) that writes entries for you from the
conversation — **shipped (2026-06-29)** as the per-chat entity store (roadmap
**P3/P4**). It reuses this doc's `selectEntries()` injection engine: extracted
entities are merged in as an in-memory "memory book" sharing the world-info
budget. Full architecture: **[`memory.md`](memory.md)**. Design rationale:
`docs/archive/memory/memory-and-dynamic-characters.md` §6–§7.
