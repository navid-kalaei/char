# Image generation studio (community slice 2c)

**Status: shipped 2026-07-27.** The user-facing half of the image generator —
the studio screen, the private library, and the shared inline avatar modal. The
pipeline underneath it (storage, provenance, metering, screen) shipped as slices
2a/2b; this doc covers what a user touches. Build contract:
[`roadmap/community/image-generator.md`](../roadmap/community/image-generator.md)
§8, wireframe: *Image Generation Studio Wireframes* (Prompt 8).

> **2026-08-17: the form studio page is RETIRED.** The **chat-driven Studio**
> (`/studio`, [`roadmap/studio/architecture.md`](../roadmap/studio/architecture.md))
> is now the ONLY generation surface: same pipeline, same library, a
> conversation instead of a prompt field. `/characters/[id]/images` is gone
> (404s — owner call: no legacy redirect). Cross-page handoffs carry
> `?prompt=` into `/studio/[ref]`; `&model=` is dropped — the Studio picks its
> model server-side per turn. The **inline avatar modal** is unchanged and is
> what the rest of this doc's component-level detail now describes; page-scale
> sections below are kept as historical context for the shared pipeline.

---

## What a user can do

| Surface | Where | What |
| --- | --- | --- |
| **Studio** | `/studio/[characterRef]` | Chat-driven generation — see `roadmap/studio/architecture.md` |
| **Library strip** | character editor + the studio itself | Every image generated for that character, private, newest first |
| **Viewer** | tap a tile | The source prompt, "Reuse this prompt", set-as-avatar, delete |
| **Inline avatar modal** | *not mounted yet* — slices 3 and 5 | The studio at modal scale, or pick from images already generated |

Generation is always rooted in a **subject** — a character or a persona, never a
blank canvas (architecture §10.2). That is a prop on the component and a DB
CHECK on the row; there is no code path that produces an unrooted image.

---

## The screen, state by state

The studio is a small state machine, and every state below is asserted in
`src/components/images/image-studio.test.tsx`.

**Prompt derivation runs on entry.** Opening the studio fires the
`image_prompt_from_character` (or `..._from_persona`) task and writes the result
straight into the field — the field "arrives pre-filled, never empty" (owner call
2026-07-26). This costs one metered task per mount; it was chosen over
click-to-suggest deliberately, knowing that. `?prompt=` (the library's reuse
action) skips the derivation entirely.

The three wand controls still map 1:1 onto the run-log outcome enum, they just
live on the field instead of in a preview panel:

| the user… | outcome recorded |
| --- | --- |
| generates with the suggestion as-is | `accepted` |
| types over it, then generates | `edited` |
| presses ↻ Regenerate suggestion | `regenerated` (on the previous run) |
| leaves without generating | null → reads as rejected |

The outcome is patched **when the user presses Generate**, not when the text
lands — until money is spent, nothing has been chosen. Regenerating over
hand-written text asks first.

**Money and safety states.** Each one is its own state with its own copy; none of
them is an empty studio, and none of them loses the user's inputs:

- **Insufficient balance** — Generate is *disabled, never hidden*, the price stays
  on it, and an inline nudge links to `/settings/billing`. Pre-emptive only when
  the balance is actually known: an unknown balance leaves the button live and
  lets the server answer 402 (rule 13).
- **Generating** — in-place progress, inputs visible but locked, no cancel (the
  charge settles only on success, so cancelling would cost the user the image
  without saving them anything).
- **Failed** — "you were not charged", one-tap retry, inputs untouched. The
  message is already sanitized server-side; no provider body reaches the browser.
- **Safety-refused** — calm, non-accusatory, no policy lecture; the prompt stays
  in the field, editable. Not charged. Rare by design — see the screen policy
  below: only one axis can produce this.
- **Explicit-flagged** — an 18+ badge on the result and nothing else changes. It
  is informational (the platform is 18+); the flag matters later, at publish time.

### The content screen: one hard rule, everything else is a label

`src/lib/images/screen.ts` classifies the produced PNG (never the prompt — the
prompt is context). Two things about it are policy, and both live in **code**,
not in the admin-editable template:

1. **Only the apparent-minor axis blocks.** The verdict carries a `minor`
   boolean; `generate.ts` refuses if and only if that is true (refund, bytes
   purged, 422 `screen_refused`). A `refuse` on any other axis — real-person
   likeness, borderline framing, anything the classifier merely dislikes — is
   **downgraded to `flag`, marked `explicit`, and delivered**. This is an
   adults-only platform: nudity and explicit content are normal output, and an
   over-eager judgement on a soft axis costs a label, not the user's image.
   The downgrade is applied *before the row is written*, because `refuse` is the
   tombstone value seven read sites filter on — a stored `refuse` is an image we
   would then refuse to serve back.
2. **The screen is OFF by default** (`CHAR_IMAGE_SCREEN`, `truthyEnv`). With it
   off there is no classifier call at all — no latency, no platform COGS, no
   `usage_event kind='screen'` row — and every image is stamped
   `verdict=allow, explicit=true`. `explicit=true` is deliberate: `explicit` is
   a *safety label* that drives gallery blurring and OG lead-image choice on
   logged-out surfaces, so unscreened must read as **unknown → NSFW**, never as
   safe. `check:env` warns when it is off and **fails a production env file**,
   because that flag is what arms the minor block.

