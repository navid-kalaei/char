# Persona publishing — `/p/[id]` (community slice 3a)

Shipped 2026-07-27 (`feat/community-persona-publishing-3a`). The first
user-facing publish path across the per-user isolation boundary, and the first
mounts of the shared `IrreversibilityModal` and `Tombstone` community
primitives. Contract: `docs/roadmap/community/architecture.md` §3.4, §7, §8,
§10.1, §10.2; wireframe: "Persona Publishing Wireframes.dc.html" (Claude
Design project, see plan.md §Wireframes). 3b adds reactions, reports, bio UI
and "Use this persona".

## What a user can do

- **Publish a persona** from its editor (`/personas/[id]` → Community section).
  The publish is confirmed through the irreversibility modal: a preview of
  exactly what goes public (avatar · name · description · "published as
  *name @handle*"), the consequences list, and an explicit agree checkbox that
  gates the CTA. Unsaved edits disable the CTA ("Save your changes first") —
  the server snapshots the SAVED row.
- **Republish after edits** — appends version N+1 to the SAME public identity
  (never a new page). Every version stays frozen and public; the page shows a
  version timeline and `?v=N` renders an old version read-only.
- **Pass the §10.2 avatar gate** — a persona avatar goes public only if its
  bytes hash-match one of the user's own non-refused generated images. The
  gate REFUSES uploaded bytes (422 `avatar_not_generated`) and the modal then
  offers both ways forward: generate one inline (the 2c avatar modal in
  persona-rooted mode; applying is the §10.3 byte copy onto the persona) or
  publish avatar-less (neutral initials on the public page). Never a dead-end.
- **Delete → tombstone.** Deleting the private persona leaves the permanent,
  attributed stub at `/p/[id]` (wireframe §05): author/account removals keep
  the linked attribution chip; a moderation removal scrubs chip and avatar.
  Version rows and their avatar byte copies survive — pinned snapshots in
  published chats (slice 4) keep rendering. A removed publication can never be
  republished (409).
- **Pick a public profile avatar** (`/u/[handle]` own view) from ALL their
  generated images — §10.2 pick-only, no upload, no fresh generation. The
  profile's personas tab and count now list live published personas.

## Server contract

| Route | Guard | Notes |
| --- | --- | --- |
| `POST /api/community/personas/[id]/publish` | `withUser` + zod + `emailVerifiedGate` (§9) + `persona_publish` rate bucket | Body `{avatarless?: bool}`. Gate order: ownership (foreign = 404) → §10.2 avatar gate (422, BEFORE the screen so a miss costs no LLM call) → `publish_screen` (fail-closed: refuse 422 with reason, error 503, flag stored) → versioned upsert. Returns `{publicId, seq, url}` (`PersonaPublishedSchema`). |
| `POST /api/community/profile/avatar` | `withUser` + zod | `{imageId}` picks (owned + non-refused only; foreign/unknown/refused = same 404), `{imageId: null}` clears. Writes the `user.avatar_image_hash` POINTER — reads re-verify provenance, so image deletion falls back to initials. |
| `GET /p/[id]/[[...slug]]` | `(public)` group | Id-canonical (§7.1): bare/stale slugs 308; `?v=N` frozen views; tombstones 200 + noindex. |
| `GET /api/public-avatars/persona/[id]/[seq]` | self-authorizing | Version-avatar byte copy; 404 for moderation-removed personas + avatar-less versions; author tombstones keep serving. |
| `GET /img/[hash]` | self-authorizing | Gained its first PUBLIC branch: a hash that is some non-banned user's current, provenance-verified profile avatar serves to anyone (`public, max-age=86400`). |

`publish_screen` is an **internal** registry task (rejected by
`/api/tasks/generations`), platform-paid, pinned to `char-screen`, with the
hard-block category list injected from the SAME `moderation-policy.yaml` that
gates card imports. It is deliberately NOT `moderateCardText` — that runs on
the user's own connection, which a publish gate must never trust. Executor:
`src/lib/community/publish-screen.ts` (fail-closed; fake markers
`FAKE_SCREEN_REFUSE/FLAG/ERROR` under `CHAR_FAKE_INFERENCE`).

Schema (migration 0028): `published_persona` (public id per §7.1 — 12 chars,
unambiguous alphabet, PK-arbitrated; unique `(source_user_id,
source_persona_id)` makes republish append-only), `published_persona_version`
(name/description/avatar byte copy/`screen_verdict`, PK `(public_id, seq)`),
`persona.based_on_public_id/seq` (dormant, 3b), `user.avatar_image_hash`
(hand-SQL — Better-Auth-owned table — + partial index for the `/img` reverse
lookup).

## Where the code is

```
src/lib/community/published-personas.ts   publish/republish/tombstone + reads
src/lib/community/publish-screen.ts       §10.1 executor (fail-closed)
src/lib/short-id.ts                       §7.1 id alphabet + generator (moved from community/public-id.ts)
src/lib/community/guards.ts               emailVerifiedGate (§9, reused 3b+)
src/lib/community/urls.ts                 + slugify() + personaUrl()
src/lib/community/profiles.ts             + avatarHash resolution, setProfileAvatar,
                                            isPublicProfileAvatar (/img branch)
src/components/community/irreversibility-modal.tsx   shared 4-slot template
src/components/community/tombstone.tsx               shared stub primitive
src/app/(public)/p/[id]/[[...slug]]/page.tsx         the public page
src/app/(app)/personas/publish-persona.tsx           the flow (confirm/gate/generate/done)
src/app/(public)/u/[handle]/profile-avatar.tsx       pick-only picker mount
```

Gotchas learned here:

- **Radix `AvatarImage` renders NOTHING during SSR** (it waits for a
  client-side load) — public, crawlable pages use a plain `<img>` for
  hero/profile avatars or the image is missing from the no-JS HTML.
- **Drizzle renders outer columns UNQUALIFIED inside a raw correlated
  subquery** — `${user.id}` became bare `"id"`, which resolved against the
  subquery's own table and silently made an EXISTS always-false. Qualify via
  the table (`${user}."id"`); rule 15 (execute, don't just typecheck) is what
  caught it.
- **`AvatarGenerationModal` calls `onApply` THEN `onClose`** — a flow that
  routes `onClose` somewhere must not clobber the step a successful apply just
  set (see the functional `setStep` in `publish-persona.tsx`).
- **Test harnesses must not share ports**: `waitForServer` can't tell your
  server from a stale one, and a foreign server "passes" the wait with the
  wrong env. `test:persona-publish` runs on 3194 and aborts loudly if the port
  already answers.

## Verification

`npm run test:persona-publish` — 83 booted-server checks (port 3194,
`CHAR_FAKE_INFERENCE` marker-driven screen, raised rate knobs): route gates
(401 / 403 unverified / 400 / 404 foreign), version immutability, the screen
matrix (refuse/error/flag), the avatar-gate matrix (uploaded bytes refused,
avatarless, provenance pass, refused-row excluded), isolation, the seven-state
gate matrix for `/p/[id]`, slug 308s + `?v=` + the 404 family, crawlability +
noindex, tombstone family (author/moderation/pinned-snapshot survival), and
the profile-avatar pick/clear + `/img` public-branch round trip. Plus:
`test:profile` (45), `test:images` (164), vitest (312), `test:route-guard`,
`tsc`, lint, and a `/browse` pass over publish (incl. the avatar gate +
inline generation), a screen refusal, a profile pick, and the tombstoned page.

**Real-provider pass (2026-07-27, no fake seams, prod-default knobs)** — the
fake seams prove code paths, not payload shape, so the new external surface was
re-verified against the real providers:

- `publish_screen` on the real `char-screen` pin (qwen2.5-vl-72b, structured
  output): clean persona → **allow** in ~2 s; an apparent-minor probe →
  **refuse** with a precise reason ("involves a minor … strictly prohibited");
  a real-person-likeness probe → **refuse** ("sexualizes a recognizable real
  person"). Both fail-closed axes hold on the live model with the seed
  template.
- The full avatar chain with REAL bytes: one real Novita generation (25 s,
  $0.02 debited exactly once, allow verdict from the real multimodal screen),
  §10.3 byte copy, gate pass on republish, and the 1.92 MB version avatar +
  `/img` profile avatar both served logged-out with `public, max-age=86400`.
- The production-default rate limit over HTTP: the 6th publish inside a minute
  → 429 + `Retry-After: 60` (closing the earlier shared-limiter-only
  residual). Publishes themselves debited the user nothing (the screen is
  platform-paid).

Still environment-gated, not covered locally: R2 (dev uses the disk fallback;
the R2 path is exercised by staging/prod config) and the Cloudflare CDN/purge
behavior in front of `/img` — both deploy-time concerns (deployment.md §8).
