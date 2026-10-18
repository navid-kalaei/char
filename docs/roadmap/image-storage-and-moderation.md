# Image Storage & Moderation — Feature Reference

> **Status:** Image **storage** shipped; **moderation** is the remaining forward-looking half.
> Character avatars live in the blob store (R2, `<hash>.avatar`, deduped by hash — moved out of
> Postgres `bytea` 2026-10, `image-storage-format-and-avatar-store-2026-10-18.md`); persona avatars
> stay in `persona.avatar_blob` (fragility audit #16, `docs/architecture/data-storage.md` §3). What's still open is the moderation
> pipeline (P0 — hash-match half SHIPPED 2026-10-08, see §P0; the classifier half and the
> owner's PhotoDNA credential remain) and the P3 hardening list. This doc keeps the
> full storage assessment as design record.
>
> **Audit 2026-08-22:** **P2 is DONE** (`src/lib/images/blobs.ts` — R2/S3 abstraction,
> content-addressed, prod-refusing disk fallback; avatars deliberately stay in Postgres).
> **P1 is half-done**: character-card imports ARE fully re-encoded (`card-sanitizer.ts`,
> superseding the "do NOT re-encode cards" caveat below), but **persona-avatar uploads are
> still stored verbatim** (magic-bytes + size cap only). P0 remains fully open — generated
> images get the LLM `image_screen`, uploads get no content screen at all.
>
> Last updated: 2026-08-22 (P1/P2 audit); design body 2026-06-26

## 1. How images are stored today

> **UPDATE 2026-07-08 — avatars moved to Postgres `bytea` (fragility audit #16).**
> The "bytes on the filesystem" premise below is **superseded** for avatars: they
> moved into Postgres (`character_avatar.bytes` deduped by hash + `persona.avatar_blob`,
> per-user) for cross-replica correctness, folding into `pg_dump`. See
> `docs/architecture/data-storage.md` §3 and `docs/archive/code-quality/code-fragility-audit.md` #16.
> **UPDATE 2026-10 — character avatars moved again, to the R2 blob store**
> (`<sha256>.avatar`, beside generated images; `character_avatar` dropped by
> migration 0106 — `docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md`
> §5.1). Persona avatars stay `bytea`. The table below is the historical
> pre-#16 layout; only the moderation half of this doc is still forward-looking.

All image **bytes historically lived on the filesystem under `data/`**; Postgres
stored only references (hashes or URL paths). Avatars have since moved (see the
notes above); the rest of this section describes the pre-#16 state.

| Image type | On disk (pre-#16) | Now | Code |
| --- | --- | --- | --- |
| Character avatars (PNG cards) | was `data/char-store/avatars/<sha256>.png` (content-addressed, deduped) | **R2 blob store, `<sha256>.avatar`** (2026-10; was `character_avatar.bytes` bytea 2026-07 → 2026-10) + `character_card.avatarHash` | `src/lib/characters/character-store.ts` (`putAvatar`/`getAvatar`), served by `src/app/api/avatars/[cardId]/route.ts` |
| Persona avatars (user uploads) | was `data/users/<userId>/persona-avatars/<personaId>.png` | **`persona.avatar_blob` (bytea)** + `persona.avatarPath` URL | `src/lib/personas/personas.ts` (`saveAvatar`/`readAvatar`), upload `src/app/api/personas/[id]/avatar/route.ts`, serve `src/app/api/personas/[id]/avatar/route.ts` |
| OAuth / profile image | — (not stored locally) | `user.image` (external URL string) | `src/db/schema/auth.ts:25` (Better Auth) |
| Generated images (novita / image-director) | Not wired into the app | — | standalone `scripts/` tools only |

**(Pre-#16:) No image data was stored in Postgres BYTEA columns.** As of item #16
persona avatar blobs are stored as `bytea`; character avatars and generated images
are R2 objects (see the update notes above); only the `char-models.yaml` **seed**
stays on disk. Everything structured is in Postgres.

## 2. Honest security assessment

### The storage medium is NOT the problem
Files-on-disk with references-in-DB is the industry-recommended pattern, not a
smell. Blobs in the DB bloat `pg_dump`, hurt the row cache, and can't be CDN'd.
"Object storage / filesystem for bytes, DB for metadata" is the default 2025
posture.

### What the code already does right
- **`api/avatar/[id]`** forces `Content-Type: image/png` + `X-Content-Type-Options: nosniff`
  + `Content-Disposition: inline` — never echoes the upstream type. Defeats
  MIME-sniffing execution (OWASP guidance).
- **Persona upload** validates **magic bytes** (not the attacker-controlled MIME),
  caps at 5 MB, rejects empty files.
- **Path traversal** is blocked by a UUID/`SAFE_ID` allowlist plus
  `path.resolve` confinement to the user's avatar dir.
- **Content-addressing** (`<sha256>.png`) dedupes identical blobs across users.

This is already ahead of most apps. The real gaps are narrower:

## 3. Gaps & prioritized recommendations

### P0 — Content moderation / CSAM scanning (launch blocker)

**Hash-match half SHIPPED 2026-10-08 (`e49eef327`) — tested against the fake
provider, NOT yet live-fired.** `src/lib/images/csam-screen.ts` runs inside
`readValidatedImage` (every multipart avatar route) and the card-import path,
after the re-encode, gated by the mandatory `CHAR_CSAM_SCREEN`. Provider:
Microsoft PhotoDNA Cloud Service (`csam-provider.ts`), with a magic-marker fake
for dev/CI that `check:env` refuses in staging/production. Fail-closed: a
provider outage refuses the upload (503), a rejected credential refuses it AND
reports it. On a match the bytes are **quarantined, not discarded** — sealed in
`upload_quarantine` (no reader route; survives account erasure for the
§ 2258A one-year preservation), a `content_report` with reason
`csam_hash_match` is filed and every admin is emailed; the uploader sees a
generic refusal. Still open: (2) below — an AI classifier for novel material,
which hash matching cannot see — plus the owner's PhotoDNA key, the Cloudflare
tool and NCMEC ESP registration (`operations/operator-backlog.md`), and the
legal-hold hook (L1). The design body below is the original assessment.
We are an NSFW-capable, age-gated platform that accepts user image uploads
(persona avatars, imported character cards).

- **Legal exposure:** In the US, once a platform *knows* CSAM is present,
  failure to report is a federal crime (18 U.S.C. § 2258A — up to $150k first
  offense). NCMEC reports require **human review** to be admissible
  (9th Cir. 2021). No obligation to proactively scan, but exposure begins the
  moment a user uploads.
- **Action:** Add an upload-time scan pipeline:
  1. **Hash-matching** against known-CSAM databases — free options exist
     (Cloudflare CSAM Scanning Tool; PhotoDNA; Thorn Safer).
  2. **AI classifier** in addition — AI-generated CSAM produces novel content
     that defeats hash-matching alone (Hive, Thorn).
  3. On hit: quarantine the blob, block the response, route to a **human**
     reviewer, file the NCMEC report.
- Also consider a general NSFW/abuse classifier for policy enforcement
  (separate from the CSAM path).

### P1 — Re-encode uploaded bytes (strip EXIF, kill polyglots) — DONE 2026-10-07
**Shipped:** `readValidatedImage` (`src/lib/image-validation.ts`) now decodes and
re-encodes EVERY multipart image upload through sharp (single frame, EXIF
orientation applied then all metadata dropped, longest edge ≤ 2048, PNG out),
and the four upload routes — persona avatar, character create, character edit,
cast-member card — store its `bytes`, never the uploaded File. The card-import
sanitizer imports the same `reencodeImage`. The one exception: bytes whose
sha256 is one of THIS user's generated images (`ownsGeneratedHash`) are stored
verbatim, because the creator applies a generated portrait through the same
multipart field and the §10.2 provenance gate is hash membership — re-encoding
them would lock every creator-made portrait out of publishing. Blobs uploaded
BEFORE this date are still the raw bytes (same-user only: an uploaded persona
avatar can never pass the publish gate). Suites: `image-validation.test.ts`,
`test:character-store` (was `test:avatar:migrate` / `test:avatar:replica`), `test:e2e:smoke` (polyglot round-trip), `test:images`
(the own-generated-bytes verbatim case).

Original finding — `saveAvatar` wrote user bytes **verbatim**:

- Magic-byte validation stops naive attacks but NOT **polyglot files** (valid
  PNG header + appended payload) and does nothing about **EXIF/GPS PII** baked
  into the upload.
- **Action:** Re-render persona uploads through `sharp` before writing:
  `sharp(bytes).rotate().png()` (or `.webp()`). This strips metadata + embedded
  scripts and yields clean, pixel-only output.
- **Caveat — do NOT re-encode character-card PNGs.** Character cards embed their
  V2/V3 JSON in PNG `tEXt`/`zTXt` chunks; re-encoding destroys the card.
  Sanitize **persona avatars only**; leave card import/storage as-is.

### P2 — Object storage for durability & horizontal scale
Local `data/` dies with the node, can't be shared across replicas, and forces
vertical disk scaling.

- **Action:** Move blobs to S3-compatible object storage + CDN, served via
  signed URLs or the existing auth'd app endpoint. **Cloudflare R2** is the best
  fit for our cost model (S3 API, zero egress, built-in CDN).
- Content-addressing ports to object keys 1:1, so this is mostly a backend swap
  in `putAvatar`/`getAvatar`. **Abstract the store behind an interface now** so
  the swap is one file later.
- Not urgent on a single host; becomes critical the day we add a second replica
  or lose a disk.

### P3 — Minor hardening
- **AV scan** (ClamAV) on uploads if accepted types ever broaden.
- The character-avatar route auths *any* logged-in user (correct for a shared
  catalog) — confirm that's intentional vs. per-owner. Persona route is
  correctly user-scoped.
- **Rate-limit** upload endpoints (DoS via large/many uploads; 5 MB size cap
  already in place).

### Explicitly NOT recommended
- Don't move images into Postgres BYTEA.
- Don't add SSRF/IP-block gymnastics — doesn't fit our threat model
  (see the local-model threat model in the security notes).

## 4. Suggested sequencing
1. **P1 (sharp re-encode for persona avatars)** — contained, low-risk, do first.
2. **P0 (CSAM/moderation hook)** — hash match + quarantine + report SHIPPED
   2026-10-08; human review is the runbook (§3 of `moderation-runbook.md`);
   classifier + live credential remain.
3. **P2 (object storage abstraction)** — introduce the store interface; defer the
   R2 backend until multi-host.
4. **P3** — fold in opportunistically.

## 5. References
- DB vs filesystem: https://www.codegenes.net/blog/storing-images-in-a-database-versus-a-filesystem/
- File-upload security (ManageEngine): https://www.manageengine.com/data-security/best-practices/file-upload-security.html
- Image polyglot attacks: https://a42.tech/blog/en/the-image-that-steals
- S3 presigned URLs (AWS): https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html
- CSAM reporting obligations: https://jere.my/how-your-platform-can-find-report-csam/
- AI CSAM & hash-matching limits: https://casescan.com/blog/ai-content-moderation-csam-detection-platforms/
- Cloudflare CSAM Scanning Tool: https://blog.cloudflare.com/the-csam-scanning-tool/
- Block vs object vs file storage: https://datastorage.com/articles/block-storage-vs-object-storage-vs-file-storage-which-one-does-your-workload-need/
