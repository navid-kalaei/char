# Audit — Flow 2: avatar generation modal + apply half

Scope: `avatar-generation-modal.tsx`, `image-studio.tsx`, the four mounts, the three apply endpoints, the §10.3 copy, the wand tasks, the provenance gate. Shared seam (`generateImage`, `render.ts`, `screen.ts`) and `POST /api/images` / `useImageGeneration` internals are other auditors' scope; read only to judge how this flow calls them. All claims verified by reading code; `file:line` cited. No files modified.

## Verdict in one line

Isolation, the byte-copy invariant, and the provenance gate are correct and tested. The real defects are UI-side: a loading state rendered as "you have no images", generated art in session replay through unblocked portals, and stale modal state across reopen. One policy gap: an `explicit`-classified image can become a crawlable, logged-out profile avatar with no blur or gate.

---

## Findings (severity-ordered)

### M1 — Pick tab renders the EMPTY teaching card while the list is still LOADING — medium
`src/components/images/avatar-generation-modal.tsx:104` sets `existing = listData?.images ?? []`, and the render at `:236-258` branches `listError ? … : existing.length === 0 ? <empty card> : <grid>`. There is no loading branch. During the fetch the profile picker shows "You haven't generated any images yet … Go to my characters" (`:247-256`), then flips to the grid.
The `emptyPick` derivation at `:117` gets this right (`listData !== undefined`), but the JSX does not reuse it.
Failure: user with 50 images opens "Choose a profile picture", reads "you haven't generated any images", closes. Rule 13 (a not-yet-loaded state is not the empty state). No DOM test covers the loading frame (`image-library.test.tsx:142-196` only asserts loaded/errored/empty).

### M2 — Generated art inside two portals is NOT `ph-no-capture` — medium (analytics/18+ masking invariant)
`docs/features/behavior-tracking.md:59-61`: portals escape the parent's block and "any new portal that shows user content must" carry its own `ph-no-capture`.
- `src/components/ui/modal.tsx:55` is a `createPortal`; no `ph-no-capture` anywhere in the file (grep empty).
- `src/components/images/image-studio.tsx:304-308` renders the generated result `<img>` inside that modal with no block class; `:311-316` opens `ImageLightbox`, a second portal (`image-lightbox.tsx:191`) also without the class.
- Only the pick-grid TILE is blocked (`image-library.tsx:57-59`), and the modal title interpolates `subject.name` (`avatar-generation-modal.tsx:139`) into a portal'd `aria-label`.
Failure: a possibly explicit generated portrait and the character name land in PostHog session replay. The modal mounts inside the chat room (publish-chat → character-publish-flow), whose root IS blocked — the portal escape is exactly the documented trap.

### M3 — An `explicit` image can be a public, crawlable profile avatar with no blur or gate — medium (policy)
`src/lib/community/profiles.ts:114-130` (`setProfileAvatar`) and `:139-157` (`isPublicProfileAvatar`) filter only `screen_verdict <> 'refuse'`; `explicit` and `flag` are never consulted. `/img/[hash]/route.ts:52` serves that hash to logged-out visitors and OG scrapers; `profile-avatar.tsx:35-46` deliberately puts it in the no-JS HTML "on a public, crawlable page".
`screen.ts:139-147` says `explicit` "drives gallery blurring and OG lead-image choice on logged-out surfaces"; `isExplicitGeneratedHash` (`provenance.ts:72`) exists for exactly this and is used only by the OG renderer. A `flag` (borderline) verdict is also publishable here with no re-screen, unlike a character avatar, which `published-characters.ts:239-243` re-screens at publish.
Failure: user picks an explicit portrait; search-engine thumbnails and logged-out visitors get unblurred adult art on `/u/[handle]`. Whether this is intended under the §8.1 "indexed, not hidden" posture is an owner decision — but it is undocumented and untested (`persona-publish-tests.mjs:657-697` seeds `explicit=false` only).

### L1 — Modal state survives close/reopen (stale error, stale selection, stale tab) — low
`AvatarGenerationModal` returns `null` when closed (`:137`) but the parent keeps it mounted, so `tab`/`selected`/`error` at `:85-88` persist. A failed apply ("Couldn't use this image.") is still shown on the next open; a prior selection is pre-selected. Fix shape: parent mounts it conditionally (the way `PersonaPublishFlow` mount-per-activation does at `persona-publish-flow.tsx:45-50`), or key it on open.