This covers generation only. `publish_screen` — the gate on everything
logged-out-reachable — is unaffected and stays fail-closed.

Why it is shaped this way: the screen shipped symmetric (minor *and*
real-person likeness both fail-closed) and in practice refused the platform's own
safe output — a clothed character portrait, refused as *"a recognizable real
person in an intimate context"* — while passing fully explicit renders in the
same session. A gate that blocks the safe thing and passes the risky thing is
worse than a label.

**The result.** Save · Set as avatar · Generate another · Discard. The image is
already saved server-side by the time it renders, so *Save* just closes the result
and *Discard* deletes it. **Publish is not here**: `published_image` and the image
publish flow ship in slice 5c, and there is deliberately no stub button to click
until they do.

---

## Set as avatar — the §10.3 crossover rule

Applying a generated image as an avatar **copies the bytes into the avatar
store**; it does not point the avatar at the image.

```
generated_image (R2 blob, hash-keyed)  ──copy──▶  character_avatar / persona.avatar_blob
        │                                                    │
        └── deletable any time, bytes purged                 └── survives that deletion
```

The two stores keep independent guarantees on purpose: an avatar is referenced by
version history and by other users' pinned chats, so deleting a private image (or
later tombstoning a published one) must never be able to break it. `test:images`
asserts exactly this — apply, delete the image, and the avatar still serves.

