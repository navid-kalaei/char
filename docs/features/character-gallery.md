# Character gallery — image publishing, highlights & version updates (slice 5c)

Status: **shipped 2026-07-28**. Contract: `docs/architecture/community.md`
§3.3 (`published_image`), §5 (removal cascade), §10.2 (provenance), §10.3
(deletability), §10.4 (version updates). Wireframe: "Character Page Wireframes"
§01 (gallery + highlights), §04 (lightbox, publish entry points, creator hide),
§05 (the image publish modal). Ledger: `docs/archive/community/plan.md`.

This is the last stage of slice 5 and the last content type in the community
layer: after it, every publishable thing (character, chat, persona, image) has a
public page, a publish flow and a tombstone.

---

## 1. What shipped

| piece | where |
| --- | --- |
| `published_image` (migration 0034) | `src/db/schema/community.ts` |
| publish / hide / delete + the reads | `src/lib/community/published-images.ts` |
| message highlights | `src/lib/community/highlights.ts` |
| the §10.4 update offer | `upstreamCharacterUpdate` in `src/lib/community/published-characters.ts` |
| routes | `POST /api/community/images`, `PATCH|DELETE /api/community/images/[id]` |
| publish modal (IrreversibilityModal's 4th mount) | `src/components/community/publish-image.tsx` |
| hide + delete controls | `src/components/community/image-controls.tsx` |
| gallery, lightbox, highlights | `src/app/(public)/c/[id]/[[...slug]]/page.tsx` |
| profile images tab | `src/app/(public)/u/[handle]/profile-tabs.tsx` |
| the offer banner | `src/app/chats/[id]/chat-panel.tsx` (+ `chat-room.tsx`) |
| tests | `npm run test:community-images` (77 checks, port 3188) |

## 2. Publishing an image

**The shortest publish on the platform: it runs no screen.** Images are screened
at GENERATION (§10.1 — the pipeline has prompt, model and bytes), so publishing
copies that verdict instead of re-judging it, and §10.2 provenance is *inherent*:
the only publishable thing is a `generated_image` row the caller owns, which IS
the provenance registry. Nothing else can reach the table.

Gate order (`publishImage`):

1. **ownership + eligibility** — the caller's own, non-`refuse`d, and
   CHARACTER-rooted (a persona-avatar image has no gallery to land in). Foreign,
   unknown and persona-rooted ids are the SAME 404.
2. **a public target** — resolved server-side from the image's subject lineage,
   never named by the client:
   - the publisher's own live publication of that lineage (so a creator who has
     edited past the published card still publishes), else
   - `publishedCharacterForCard(lineage.currentCardId)` — the ONE 5a "is this
     card any published version of a live character" predicate.

   This two-hop resolution is what lets a **holder** publish to someone else's
   character page (wireframe §04's "published by @mika"). An edited-but-
   unpublished copy resolves to nothing, and the 422 says so.
3. **one publication per image, forever** — the unique index on
   `source_image_id` is the authority; a tombstoned one 409s permanently, which
   is exactly what the modal made the user agree to.

Entry points, both mounting the same `<PublishImageButton>`: the studio result
(wireframe §04 A) and the private library viewer (§04 B, also on the character
editor's strip). When the character isn't public the button is **shown and
explains the fix** rather than vanishing — a control that disappears teaches
nothing. The modal is the wireframe's short instance: no title field, no persona
gate, no anonymous toggle (images are always attributed in v1), and the
explicit/safe flag is *shown*, not chosen.

## 3. The gallery, the lightbox and creator hide

The gallery sits between About and Public chats on `/c/[id]`. Tiles carry the
reaction total, an 18+ chip for explicit images, and — for the character's
creator only — the hide toggle.

**The lightbox is a VIEW of the character page**, `?img=<publishedImageId>`, not
a route of its own. That was a deliberate simplification of the wireframe's JS
overlay: rendered server-side it is one shareable URL, its comments are in the
crawlable HTML (§8.1), it needs no focus trap to be accessible, and it inherits
the page's gates, tombstone posture, slug 308 and `PUBLIC_PATHS` entry with zero
new plumbing. It carries its own `generateMetadata` canonical so a shared image
URL doesn't declare the character page as its canonical. `‹ ›` page the gallery
as ordinary links. **Residual:** no arrow-key paging and no backdrop-dismiss
(there is no backdrop) — a `ponytail:` note marks the upgrade.

Inside it: the character chip + Start chat (every image is a funnel), the
publisher chip, the ReactionBar (`image` kind), a report affordance, the shared
Comments component's **fourth** mount, and — to whoever owns the decision — the
creator's hide toggle and the publisher's delete.

**Hide ≠ delete** (decision 19). Only the CHARACTER's creator can hide, and it
removes the image from that character page *only*: it survives in the publisher's
profile tab, keeps serving from `/img/<hash>`, and stays a valid reaction/comment
target. It is reversible, and the creator's own view of the page keeps showing
hidden images muted with a "Hidden" chip — that IS the wireframe's "Manage
gallery" screen, merged into the page rather than built as a second surface.
Genuine violations go through Report → moderation, which is why hide takes no
reason.

## 4. Deletion, tombstones and the bytes

`DELETE` tombstones (§10.3): the row survives so comments and reactions keep an
anchor and the direct URL renders a stub; republishing is refused forever. Then:

- the CDN is purged (`purgeImageCache`) so a takedown is immediate at the edge;
- the R2 object is dropped **iff nothing references it** —
  `deleteBlobIfUnreferenced` now counts non-`refuse`d `generated_image` rows AND
  live `published_image` rows.

**Avatars are deliberately absent from that check.** The §10.3 crossover COPIES a
picked image's bytes into the avatar store (its own `<hash>.avatar` blob-store
object) at selection time, so no card
version's avatar has ever depended on this object. That asymmetry is the point —
the test asserts it (`the avatar blob is untouched by any gallery deletion`).

Deleting the PRIVATE image tombstones its publication too, from the other end:
the publication is the same bytes, and leaving it live would keep serving what
the user just deleted.

Cascades wired: character delete → its published images (`characters.ts`, the ONE
delete path — the unused 5a helper that had the cascade in it was removed rather
than left as a second door), account deletion → the user's published images
(`account-cleanup.ts`, which also purges the bytes).

## 5. Message highlights

The most-reacted moments across the character's public stories, ranked by an
index-only aggregate over the `reaction` PK with the character's chat ids
filtered on `split_part(target_id, ':', 1)` (the §4 composite id). Driving from
`reaction` rather than from the messages is the point: a character can have
thousands of published messages and only dozens of reactions.

Each highlight offers **Read in context** (a deep link to `#msg-N` in the story)
and **Branch from here** — the same 4b fork flow, pinned to that message. A
tombstoned story's highlights vanish **by query**; §5 needs no cascade for them.

The wireframe's Most-viewed chip is rendered and re-orders the same candidate set
by the parent story's `view_count`, which reads 0 for everything until slice 6
ships counting — so today the two chips agree and the day counting lands this
becomes a real ordering with no code change. No fake per-message "0 views" is
ever displayed (5a's rule).

## 6. The "update available" offer (§10.4)

Computed per chat from the pinned card vs the catalog's current one. **No column,
no fan-out, no write** — which is the whole invariant: publishing a new version
cannot touch anyone's chat, and the test asserts the pinned `character_id` is
byte-identical across a republish.

It appears only when the viewer isn't the publisher and their copy is an unedited
clone of a published version. Taking it (owner call 2026-07-28) **starts a new
chat on the new version** through the existing `/start/[id]` path; the existing
chat and library copy are never written to, so there is nothing to reconcile and
nothing to lose. The room shows this banner OR the local "use latest" banner
(their own edits), never both — the server passes `null` for one of them.

The `character_updated` **notification row is deliberately not written** — that is
retro-wired in 6b with the `notification` table, like every other kind.

## 7. Residuals (deliberate)

- **No notification rows** (6b), no `/gallery` browse surface (6c), no
  `FavoriteStar` on images (6a), no ShareSheet (slice 8).
- **`view_count` lands dormant** on `published_image`; the Most-viewed chip is
  honest but inert until slice 6.
- **The gallery caps at 24** with the count disclosed; no paging.
- **The highlights aggregate scales with PLATFORM-wide message reactions**, not
  with this character's — fine at launch volume, and the `ponytail:` note names
  the upgrade (a functional index on `split_part`, or a counter with slice 6).
- **No arrow-key/backdrop dismissal on the lightbox** (see §3).
- **A hidden image is still a valid social target** — reacting to and commenting
  on it stays possible at its URL. Hiding is page curation, not removal; the
  alternative would silently orphan existing threads.
- **No admin-side image moderation UI** — reports land in the queue slice 7
  builds; `removed_kind='moderation'` is already renderable.

## 8. Tests

`npm run test:community-images` (77 booted-server checks, port 3188, registered
in `scripts/ci-http-suites.mjs`): the publish gate family (401/403/404/422/409),
holder-publishes-to-someone-else's-page, explicit-flag propagation, `/img`'s
published branch (and that an unpublished hash still 404s), creator-hide
(stranger and publisher refused; page-only; survives on the profile; creator
still sees it; reversible), the lightbox's react/comment paths and their refusal
for a non-published id, highlight ranking + the tombstoned-story vanish,
offer-never-push, delete → tombstone with the referenced/unreferenced byte matrix
and the untouched avatar blob, and the character-delete cascade.

Plus a `/browse` pass: publish from the studio (modal, agree gate, publish),
gallery, lightbox, hide → muted "HIDDEN" + "1 hidden — only you see these", show
again, delete → tombstone stub + empty gallery, and the error path (republishing
a removed image keeps the modal open with the inline refusal).

New queries EXPLAIN'd at 200k rows (rule 14): the gallery read, the hash lookup
and the profile read are index scans; the highlights aggregate is an index-only
scan on the reaction PK.