### L2 — Wand "trusted" variables are client-supplied — low (jailbreak, self-only)
`tasks.ts:857-860` marks `prompt_format`/`hint_tag` "Catalog-supplied (trusted)" and excludes them from `untrusted` (`:861`), so the executor renders them INLINE in the system prompt (`task-executor.ts:915-926`). But they are sent by the client (`image-studio.tsx:177-178`) through `POST /api/tasks/generations`, whose body schema is `variables: z.unknown()` (`route.ts:28`); only the per-task zod (`max(100)`) bounds `hint_tag`. A user can inject 100 chars of instruction into their own paid prompt-writer.
Impact is bounded: it is the user's own user-paid task, the output only fills their prompt field, and `image_screen` still runs on the render. It is not a platform-judgment bypass. The "trusted" comment is false, though — worth resolving server-side from `modelId` or fencing.

### L3 — Blank-editor mount bypasses the crossover endpoint and re-uploads — low (works, but a second path)
`character-creator.tsx:186-191` applies by `fetch(image.url)` → `File` → multipart `avatar` on the final POST/PUT (`:214-222`), never `POST /api/images/[id]/avatar`. Verified it still passes provenance: `readValidatedImage` is a magic-byte check, no re-encode (`image-validation.ts:2,29`), and `putAvatar` hashes the raw bytes (`character-store.ts:62-71`), so the avatar sha256 equals `generated_image.hash`.
Costs: the fetch is not abortable on unmount (rule 12, minor — it resolves into `addAvatars` → `setState` on a possibly-unmounted tree); `setMemberReferenceImage` is skipped (no cast member exists for a blank editor, so no-op today); two code paths to keep in sync. Untested end to end (no suite generates in the blank editor and then publishes).

### L4 — Apply has no rate limit; every character apply appends a card snapshot — low
`api/images/[id]/avatar/route.ts` and `library.ts:303-363` have no limiter (grep empty). Each non-idempotent apply calls `updateCharacterCard` → a new immutable `character_card` row plus a `character_avatar` insert (deduped by hash). A loop alternating two images grows version history unboundedly. Abuse-only; the idempotent branch at `:335-340` covers the honest double-click.

### L5 — Closing the modal mid-generation silently orphans a paid image — low (UX)
`useImageGeneration` aborts all in-flight requests on unmount (`use-image-generation.ts:145-149`); the modal unmounts `ImageStudio` on close. The server still charges, screens, and stores the image, but `onDelivered` never fires, so the user sees no result and no notice. It appears only under "Pick from existing" next time. Not a money bug (the image exists), but there is no "a generation is still running" warning on Cancel.

### N1 — Dead error path in `ImageStudio.apply` under this mount — nit
`image-studio.tsx:241-252` catches `onUse` errors into `applyError`, but the only mount passes `onUse={(image) => apply(image)}` where the modal's `apply` (`avatar-generation-modal.tsx:121-135`) already swallows and renders the error. `applyError`/`:317-321` can never show here.

### N2 — Three hand-typed `{ id; hash; url }` subsets instead of `StudioImage` — nit (rule 11-adjacent)
`avatar-generation-modal.tsx:68,122`, `character-creator.tsx:186` (`{ url }`). Structural subsets of `GeneratedImageView`/`StudioImage` (`image-studio.tsx:71`), not a wire shape, so drift can't strip data — but one `Pick` would do.

### N3 — Picker silently caps at 200 images, unpaged — nit
`library.ts:43` (`IMAGE_LIST_LIMIT`, marked `ponytail:`); the "every image you've generated, any subject" caption (`avatar-generation-modal.tsx:269`) is untrue past 200.

---

## What is done correctly (evidence)

