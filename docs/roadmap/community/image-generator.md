# Image generator — build spec (community slice 2)

Status: **owner-approved; COMPLETE.** 2a (§3 + §7 — storage, provenance,
serving) and 2b (§§2, 4–6 — catalog, prompt tasks, generation, screen) shipped
2026-07-26; **2c (§8 — the studio UI) shipped 2026-07-27** — current truth for
what users touch now lives in `docs/features/image-studio.md`. Turns the
decided economics of `architecture.md` §11.1 + §3.3 + §10.1–10.3 into the
build contract for plan.md slice 2. Nothing here re-opens a decision; the new
material is the roster, the prices, and the concrete seams. 2b deltas vs. this
spec, all recorded in plan.md's ledger entry: the fake seam grew prompt-marker
verdict control; `image_screen` gained the registry's `internal: true` class
(rejected by /api/tasks/generate); the screen model pin is the active prompt
row's model (seed `char-screen`) rather than a catalog pointer — same
repin-without-deploy property, one fewer mechanism.

## 1. Decisions locked (owner, 2026-07-26)

- **Roster: ONE model at launch** — Pony Realism v2.2 (photoreal, booru
  prompts, explicit-capable; the `image-director` pipeline's primary). More
  models = new catalog rows later, zero code.
- **Pricing: per-model price stored in the catalog** (mirrors `char_catalog`'s
  admin-set ALL-IN price). Originally seeded at ~2–3× estimated COGS; since
  2026-08-03 the rule is **sell = 2× the MEASURED Novita cost** — current
  numbers + measurement method live in
  `docs/operations/image-model-pricing.md` (the $0.02 figures below are the
  historical launch prices, kept for the paper trail).
- Already decided upstream (§11.1, restated for one-page completeness):
  **paid-only** (no free tier; unfunded users can't pass the avatar gate —
  accepted), **metered on the prepaid wallet, refund on failure**, provider
  routing **hidden** behind display name + hint tag, **explicit flag + screen
  at generation**, prompts derived by registry tasks and surfaced through
  `generate-wand.tsx`.

### Seed roster (admin-tunable values, not constants)

> **Superseded 2026-08-03.** The launch-day one-model roster below is history;
> the live roster is 18 models and the current truth is
> [`docs/features/image-studio.md` § The roster](../../features/image-studio.md#the-roster).
> It grew exactly as this spec predicted — rows in `data/image-models.yaml` plus
> a reseed, zero code. §76's "no admin UI, one model" premise is therefore spent:
> the roster is past the ~4-model threshold that was supposed to trigger the
> editor, and it is still a YAML edit.

| catalog id | display name | hint tag | checkpoint (Novita) | user price | est. COGS |
| --- | --- | --- | --- | --- | --- |
| `realistic` | Realistic | photorealistic | `ponyRealism_v22MainVAE_822476.safetensors` | **$0.02/image** (20 000 µUSD) | ~$0.006–0.01 |

Params (from the proven `image-director` config): 832×1216 portrait, 32
steps, guidance 6, sampler `DPM++ 2M Karras`, booru format,
`qualityPrefix: "score_9, score_8_up, score_7_up, source_realistic"`,
`negativeDefault: "score_6, score_5, score_4"`. No user-facing size/step
knobs in v1 — one click, one portrait image, price shown on the button.

## 2. Catalog seam — `image_catalog`

A **separate singleton JSONB doc** (`image_catalog`), same machinery as
`char_catalog` (item #17): `mutateDoc` singleton row, credentials encrypted
via `crypto/secret-box.ts` (`credentials_enc`), plaintext prices, loader with
`updated_at` cross-replica probe, YAML **seed-only** file
(`image-models.yaml`) + `seedIfAbsent`/`reimportFromFile`. Not a bolt-on to
`char_catalog` — the row shape shares almost nothing with a text model
(per-image price vs per-token, render params vs sampling).

```ts
// src/lib/images/image-catalog.ts
interface ImageModel {
  id: string;                 // branded id, e.g. "realistic"
  name: string;               // display name users see
  hintTag: string;            // "photorealistic" — the ONLY routing hint shown
  enabled: boolean;
  priceMicroPerImage: number; // user price, µUSD (ALL-IN)
  costMicroPerImage?: number; // operator-declared COGS (margin analytics only)
  promptFormat: "booru" | "prose"; // branches the derivation task template
  explicitCapable: boolean;   // FLUX-class refuses hardcore; UX + screen hint
  qualityPrefix?: string;     // prepended server-side; never in the user's prompt
  negativeDefault?: string;   // appended server-side
  backend: {
    provider: "novita";       // closed union; new provider = new variant + assertNever
    credential: string;       // name in the encrypted credentials block
    checkpoint: string;       // real model_name sent upstream — never reaches the browser
    params: { width: number; height: number; steps: number; guidance: number; sampler: string };
  };
}
```

- One backend per model, no failover chain.
  <!-- ponytail: single backend; add priority list when a second image provider exists -->
- **No admin UI in slice 2** — one model; roster edits go through the seed
  file + reimport (the `char_catalog` reimport pattern). Build the admin
  editor when the roster grows past what a YAML edit tolerates.
  <!-- ponytail: YAML+reimport instead of /admin editor; add UI at ~4+ models -->
- Public projection (`getPublicImageCatalog`): `{ id, name, hintTag,
  priceMicroPerImage, explicitCapable }` — checkpoint/provider/params never
  serialize to the client (the display-name seam, §11.1).

## 3. Data model — `generated_image` (Drizzle migration) — ✅ SHIPPED (migration 0025)

Per §3.3, private-only in slice 2 (`published_image` is slice 5):

| column | notes |
| --- | --- |
| `id` uuid PK | |
| `user_id` | every read/write scoped by it (isolation rule 6) |
| `character_lineage_id` / `persona_id` | both nullable FKs, `CHECK` exactly one set (§10.2 rooting) |
| `hash` text NOT NULL, **indexed** | sha256 hex of the bytes = the R2 key = the provenance registry (§10.2) |
| `model_id` text | branded catalog id |
| `prompt` / `negative` text | the FINAL user-approved prompt (post-wand), §11.1; quality prefix/negative default NOT included (catalog-owned) |
| `params` jsonb | `{ checkpoint, width, height, steps, guidance, sampler, seed }` as generated — zod-parsed on read (rule 4) |
| `explicit` boolean NOT NULL | stamped from the screen verdict, not a user toggle — unforgeable (decision 15) |
| `screen_verdict` text | `allow` \| `flag` \| `refuse` (closed union) + `screen_reason` text nullable |
| `created_at` | |

- **Provenance membership helper** (`src/lib/images/provenance.ts`):
  `ownsGeneratedHash(userId, hash)` → one indexed lookup on `(hash)` filtered
  by `user_id` + `screen_verdict <> 'refuse'`. This is the §10.2 gate every
  publish path (slices 3/5) calls. `findOwnedImage()` is the same query when the
  caller needs the row (the serving route).
- **Deletion** (§10.3: private images freely deletable): hard-delete the row,
  then purge the R2 object **iff no other `generated_image` row shares the
  hash** (slice 5's purge helper re-checks `published_image` refs too).
- EXPLAIN the hash lookup at 200k rows before shipping (fragility rule 14) —
  done: index scan on `generated_image_hash_idx`, 0.03 ms at 200k rows.

## 4. Prompt derivation — two registry tasks

Two new `TASK_DEFS` entries on the existing metered `runTask` spine (they are
ordinary LLM tasks; the image call itself is not — §5):

- **`image_prompt_from_character`** — variables: card fields (name,
  description, personality, tags) + `prompt_format` + `hint_tag` from the
  chosen model. Template branches booru vs prose (§11.1); prompt text lives in
  the `llm_prompt` store → owner-tunable in `/admin/prompts` like every task.
- **`image_prompt_from_persona`** — same shape rooted in persona name +
  description (§10.2's persona-avatar requirement).
- Output: the scene/appearance **positive prompt only** (+ optional negative
  additions). Quality prefix and default negatives are catalog fields applied
  server-side at generation — the split `image-director` proved out; the user
  never sees or edits score tags.
- `failurePolicy: "fail_loud"` — no deterministic fallback; the wand's Edit
  path (user hand-writes the prompt) is the fallback.
- UI: `generate-wand.tsx` Accept/Regenerate/Edit on the studio prompt field,
  outcomes recorded via `recordTaskOutcome` as usual. The **final** accepted/
  edited prompt is what's stored on `generated_image`.

## 5. Generation flow — `POST /api/images/generate`

`withUser` + zod (`readJsonBody`). Body:
`{ modelId, subject: { characterLineageId? | personaId? }, prompt, negative?, seed? }`.
Ordered gates (task-executor style — each maps to a typed error the client
can render):

1. **Auth** — `withUser` (18+ lockout central).
2. **Validate** — zod; exactly one subject id.
3. **Subject ownership** — lineage/persona row scoped by `userId`; miss = 404
   (cross-user probe indistinguishable from absent).
4. **Catalog resolve** — enabled model or `feature_disabled`-class error.
5. **Rate limit** — per-user, reuse the task-rate-limit pattern; seed
   **5 generations/min** (a knob, not a constant).
6. **Reserve** — wallet reserve of `priceMicroPerImage` (ordering per
   `billing/timing.ts`); insufficient → the `runTask`-shaped
   `insufficient_balance` error with `requiredMicro`/`availableMicro`.
7. **Generate** — Novita async txt2img (submit + poll, the
   `novita-image.mjs` contract, prod key from the catalog credential — NOT
   `scripts/.env`), server-side within the request, **hard timeout 90 s**.
   <!-- ponytail: synchronous in-request poll (SDXL ≈ 5–15 s); job table + client polling if p95 ever nears proxy timeouts -->
8. **Store** — download bytes → sha256 → R2 `put` (key = hash; idempotent).
9. **Screen** — §6 below → `{ verdict, explicit, reason }`.
10. **Record** — insert `generated_image` row.
11. **Settle or refund**:
    - success + `allow`/`flag` → settle the reserve (debit the price).
    - provider error / timeout → **full refund**, row NOT inserted, error
      sanitized via `upstream-error.ts` (never a raw Novita body).
    - screen `refuse` → **full refund**, R2 bytes **purged**, row KEPT
      (hash + prompt + verdict = the abuse trail; excluded from provenance
      and from every listing). The user sees the refusal reason, pays
      nothing, and no refused imagery is retained.
12. Response: `{ id, hash, url: "/img/<hash>", explicit, verdict }`.

Money trail: the wallet ledger entry (`refId = generated_image.id`) is the
source of truth; a leaked reserve (process death mid-flow) is caught by the
existing wallet reconciler. Analytics: one `image_generated` event
(model id, verdict, explicit, latency) — funnels only, not billing.

## 6. Screen at generation (§10.1)

- New **`image_screen`** task in the registry — prompt owner-tunable in
  `/admin/prompts` like the rest. It needs **image input**, which `runTask`
  doesn't support today: extend the executor with an optional image part
  (base64) on the provider call — used only by this task. Screen model: a
  vision-capable catalog model pinned the way `resolveExtractionModel` pins
  extraction (seed: the Qwen-VL-class model `image-director` already uses as
  critic).
- Input: the generated bytes + the prompt + the model's hint tag. Output
  (strict JSON, zod-parsed): `{ verdict: allow|flag|refuse, explicit:
  boolean, reason? }`.
- **Fail-closed**: screen unavailable/unparseable → treat as generation
  failure (refund, nothing delivered, bytes purged). Never deliver an
  unscreened image — the provenance registry must only ever contain screened
  hashes.
- Tuned strictest on **apparent-minor** and **real-person likeness / NCII**
  (§10.1 — photoreal is allowed, so content axes carry the risk).
- `explicit` comes from this verdict — classifier-stamped, consistent across
  models, no user self-labeling.
- Screen COGS (a fraction of a cent per call) is platform cost inside the
  markup — **not** debited to the user.
- `flag` = §10.1 allow-and-flag: image delivered normally; slice 7's queue
  reads `screen_verdict = 'flag'` rows (no `content_report` write needed —
  that table doesn't exist until slice 3).
- Edge layer: enable **Cloudflare CSAM Scanning** on the zone (ops task —
  deployment.md §8 has the exact dashboard path). ⚠ Verified 2026-07-26: it only
  scans content served **through the Cloudflare cache**, so it covers nothing
  until slice 5 serves published images `public, max-age=86400` — private images
  (`Cache-Control: private`) never enter the edge cache. It is a backstop on
  public bytes, NOT a substitute for this fail-closed `image_screen` gate, and it
  has no dev/local equivalent (a zone feature, not an app feature).

## 7. R2 storage & serving contract (§3.3) — ✅ SHIPPED (stage 2a, 2026-07-26)

- **Bucket**: private; key = content hash; bytes are dumb blobs, Postgres is
  the index/recovery story. Client: `@aws-sdk/client-s3` (S3-compatible API)
  — the slice's one new dependency; hand-rolling SigV4 is where lazy becomes
  a security bug. Wrapper is **`src/lib/images/blobs.ts`** (put/get/delete/head)
  — named for what it is, since it also carries the dev fallback below.
- **Env contract** (all four in `.env.production.example`, the compose
  `environment:` map, `check:env`, deployment.md §0 + §8): `CHAR_R2_ENDPOINT`,
  `CHAR_R2_BUCKET`, `CHAR_R2_ACCESS_KEY_ID`, `CHAR_R2_SECRET_ACCESS_KEY`. None
  are `NEXT_PUBLIC_*` — no Dockerfile ARG plumbing; `check:env` errors on a
  `NEXT_PUBLIC_` mirror, on a partial set, and on a public `r2.dev` endpoint.
  **Local dev/test = `data/blobs/<hash>` on disk** when the four are absent
  (owner call 2026-07-26, chosen over MinIO so the suite needs no Docker); it
  throws under `NODE_ENV=production`, so it can't become the prod path.
- **Serving route `/img/[hash]`** — the single authorization choke point:
  - `isPublic` **prefix** entry in `src/proxy.ts` with the required comment
    (security rule 5) — it must serve logged-out visitors and OG scrapers,
    and it self-authorizes per image.
  - Slice 2a logic: row exists + owner session → serve with
    `Cache-Control: private, max-age=3600` + `Vary: Cookie`; anything else (no
    row, foreign user, logged-out, stored minor, `refuse` verdict, missing
    bytes, malformed hash) → **404**, one shape.
  - Slice 5 extends: published + not tombstoned/hidden → public,
    `Cache-Control: public, max-age=86400` (the bounded ~24 h TTL). Nothing in
    2a can be public — `published_image` is slice 5's table — so 2a's
    logged-out test asserts the request REACHES the route (404, not a
    307 to `/login`), which is what the `PUBLIC_PATHS` entry buys.
- **Cache-purge helper**: `src/lib/images/purge.ts` (Cloudflare purge-by-URL,
  `CLOUDFLARE_ZONE_ID` + `CLOUDFLARE_PURGE_TOKEN`, batched at 30, never throws,
  reports failures). Slice 5's tombstone path calls it.
- **Backups doc note** (shipped): no nightly blob dump — R2 durability +
  the `generated_image` index is the recovery story.

## 8. UI (Prompt 8) — ✅ SHIPPED (stage 2c, 2026-07-27)

Built to the *Image Generation Studio Wireframes* file. **Feature doc (current
truth): `docs/features/image-studio.md`.** Deltas from this spec, all deliberate:
the prompt field is derived ON ENTRY rather than click-to-suggest (owner call —
one metered task per mount, implemented as `generate-wand.tsx`'s new
`autoStart`/`fillOnResult`/`confirmRegenerate` props); Publish is **absent**, not
a stub button; `promptFormat` joined the public catalog projection (the
derivation task takes it as a variable); the model picker is one responsive
radio-card list rather than a desktop list plus a mobile sheet.

The requirements the wireframe had to cover, all met:

- **Studio** (private page inside the gated `(app)` group — no route-group
  trap): model picker showing display name + hint tag + price; prompt field
  with the wand mount; generate button labeled with the price; progress
  state; result with Keep / Delete / **stubbed Publish** (live in slice 5).
- **Private library strip** on the character editor (the user's generated
  images for that lineage, `userId`-scoped).
- **Inline avatar-generation modal** — the shared component (§10.2):
  character- and persona-rooted, generate-with-progress or pick-from-existing;
  built here, mounted by slices 3 (persona publish, profile pick) and 5
  (import/remix publish).
- Insufficient-balance state links to top-up; a failed generation shows the
  sanitized reason and the refund ("you were not charged") — failure is its
  own state, never an empty library (rule 13).

## 9. Tests (`npm run test:images` + `npx vitest run src/components/images/`)

Booted-server suite + a fake-provider seam **`CHAR_FAKE_IMAGE`** (returns a
fixed PNG; triple-contained exactly like `CHAR_FAKE_INFERENCE`: NODE_ENV +
flag + `check:env`), so metering/screen/storage run real with zero spend:

- Happy path: debit = catalog price, row + R2 object + hash present,
  `/img/[hash]` serves the owner.
- Isolation: foreign `characterLineageId`/`personaId` → 404; foreign or
  logged-out `/img/[hash]` → 404; listing scoped.
- Money: insufficient balance → typed error, **no debit**; provider failure
  and screen-refuse → ledger nets to zero (refund), refused bytes absent
  from R2, refused hash rejected by the provenance helper.
- Screen: verdict + explicit stamped on the row; screen-failure path refunds
  (fail-closed); `flag` still delivers.
- Provenance: `ownsGeneratedHash` refuses a hash not in the registry
  (uploaded/foreign bytes — the §10.2 membership test).
- Rate limit; `test:route-guard` (new route + the `/img/` public-prefix
  allowlist entry); `check:env` green with the four R2 vars.

## 10. Out of scope (deliberate, do not build hooks)

- `published_image`, the publish action, gallery/lightbox — slice 5 (Publish
  stays a stub).
- Profile-avatar pick-from-existing — slice 3a (the modal built here is the
  vehicle).
- The image-director critique loop (render → vision-critique → refine) — v2,
  3–5× cost; the seam (it wraps the same generate call) stays clean by
  construction.
- Promo codes / free generations (§11.2 — explicitly no speculative hooks).
- Multi-image batches, size/step knobs, negative-prompt UI beyond a plain
  optional field.

## Owner review checklist

- [ ] $0.02/image seed price for `realistic` (≈2–3× the ~$0.006–0.01 COGS).
- [ ] Display name "Realistic" / hint tag "photorealistic" (rename is a YAML
      edit).
- [ ] Screen-refuse posture: refund + purge bytes + keep the row as abuse
      trail.
- [ ] 5 generations/min seed rate limit.
- [ ] `@aws-sdk/client-s3` as the slice's one new dependency.