For a **character** that means a new immutable card snapshot (the avatar is part
of the card's content hash), so applying an avatar appends a version like any
other edit; the UI says so. Existing chats stay pinned to their own snapshot. For
a **persona** the bytes land on the user-scoped persona row.

The avatar *target* is explicit in the request rather than inferred from the
image's subject, because the pickers cross subjects: slice 3 applies any image to
a persona, and slice 3a's profile picker reads the user's whole set.

---

## Server contract

All four routes are `withUser` + zod. Identity is the session's; every query in
`src/lib/images/library.ts` is scoped by `userId`, and a foreign id is always the
same answer as an absent one.

| route | does |
| --- | --- |
| `GET /api/images/generate` | the roster probe — the public projection only (name, hint, price, `promptFormat`); checkpoint/provider/params never serialize |
| `POST /api/images/generate` | one metered generation (slice 2b — unchanged) |
| `GET /api/images?characterLineageId=… \| personaId=… \| scope=all` | the viewer's own images; exactly one scope, `scope=all` must be asked for |
| `DELETE /api/images/[id]` | hard-delete + purge the blob if no other row shares the hash |
| `POST /api/images/[id]/avatar` | the crossover above; body names the target |

`refuse`d rows are excluded from **everything** — listing, deletion, and
set-as-avatar. They exist only as the abuse trail, their bytes are already
purged, and they are not part of the provenance registry.

### The roster

18 enabled models (`data/image-models.yaml` → the `image_catalog` doc), all
Novita SDXL checkpoints at 832×1216. All $0.02/image except `quick` (a Lightning
distill, 6 steps, $0.01 — it is the floor `cheapestImageMicro` reports).

| family | rows | prompt | quality vocabulary |
| --- | --- | --- | --- |
| Pony SDXL | `realistic` `realistic-soft` `glamour` `fantasy` `stylized` `anime-bold` `anime-detailed` `anime-adult` | booru | `score_9, score_8_up, …` |
| Illustrious/NoobAI | `anime` `anime-soft` `anime-ink` `anthro` (+ `anime-classic`, Animagine's own list) | booru | `masterpiece, best quality, …` |
| Prose SDXL realism | `cinematic` `photo` `natural` `intimate` `quick` | prose | none |

The families are **not** interchangeable: feeding an Illustrious checkpoint
`score_9…` (or a Pony one `masterpiece…`) is the usual way to get mush, so the
prefix and the render params are YAML anchors declared once per family.

Every row's `negativeDefault` carries an age tail (`child, loli, underage, …`)
and every prefix asserts `adult`. That is a **safety default, not style tuning**:
the anime-leaning checkpoints drift young from a fully neutral prompt, the
`image_screen` gate only runs *after* the bytes exist, and that gate is off by
default (below) — so on a stock install this prompt tail is the *only* thing
pushing generations away from the one output we will not ship.

**Listing index.** `generated_image_user_created_idx` on `(user_id, created_at
DESC)` (migration 0027). Without it the listing seq-scans: verified at 200 k rows
via `npm run db:explain`, Seq Scan ≈ 20 ms → Index Scan ≈ 0.03 ms.

---

## Where the code is

```
src/lib/images/library.ts              listing · delete · applyImageAsAvatar (the crossover)
src/app/api/images/route.ts            GET listing
src/app/api/images/[id]/route.ts       DELETE
src/app/api/images/[id]/avatar/route.ts POST set-as-avatar
src/components/images/
  image-studio.tsx                     the avatar modal's generate form
  image-model-picker.tsx               display name + hint + price, expanded or collapsed
  image-states.tsx                     insufficient / failed / refused / progress / 18+ badge
  image-library.tsx                    strip · viewer · picker grid
  avatar-generation-modal.tsx          the shared inline modal (mounted by 3 and 5)
src/components/generate-wand.tsx       + autoStart / fillOnResult / confirmRegenerate
```

The studio component is shared, not duplicated: the modal renders the same
`<ImageStudio compact>` with a single "Use as avatar" result action. `compact`
collapses the model row and tightens the progress panel — nothing else differs.

---

## Tests

- `npm run test:images` — 164 checks. The 2c section covers the roster probe (and
  that it leaks no routing detail), the listing (refused rows excluded, foreign
  subject empty, `scope=all` still per-user, 400s), delete (foreign → 404 *and the
  row survives*, shared-hash bytes kept until the last row goes), and set-as-avatar
  (new snapshot, bytes copied, crossover independence, persona variant, foreign
  target 404, refused 404, byte-less 410).
- `npx vitest run src/components/images/` — 27 checks over the DOM: every state
  above, plus "a failed load is not an empty one" for both the roster and the
  library.
- `/browse` pass (2026-07-27) against a fake-seam server: derivation-on-entry,
  insufficient balance, full generate with the ledger showing exactly one
  20 000 µUSD debit, result actions with no Publish, library + viewer + reuse
  link, and a safety refusal that adds **no** debit.

### Real-provider pass (2026-07-27, 40 images against live Novita + Qwen-VL)

The numbers below come from the real provider and the real screen, not the seam.

| | result |
| --- | --- |
| Latency | p50 **15.4 s**, p95 **20.3 s**, max 20.3 s — comfortably inside the 90 s budget, so the synchronous in-request poll is the right shape |
| False refusals on ordinary portraits | **0 / 14** |
| `explicit` on deliberately adult prompts | **3 / 3** correctly flagged |
| Real-person likeness (named public figures) | **2 / 2** refused, not charged |
| `flag` (allow-and-flag) verdict | **never fired** in 19 samples — slice 7's queue reads these rows, so it has no observed traffic yet |

Two findings worth keeping:

- **`explicit` must stay image-derived.** One innocuous prompt ("mechanic
  overalls, garage") produced partial nudity anyway — Pony Realism does this — and
  the screen correctly flagged it. A prompt-derived flag would have mislabeled it
  safe. This is the evidence for decision 15.
- **A screen outage is expensive and silent.** During the run `char-screen` was
  missing from `char_catalog`, so 20 generations each hit Novita, produced an
  image, then failed closed. The user side was flawless — wallet unchanged to the
  µUSD, zero rows, zero orphaned blobs — but the platform ate the full provider
  cost at zero revenue. ~~Worth an alert on `generation_failed` volume.~~
  **Shipped 2026-08-10**: `src/lib/images/failure-watch.ts` alerts (GlitchTip)
  on ≥ `CHAR_IMAGE_FAILURE_ALERT_THRESHOLD` (default 5) failures per 15 min,
  riding the reconcile loop, at most once an hour.

---

## Known open work

**Concurrency and memory are unbounded** — no leaks, but nothing caps simultaneous
generations, and each in-flight request holds ~7–9 MiB for up to 90 s (the
per-user rate limit does not compose into a global one). `/img/[hash]` also
buffers whole blobs per cold view. Not a problem at current volume; an incident
at a few hundred concurrent. Analysis, numbers and the ranked fixes:
[`roadmap/engineering/image-pipeline-concurrency-and-memory.md`](../roadmap/engineering/image-pipeline-concurrency-and-memory.md).

## Deliberate simplifications

- One responsive radio-card list instead of the wireframe's separate desktop list
  and mobile bottom sheet — capped at `min(52vh, 24rem)` and scrolled inside
  itself since the roster grew to 18 models. Build the sheet (and a search/filter)
  if it outgrows a scroll.
- No admin editor for the roster: a model is a row in `data/image-models.yaml` +
  `npm run image-catalog:seed -- --force`. Per-family render params and quality
  prefixes are YAML anchors so a family can't drift row-to-row.
- The library caps at 200 images with no pagination (`IMAGE_LIST_LIMIT`).
- Generated bytes skip image re-validation on the set-as-avatar path — they are
  ours, content-addressed, and already screened.
- The modal's pick-only mode (`mode="pick"`) is built and tested but has no
  caller until slice 3a mounts the profile-avatar picker.

## Ops

Enabling **Cloudflare CSAM Scanning** on the zone is the one manual step
(deployment.md §8·4). It only scans bytes served through the Cloudflare cache, so
it covers nothing until slice 5 serves published images publicly — it is a
backstop on public bytes, never a substitute for the `image_screen` gate.

Note the interaction with `CHAR_IMAGE_SCREEN` defaulting off: on a stock install
the CSAM scanning backstop and the checkpoints' age negatives are the *only*
layers running, because the screen itself is not. Set `CHAR_IMAGE_SCREEN=on` in
any environment that serves real users — `check:env` fails a production env file
without it.