- **IDOR closed on both sides, at the data layer.** Image: `findUserImage` is `userId`-scoped (`library.ts:193-214`). Target: `resolveLineageRef(userId, …)` (`route.ts:48`), `getCharacterById(userId, …)` (`library.ts:331`), `getPersona(userId, ref)` (`personas.ts:159-166`), `setMemberReferenceImage` scoped (`creator-store.ts:661-672`). Profile: `setProfileAvatar` scoped (`profiles.ts:118-124`). Foreign = unknown = 404 (`route.ts:44-51`). Tested: `image-tests.ts:1228-1231, 1279-1280`; `persona-publish-tests.mjs:663-667` (anon, foreign, refused).
- **The §10.3 byte copy is a real copy.** `getBlob` → `Buffer` → `updateCharacterCard(File)` (`library.ts:315, 344-350`) / `saveAvatar(bytes)` (`:327`). Doc intent (`image-studio.md:124-149`, `community.md:684-695`) matches. Tested: bytes present in `character_avatar`, image deleted, avatar still serves (`image-tests.ts:1246-1265`).
- **Profile avatar is deliberately a POINTER, documented and re-verified on every read** (`community.md:659-668`; `profiles.ts:139-157` joins `generated_image` so a deleted/refused row reverts to initials).
- **Refused rows excluded everywhere** in this flow: list (`library.ts:70`), find (`:209,239`), profile pick + serve (`profiles.ts:123,152`), provenance (`provenance.ts:41`). Tested (`image-tests.ts:1286-1287`; `persona-publish-tests.mjs:667`).
- **Provenance gate holds for the publish states that matter.** Character: hash from the card record, `ownsGeneratedHash` scoped, remix inheritance explicit (`published-characters.ts:239-268`); avatar bytes re-screened at publish. Persona: sha256 of the stored blob vs owned set, `avatarless` is an explicit choice, never a silent strip (`published-personas.ts:57-68`). Public character avatars serve only for a card the live catalog knows (`public-avatars/[cardId]/route.ts:10`, `isCardPublished` → `publishedCharacterForCard`, `published-catalog.ts:181-183`).
- **CAS on the character apply.** Re-saves against `character.cardId` (`library.ts:344-350`); `CharacterEditConflict` → 409 with the editor's message (`route.ts:56-65`). Idempotent re-apply is a no-op with `changed:false` (`:335-340`; tested `image-tests.ts:1252-1257`).
- **Rule 12 in the engines.** `useImageGeneration` aborts the whole in-flight set on unmount (`use-image-generation.ts:145-149`); the wand aborts on unmount (`generate-wand.tsx:194`) and single-flights + guards double-billing under React 19 double effects (`:264-271`); the creator revokes every object URL on unmount (`character-creator.tsx:76-83`).
- **Rule 13 in the studio.** Roster error ≠ empty roster (`image-studio.tsx:258-274`); unknown balance never disables Generate (`:156-157`); tab fallback ignores an errored list (`avatar-generation-modal.tsx:113-119`). DOM-tested (`image-studio.test.tsx:205,310,316`; `image-library.test.tsx:180`).
- **Zod at the boundaries.** Body schemas with exactly-one-target refine (`route.ts:29-37`), `readJsonBody`, `useApiQuery` with `ImageListResponseSchema`/`ImageRosterResponseSchema`, `localStorage` model validated by roster MEMBERSHIP (`image-studio.tsx:110-115`).
- **Prompt-injection posture in the wand templates.** Card/persona text is in `untrusted`, fenced in the user turn with a recency-position reminder (`tasks.ts:300-306, 861`; `task-executor.ts:915-926`).
- **URL builders used throughout** (`imageAvatarApi`, `IMAGE_MODELS_API`, `COMMUNITY_PROFILE_AVATAR_API`, `CHARACTERS_PATH`). No `!`, no `any`, no raw env reads in the six files.
- **Four mounts converge cleanly.** Publish-flow and persona-flow both use the "onApply then onClose" ordering guard (`character-publish-flow.tsx:466-470`, `persona-publish-flow.tsx:211-217`); the profile mount is pick-only per §10.2 (`profile-avatar.tsx:94-106`); persona prop is server-derived and `router.refresh()` updates the preview (`publish-persona.tsx:24-31`, `publish-chat.tsx:34-35`).
- **God-component check on `image-studio.tsx`:** 424 lines, but the engine (`useImageGeneration`), wand (`useGenerateWand`), picker, states and price are all extracted; what remains is one form. Not a god component.

## Test coverage map

| Surface | Suite | Covered | Gap |
|---|---|---|---|
| `POST /api/images/[id]/avatar` | `test:images` (`image-tests.ts:1193-1287`) | foreign image/target/persona 404, 400 shapes, new snapshot, byte copy, idempotence, deletion independence, refused 404, serve | `flag`-verdict apply; conflict 409; `bytes_missing` 410 (doc claims it, grep shows no assertion) |
| `POST /api/community/profile/avatar` | `persona-publish-tests.mjs:657-697` | anon 401, foreign 404, refused 404, pick, page render, logged-out serve, clear | explicit/flag image as public avatar (M3) |
| Modal DOM | `image-library.test.tsx:142-196` | reason, pick+apply, empty-vs-error, pick-only | loading frame (M1), stale state on reopen (L1) |
| Studio DOM | `image-studio.test.tsx` | 19 states incl. 402/429/refusal/outcome logging | none material |
| Blank editor generate → publish | — | — | untested path (L3) |
