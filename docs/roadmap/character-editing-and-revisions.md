# Character Editing & Revisions — Design Notes

> **Status:** v1 (Tier 1) **SHIPPED.** This is now a **Phase-2-only roadmap doc** — the
> still-planned "named, user-managed revisions" (§10). Sections §0–§9 are preserved as the
> **as-built design record** for v1; they describe live behavior, not pending work.
>
> **v1 (Tier 1) is live** — simple editing + automatic, invisible history: the per-user
> `character_lineage` (+ append-only history) identity layer over immutable `cardId`
> snapshots, the idempotent backfill (migrations `0004`/`0005`), lineage-keyed chat grouping
> with compose pinned to each chat's snapshot, the edit/revert/clone-to-edit endpoints, and
> the UI (reusable edit form, History·revert, passive "use latest" chip, "make a copy to
> edit"). **For how it actually works, read the feature doc:**
> [`../features/character-editing.md`](../features/character-editing.md).
>
> **Still planned:** Phase 2 — named, user-titled revisions (§10). Promote only when there's
> evidence users want to name/organize their edits.

---

## 0. Scope decision: ship simple, defer the machinery

The original ask included "checkpoints," which spiralled into a full named-revision
system (titles, restore semantics, a management panel, "which revision publishes," …).
That is too much conceptual surface for a v1 — for users *and* developers — and risks
breaking the platform's simplicity. The content-addressed store lets us deliver the
*value* of checkpoints (recover an earlier state) without the *machinery*, because
**every save is already an immutable snapshot that is never deleted.**

| Tier | What the user sees | Dev cost | Status |
|---|---|---|---|
| 0 — bare edit | Edit → form → Save | tiny | superseded by Tier 1 |
| **1 — edit + invisible history** | Edit normally; a quiet "History · revert" if ever needed | small (one lineage id + the existing snapshot chain) | **← v1, this doc §1–§9** |
| 2 — named revisions | Title/manage/restore named save points | large | **deferred — §10** |

**Decision (2026-06-26): build Tier 1. Defer Tier 2 until real users ask for it.** Named
checkpoints are a feature designers love and users rarely touch; promote only on demand.

> **Pricing gate (added 2026-06-26):** the number of restorable history snapshots is
> **tier-gated** — Free 1 (current only), Plus 3, Premium 10 — per `docs/roadmap/monetization/pricing.md`
> § "Character revisions (version history)". Enforcement = cap the History list + revert
> reachability to the tier depth; it does **not** delete snapshots (chats pin to them and the
> store dedups), so it is a value lever, not a storage one — near-zero COGS either way. This
> gates the *automatic* history depth; Phase-2 *named* revisions (§10) stay separate.
> Note this **tightens** v1, which currently surfaces history + revert to all users.

---

## 1. The ask (and how v1 meets it) — ✅ shipped (§1–§9 are the as-built record)

1. **Editing via an easy UI** → reuse the create form, pre-populated; Edit → Save.
2. **Checkpoints** → delivered as **automatic, recoverable history** (every save is an
   immutable snapshot). No naming/managing required.
3. **Public characters can't be modified** → read-only; editing forks to a private copy.
4. **A chat knows which state it ran against** → already true; chats pin to an immutable
   snapshot.

---

## 2. The load-bearing fact: the store already snapshots for us

Characters are stored as **immutable, content-addressed cards** (`cardId` = hash of the
card JSON + avatar hash) with **per-user pointers**. Key consequences:

| Fact | Where | Why it matters |
|---|---|---|
| Create returns `characterId: cardId` (the content hash) | `src/lib/characters.ts:483-485` | The app-level character id **is** the content hash of that exact snapshot. |
| Chats store only `characterId` | `src/db/schema/chat.ts` (`chat.characterId`) | A chat references **one immutable snapshot**, not a live mutable record. |
| Cards are immutable; identical content dedupes | `src/lib/characters/character-store.ts` (`putCard`), `src/db/schema/character.ts` | An "edit" **cannot** mutate in place — it necessarily produces a **new `cardId`**. |
| Avatars are content-addressed and never deleted | `src/lib/character-store.ts:42` | Old snapshots/avatars stay resolvable forever; storage cost is negligible. |

**Therefore chats are already pinned to the exact snapshot they started with**, and **old
snapshots are never lost** — which is what makes both "chats know their version" (#4) and
"recover an earlier state" (#2) nearly free.

---

## 3. Identity model: lineage + snapshot

Today a character's identity **is** its content hash — there's no stable "this character"
id separate from "this exact snapshot." A naïve edit (new `cardId` + new pointer) would
make the user see **two characters** in their library. So v1 needs exactly one new piece
of plumbing:

- **Lineage** — the stable id of "this character," surviving edits. What the library
  lists, what publish/Discover maps to, what a chat belongs to. The lineage tracks its
  **current snapshot** plus the ordered **chain of prior snapshots** (= the automatic
  history).
- **Snapshot** (`cardId`) — an immutable card the lineage has pointed at. What a chat
  pins to. Never user-named in v1.

> "Revision" (a *named, user-managed* save state) is intentionally **not** a v1 concept —
> see §10. In v1 the history is just the snapshot chain, surfaced as "previous saves."

### 3.1 Data model (the load-bearing part)

This is the part that decides whether the build stays clean. Pin it before the eng
review.

**A lineage is per-user.** A public character and a user's clone of it are *different*
lineages. (Pointers are already per-user; lineage replaces the pointer as the identity
unit.) Concretely:

- **`character_lineage`** — one row per (owner, character): `id` (stable surrogate =
  `lineageId`), `userId`, `currentCardId`, `source` (`created` | `imported` | `public`),
  `tagsOverride`, `addedAt`. Replaces today's `character_pointer` role.
- **`character_lineage_history`** — append-only: (`lineageId`, `cardId`, `seq`, `at`).
  The "previous saves" chain. Snapshots are immutable and never deleted.
- **Snapshots** stay exactly as today — immutable `character_card` rows keyed by `cardId`.

**The id-boundary rule (avoids the dedup trap).** Because the store **dedups** identical
cards, `cardId → lineageId` is **not** a function — never derive a lineage from a card.

| Use `lineageId` (identity) | Use `cardId` (snapshot bytes) |
|---|---|
| library listing, character URLs `/characters/[lineageId]` | prompt compose |
| publish map, Discover mapping | avatar serving `/api/avatar/[cardId]` |
| "edit this character", "use latest" | the exact bytes a chat is pinned to |

Resolution is one-directional: `lineageId → currentCardId` (a function); carry
`lineageId` explicitly everywhere else.

**Chat needs both ids.** A chat must store **`lineageId`** (identity — enables "use
latest" and grouping) **and** **`cardId`** (the pinned snapshot it actually runs). So:

- `chat.characterId` (exists) = the **pinned `cardId`** — unchanged meaning.
- `chat.lineageId` (**new column**) = which character. New chats set both from the
  lineage's `currentCardId`; "use latest" sets `chat.characterId = lineage.currentCardId`
  with `lineageId` unchanged.

**Operations:**
- **Edit/save:** `putCard(new)` → set `lineage.currentCardId` + append history row.
- **Revert:** set `currentCardId` = chosen historical `cardId`, append a new history row
  (stays linear & append-only; nothing destroyed).
- **Clone-to-edit / Discover add:** create a **new** lineage owned by the user, seeded
  from the source lineage's `currentCardId`; the two are fully independent.
- **Concurrency:** edit endpoint sends the base `cardId`; reject if ≠ `currentCardId`.

**Touch list (so "one new id" isn't mistaken for "one small change"):** `characters.ts`,
`character-store.ts`, `public-library.ts`, `publish-map.ts`, chat creation, the
`characters/[id]` routes, and a chat-schema migration (`lineageId`). Backfill: one lineage
per existing pointer (`currentCardId` = its `cardId`, one history row); set each chat's
`lineageId` from the owner's lineage containing its `cardId` (best-effort — null if the
owner has since removed the character).

---

## 4. v1 behavior: edit + automatic history

- **Edit = save a new snapshot.** Saving the edit form stores a new `cardId` and moves
  the lineage's current pointer to it. No "active revision," no titles, no modes.
- **History is automatic and quiet.** The lineage's prior snapshots form a list of
  "previous saves" (timestamp only). A low-prominence **"History · revert"** affordance
  lets the user roll back if they ever need to — most never open it (Google-Docs model).
- **Revert = save again.** Reverting to an earlier snapshot just moves the lineage's
  current pointer to it and appends a history row. Nothing is destroyed; stays linear;
  no semantics to decide.
- **UX tension to call out:** revert (like any edit) **does not change existing chats** —
  they stay pinned to their own snapshot. So "I fixed my character" won't retroactively
  fix an in-progress chat. This is correct (no persona change mid-roleplay) but
  counterintuitive; the only path for an existing chat to pick up the change is the
  passive "use latest" affordance in §5. The edit UI should say so in a word
  ("applies to new chats").
- **Retention:** snapshots are tiny and avatars are shared/never-deleted, so we keep the
  full chain. Optional later: collapse very old auto-saves in the UI.

---

## 5. Chat ↔ snapshot binding (requirement #4)

- **Chats pin to the immutable `cardId`** they started with — already how `chat.characterId`
  works. Editing the character never disturbs a running chat.
- **Greetings are special and safe for free.** `firstMessage` / `alternateGreetings` are
  *realized into message history* at chat start, so editing them never rewrites an
  existing chat's opening message.
- **Existing chats when the character is edited** — *recommendation:*
  - (A) Stay pinned, silent. (B) **Passive "use latest" affordance** — a quiet, dismissable
    "newer version available · update" chip in the chat header, shown only when
    `chat.characterId ≠ lineage.currentCardId`. (C) Per-chat prompt on every edit —
    rejected (a user with 8 chats on one character gets 8 nags). (D) Auto-switch —
    rejected (changes persona mid-roleplay).
  > **Recommend (B), passive and opt-in.** It's *state-derived*, not an event, so editing
  > never spams notifications — the chip just appears where relevant and the user taps it
  > if they want it. Respects the running roleplay; never strands users on a stale character.
- **Mid-chat edit:** changing `systemPrompt`/`depthPrompt` only affects *future* compose,
  so derived data (summary/vectors, keyed on messages) need not be invalidated — confirm.

---

## 6. Permissions & public (requirement #3)

- **Owner-only edit** of "created" pointers (`character_pointer.source = "created"`).
- **Public/managed cards are read-only.** Editing a public character **forks to a private
  copy** you own (clone-to-edit; creates a new lineage per §3.1) rather than a dead button.
  **Make the moment explicit, not silent:** the action reads "Make a copy to edit" (not
  "Edit"), and on save the user lands on their new private character with a one-line
  "Saved as your copy — the original is unchanged." The public original stays in Discover;
  the copy appears in the user's library. Never silently duplicate without naming it.
- **Imported (untrusted) cards** (`character_imported`, `src/lib/characters/character-trust.ts`):
  editing is allowed, but `system_prompt`/jailbreak stay demoted. *Recommendation:*
  - (A) Never launder (sticky untrusted). (B) Always launder on edit. (C) Field-level
    provenance.
  > **Recommend (A) for v1**, (C) as a later refinement. Injection hides in
  > `system_prompt`/jailbreak/description; editing the name must not silently re-arm a
  > hidden override the user never read. (B) is unsafe.
- **Creator edits a published character's source:** edits must **not** change the public
  copy — require explicit **Republish**.
  *Recommendation: republish publishes the current snapshot* ("publish what I have now").
  > **Resolved since (2026-08-26 check):** this shipped, but not as the delete+recreate
  > this line assumed. Republishing is **versioned** — `publishCharacterVersion()` in
  > `src/lib/characters/public-library.ts` appends a `seq` under a stable `publicId` and
  > is idempotent on an unchanged card. See `docs/features/character-publishing.md`.
- **Admin/moderation override** for public characters (edit/unpublish); whether an edited
  public character needs re-moderation.
- **Out of scope:** collaborative / multi-owner editing.

---

## 7. UX

- **Entry points:** edit on the library card, on character detail, and "edit this
  character" in the chat header. Reuse `src/app/(app)/characters/character-form.tsx`
  pre-populated from the current snapshot — it already exposes every field, incl. the new
  Creativity & style (sampling) controls, token counts, and validation.
- **Actions:** **Save** (store a new snapshot), **Save as a copy** (new lineage), an
  **unsaved-changes guard**, Cancel/Discard. *No revision-management UI in v1* — just a
  quiet **History** list with per-entry "revert."
- **Avatar:** re-upload or keep existing; a new avatar → new `avatarHash` → new `cardId`.
- **Mobile:** follow the `ChatMobileShell` / coarse-pointer conventions.

---

## 8. Edge cases & integrity

- **Concurrent edits / lost updates** (two tabs/devices): content-addressing gives free
  optimistic concurrency — reject a save whose base `cardId` ≠ the lineage's current
  snapshot; offer overwrite. Decide last-write-wins vs prompt.
- **Editing while a chat is mid-generation elsewhere:** the in-flight request already
  captured its snapshot — safe; confirm.
- **Deleting/archiving a snapshot a chat is pinned to:** must not orphan the chat. Block
  hard-delete of referenced snapshots; prefer archive (`src/lib/characters/character-archive.ts`).
- **Name changes** don't rewrite `{{char}}` in already-generated text (resolved at
  compose) — acceptable; state it explicitly.
- **`world`/lorebook link travels with the snapshot** (it does today).
- **Sampling values** clamped on normalize (already true) — preserve on edit.

---

## 9. Migration / rollout

- Assign every existing character a **lineage id**, with its current `cardId` as the
  current snapshot and the start of its history chain.
- Existing chats already store their `cardId` — make the pin explicit in the new shape.

---

## 10. Phase 2 (deferred — only if users ask): named revisions — 🔜 the only still-planned work here

Preserved from the original design; **not** part of v1. Promote only when there's
evidence users want to name/organize their edits.

- **Named, user-titled revisions.** A linear list of save states, one **active**; saving
  writes over the active one; an explicit "new revision" button captures the current
  state under a user-chosen title and becomes active. (Vocabulary then: lineage →
  **revision** → snapshot.)
- **Restore semantics** (open): move the active pointer back vs **copy-forward** (seed a
  new active revision from the chosen one, leaving it frozen). *Leaning copy-forward* — it
  keeps named revisions as stable return points.
- **`characterVersion` vs revision title** (open): *leaning separate* — `characterVersion`
  is a portable card-spec field; the title is app-local metadata.
- **Revisions panel:** list with titles + timestamps, Restore, Compare (later), "N chats
  use this revision."
- **Republish a chosen revision** rather than just the current snapshot.

Most of these "open" sub-decisions simply **disappear in v1** — that is the point of the
Tier-1 cut.

---

## 11. Decisions

**Resolved (2026-06-26)**
- ✅ **Scope: v1 = Tier 1** (simple edit + automatic, invisible history). Named revisions
  deferred to Phase 2. (§0, §10)
- ✅ **Identity / data model:** per-user **`character_lineage`** (`currentCardId` +
  append-only history) over immutable `cardId` **snapshots**; `lineageId` for identity,
  `cardId` for bytes; **`chat` gains a `lineageId` column** alongside the pinned
  `characterId`. (§3.1)
- ✅ **Chats pin to the immutable snapshot** — editing never disturbs a running chat;
  revert "applies to new chats." (§4, §5)
- ✅ **Public = read-only; edit = explicit "make a copy to edit"** (new lineage, original
  untouched). (§6)

**The four v1 decisions — ALL SHIPPED as recommended (audit 2026-08-22)**
1. ✅ **Existing chats on edit** — passive "use latest" banner in `chat-room.tsx`. (§5)
2. ✅ **Imported-card edit laundering** — never (sticky): `character-trust.ts` membership
   survives edits. (§6)
3. ✅ **Republish source** — current snapshot (version-append in `published-*.ts`). (§6)
4. ✅ **Concurrent-edit conflict** — `baseCardId` CAS → 409 `edit_conflict` on the
   character PUT. (§8)

**Deferred to Phase 2** (no v1 decision needed): named revisions, restore semantics,
`characterVersion`-vs-title, publish-a-chosen-revision. (§10)

What remains of this doc: **§10 Phase 2 (named revisions)** and the tier-gated
history-depth pricing gate (blocked on subscription tiers) — indexed in `docs/BACKLOG.md`.

---

## Appendix — relevant code

| Concern | Path |
|---|---|
| Character DB schema (card / pointer / archive / imported / published) | `src/db/schema/character.ts` |
| Card types & normalization (V2/V3 spec, sampling, depthPrompt) | `src/lib/characters/character-card.ts` |
| Content-addressed store (cards, avatars, pointers) | `src/lib/characters/character-store.ts` |
| CRUD + create (`characterId: cardId`) | `src/lib/characters.ts:483-485` |
| Create form (reuse for edit) | `src/app/(app)/characters/character-form.tsx` |
| Create API (multipart) | `src/app/api/characters/route.ts` (`POST`; the old `characters/create/` segment is gone) |
| Archive/restore/delete endpoint | `src/app/api/characters/[id]/route.ts` |
| Public library (Discover) | `src/lib/characters/public-library.ts` |
| Publish mapping — **no longer delete+recreate**: publishing is versioned (`publishCharacterVersion` → `{publicId, seq}`, an idempotent sync) | `src/lib/characters/public-library.ts` (`publish-map.ts` no longer exists) |
| Trust / untrusted-card demotion | `src/lib/characters/character-trust.ts` |
| Chat schema (`chat.characterId`) | `src/db/schema/chat.ts` |
| Derived-data invalidation pattern (reference) | `src/lib/chat/chats.ts` (`invalidateDerivedFrom`) |
| Related design — memory & dynamic characters | `docs/archive/memory/memory-and-dynamic-characters.md` |
