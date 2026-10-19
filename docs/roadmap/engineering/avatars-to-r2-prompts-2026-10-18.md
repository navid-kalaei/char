# Avatars → R2: the session prompts (2026-10-18)

Executes **Session 1** of
[`image-storage-format-and-avatar-store-2026-10-18.md`](./image-storage-format-and-avatar-store-2026-10-18.md)
(§0 revised, §5.1 four-state cutover, §8 Session 1). Six prompts, run in
order, each in a **fresh** Claude Code session. Every prompt is
self-contained: paste it as the first message. Each one leaves `main` green,
ticks its own box below, writes its leftovers in §Leftovers, commits, and
merges into `main`.

**The owner's rule for this work (2026-10-18): zero data loss, zero breakage,
on every environment and especially the local machine.** Chats, characters,
generated images and avatars must keep working in every intermediate state.
The cutover is therefore a verified backfill: new writes go to the blob store,
reads fall back to Postgres, a copy script moves every row, a row is deleted
only after its copy is confirmed, and the table is dropped only by a migration
that refuses to run while rows remain.

Sessions 2 and 3 of the design doc (derivatives, saturation telemetry) are
NOT in this file.

## Status

| # | prompt | model | effort | slash command | status |
| --- | --- | --- | --- | --- | --- |
| 1 | Shared `sharp` config | Sonnet 5.5 | medium | `/feature` | ✅ 2026-10-18 |
| 2 | Avatar blob key + purge guard | Sonnet 5.5 | medium | `/feature` | ✅ 2026-10-18 |
| 3 | Dual-read store + verified backfill (states 1–2) | Fable 5.1 | high | `/feature` | ✅ 2026-10-18 |
| 4 | Prune, guarded drop, retire the fallback, docs (states 3–4) | Fable 5.1 | high | `/feature` | ✅ 2026-10-18 |
| 5 | Final review against the design | Fable 5.1 | high | `/code-review high` | ✅ 2026-10-18 |
| 6 | Final test + verification of everything | Opus 5.5 | high | `/qa-only` (browser/API half) | ✅ 2026-10-18 verified — 4 leftovers (2 fixed after close-out) |

Model ids: Fable 5.1 = `claude-fable-5-1`, Opus 5.5 = `claude-opus-5-5`,
Sonnet 5.5 = `claude-sonnet-5-5`. Set the model with `/model` before pasting
the prompt; set the effort level in `/config` to the value in the table.

## Rollout order across environments

`main` is merged locally by each prompt. Deploying is the owner's step and
must follow the four states **per environment** (design §5.1):

1. Deploy the `main` that contains Prompt 3 (dual-read + copy). The boot hook
   starts copying; reads keep serving from Postgres meanwhile. If Prompt 4 is
   already merged, deploy the Prompt 3 MERGE COMMIT instead (staging:
   `git push origin <sha>:staging`; prod: `deploy-prod.yml` has no SHA input,
   so dispatch it from a branch pointed at that commit, or run `deploy.sh`
   on the host from that checkout) — the migrate script no longer exists on
   `main` after Prompt 4.
2. On that environment, in the app container the way `deployment.md`
   §"Avatars" documents: `npm run avatars:migrate -- --verify` exits 0.
3. `scripts/backup.sh` (prod/staging: `deploy.sh` also backs up, but take one
   explicitly — the pg_dump is the undo), then
   `npm run avatars:migrate -- --prune --i-have-a-backup`, then
   `select count(*) from character_avatar` = 0.
4. Only now deploy the `main` that contains Prompt 4 (the guarded drop). If
   step 3 was skipped the migration RAISES and the deploy fails — no data is
   lost, but it is a broken deploy, so do not skip it.

Never push `staging` between Prompt 4's merge and that environment's prune.
After Prompt 4, production character avatars live only in R2, the same
posture generated images have had since 2026-07 (`docs/operations/backups.md`
§3) — the nightly pg_dump no longer carries them.

## Contract (every prompt obeys this; it is repeated inside each prompt)

1. **Branch first.** `git switch -c feat/avatars-r2-<n>` from an up-to-date
   `main`. Never commit on `main` directly.
2. **Zero data loss, zero breakage.** No step may delete, truncate, overwrite
   or orphan any avatar, chat, character, persona or generated image on the
   dev machine or anywhere else. A destructive statement (`DELETE`, `DROP`,
   `TRUNCATE`, `rm` under `data/`) is allowed ONLY where a prompt names it,
   only after the prompt's verification step for that exact data, and only
   after `scripts/backup.sh` has run. A verification server shares the dev
   database and `data/blobs`; it must never mutate them destructively — use
   a scratch database and a scratch `CHAR_BLOB_DIR` for anything destructive.
   Durable session artefacts (the ledger, the baseline) go under
   `data/avatars-migration/` (gitignored by Prompt 3), never the scratchpad —
   a later session has a different scratchpad.
3. **The avatar identity key is the SOURCE hash**: `character_card.avatar_hash`
   = sha256 of the bytes `putAvatar` received, which for a crossover avatar is
   the `generated_image.hash` verbatim. Never re-encode before hashing;
   never key anything by a derivative's bytes. Breaking this breaks
   `avatarIsGenerated` / `isExplicitGeneratedHash` for 94 % of avatars.
4. **Verify by running, not by reading.** `npm run typecheck` (never bare
   `npx tsc`), `npm run lint`, `npm run test:guards`, the named suites, and
   `npm run test:db-residue` last. Booted suites (`test:images`, `test:studio`,
   `test:creator-build`) never run in parallel with each other. Leave the
   running `next dev` alone; a verification server gets its own port and its
   own `NEXT_DIST_DIR`; never `next build` against the live `.next`.
5. **Dev DB access**: `docker exec -i char-postgres psql "<DATABASE_URL from
   .env.local with 127.0.0.1:55432 replaced by localhost:5432>"`. Postgres runs
   under Colima (`colima start` if the container is down). A scratch database
   is `createdb`'d on the same container (`docker exec char-postgres createdb
   -U char <name>`), set up with `DATABASE_URL=<scratch url> npm run db:setup`
   (Better Auth tables first, then Drizzle — plain `db:migrate` fails on an
   empty database), and dropped at the end of the session.
6. **Report honestly**: what ran, what passed, what was not tested. Never
   "perfect".
7. **Close out, in this order:**
   1. Edit THIS file: tick the prompt's row in §Status (`☐` → `✅ <date>`), and
      add a `### Prompt <n>` entry under §Leftovers — anything skipped,
      deferred, flaky, or discovered. Write "none" if none.
   2. Commit with the `git-committer` agent (Agent tool,
      `subagent_type: "git-committer"`), small Conventional Commits; the doc
      edit goes in the last commit.
   3. `git switch main && git merge --no-ff feat/avatars-r2-<n>` then
      `npm run typecheck && npm run lint && npm run test:guards` ON `main`.
      Do NOT push to `staging` (it auto-deploys; see §Rollout order). Pushing
      `main` is allowed.
   4. Delete the branch.

---

## Prompt 1 — Shared `sharp` config

> **Model:** Sonnet 5.5 · **effort:** medium · **start with:** `/feature`

```
Read docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md §Contract and
docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md §6.4,
then do Prompt 1 from the first file. Summary of the task:

GOAL. Every `sharp` user in src/ imports it through ONE module,
`src/lib/images/sharp.ts`, which sets `sharp.concurrency(2)` and
`sharp.cache(false)` once at import and re-exports the default `sharp`. libvips
defaults its thread pool to the CPU count and pins decoded buffers in an
operation cache; on the small app host a burst of 16 deliveries would saturate
every core and grow RSS for no hit rate. Nothing in src/ sets either today.

WHERE. The direct importers (`grep -rn 'from "sharp"' src`):
src/lib/image-validation.ts, src/lib/images/deliver.ts, src/lib/images/tiles.ts,
src/lib/images/csam-provider.ts, src/lib/images/providers/dispatch.ts — change
each to `import sharp from "@/lib/images/sharp"`. Scripts under scripts/ may
keep importing sharp directly (they are one-shot CLIs).

GUARD. Make it unskippable: an eslint `no-restricted-imports` entry in
eslint.config.mjs scoped to src/** that forbids `"sharp"` outside
src/lib/images/sharp.ts (the repo treats lint hits as fragility guards, see
CLAUDE.md). The guard must FAIL if you temporarily revert one import (prove
it, then restore).

KNOBS. concurrency and cache are constants with a one-line rationale each. No
env flags (nobody tunes libvips per environment yet; add `numEnv` from
src/lib/env-flags.ts only when someone does).

This prompt touches no data. Nothing is deleted anywhere.

VERIFY. npm run typecheck && npm run lint && npm run test:guards; then
`npm test` (vitest — deliver.test.ts and image-validation.test.ts cover the
encode paths) and `npm run test:images` (a DB suite — run it alone). Record
which ran.

CLOSE OUT per the Contract: tick Prompt 1 in §Status of the prompts file, write
§Leftovers › Prompt 1, commit via the git-committer agent on branch
feat/avatars-r2-1, merge --no-ff into main, re-run typecheck+lint+guards on
main, delete the branch.
```

---

## Prompt 2 — Avatar blob key + purge guard

> **Model:** Sonnet 5.5 · **effort:** medium · **start with:** `/feature`

```
Read docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md §Contract and
docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md
§1.3, §5.1, then do Prompt 2 from the first file. Summary of the task:

GOAL. Give the blob store (src/lib/images/blobs.ts) a second derived key beside
the tile, for character-avatar bytes, a size probe the backfill will need, and
prove that the ONE byte deleter can never remove an avatar object. Store-level
only — nothing in this prompt changes where putAvatar writes (Prompt 3) and
nothing touches existing data.

KEY SHAPE. A SUFFIX like `.tile`, never a prefix: `BLOB_KEY_RE` (blobs.ts:89)
accepts only `<hex64>(.tile)?`, and the dev fallback is a flat data/blobs/ dir,
so `avatars/<hash>` would throw today. Add:
  - `AVATAR_SUFFIX = ".avatar"`, `AVATAR_CONTENT_TYPE = "image/png"`,
    `avatarKey(hash)` (validates with isImageHash like tileKey).
  - Widen BLOB_KEY_RE to `/^[a-f0-9]{64}(\.tile|\.avatar(\d{2,4})?)?$/` — the
    optional digits reserve `<hash>.avatar160` / `.avatar400` for Session 2's
    WebP derivatives without a second regex change. Keep the traversal note
    accurate: the regex is what keeps the local path join inside data/blobs.
  - `blobSize(key): Promise<number | null>` — HEAD (R2 `ContentLength`) or
    `stat().size` locally; null when absent. Prompt 3's `--verify` compares
    it to `length(bytes)` without downloading 12 GB. `blobExists` may become
    `blobSize(key) !== null`.
  - Update the module comment at blobs.ts:26 ("Avatars stay in the Postgres
    bytea store") to say the avatar MASTER lives here under `avatarKey`, owned
    by the character store, and that the two stores' guarantees stay
    independent because nothing in lib/images deletes an avatar key.

THE GUARD (this is what preserves design §1.3's copy semantics). The byte
deleter is `deleteBlobIfUnreferenced` in src/lib/images/store.ts:107 — it
deletes exactly `hash` and `tileKey(hash)`. (src/lib/images/purge.ts is the
Cloudflare CACHE purge, not a byte deleter — do not touch it.) Add a test in
scripts/image-tests.ts (deleteBlobIfUnreferenced queries the DB; vitest here
is jsdom and src-only, so it cannot host this) that, using TEST hashes only (random bytes, never an existing data/blobs
object): writes `putBlob(hash, png)`, `putBlob(tileKey(hash), webp)`,
`putBlob(avatarKey(hash), png)` with NO generated_image / published_image row
for that hash, calls deleteBlobIfUnreferenced(hash), and asserts the PNG and
tile are gone while `blobSize(avatarKey(hash))` is still the written length.
Also assert `avatarKey("not-a-hash")` throws and that
`putBlob("avatars/" + hash, …)` is rejected. Clean up the test's own objects.

VERIFY. npm run typecheck && npm run lint && npm run test:guards; the new test;
`npm run test:images` alone (it exercises blobs.ts end to end); npm run
test:db-residue if any DB suite ran.

CLOSE OUT per the Contract: tick Prompt 2, write §Leftovers › Prompt 2, commit
via git-committer on feat/avatars-r2-2, merge --no-ff into main, re-run
typecheck+lint+guards on main, delete the branch.
```

---

## Prompt 3 — Dual-read store + verified backfill (states 1–2)

> **Model:** Fable 5.1 · **effort:** high · **start with:** `/feature`

```
Read docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md §Contract,
§Rollout order, and
docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md
§0, §1.2–§1.4, §5.1 (all four states and the verification notes), §6.3 — then
do Prompt 3 from the first file. Prompts 1 and 2 are merged: `avatarKey()`,
`AVATAR_CONTENT_TYPE`, `blobSize()` exist in src/lib/images/blobs.ts.

THE RULE. Zero data loss, zero breakage. This prompt DELETES NOTHING: no row,
no column, no file under data/, no code path that still serves bytes. The dev
database holds 3 460 avatars (12 GB) that must all still render when you are
done, whether or not the copy has run. Every pre-existing character, its
chats, its Discover tile and its published page must look exactly as before.

GOAL (design §5.1 states 1 and 2). New avatars go to the blob store; old ones
are served from Postgres until an idempotent, verifying copy has moved them;
nothing is pruned (that is Prompt 4, after verification and a backup).

BEFORE YOU START: `df -h .` — the copy adds ~12 GB under data/blobs; stop and
tell the owner if less than 20 GB is free. Then record the baseline on the
dev DB (Contract §5):
  select pg_size_pretty(pg_database_size(current_database())),
         pg_size_pretty(pg_total_relation_size('character_avatar')),
         (select count(*) from character_avatar),
         (select count(*) from character_card where avatar_hash is not null),
         (select count(*) from character_card c where c.avatar_hash is not null
            and not exists (select 1 from character_avatar a where a.hash = c.avatar_hash))
           as dangling_before;   -- cards already pointing at no bytes (expected 0)
Put the numbers in your final report and in §Leftovers. Create
`data/avatars-migration/` (add the dir to .gitignore in this prompt) and save
`select hash, length(bytes) from character_avatar order by hash` as
`data/avatars-migration/baseline-2026-10-18.csv` — Prompt 4 and 6 compare
against it. Nothing under the scratchpad survives this session.

CHANGES.
1. src/lib/characters/character-store.ts
   - `putAvatar(bytes)`: hash = sha256(bytes) exactly as today (Contract §3);
     `await putBlob(avatarKey(hash), bytes, AVATAR_CONTENT_TYPE)`; return hash.
     No Postgres write any more (a new avatar never needs a bytea row).
   - `getAvatar(hash)`: THREE tiers — blob store first
     (`getBlob(avatarKey(hash))`), then the `character_avatar` row (the read
     that exists today, line 79), then the existing on-disk fallback
     (data/char-store/avatars — empty on dev, verified 2026-10-18, but zero
     breakage means it stays until Prompt 4 removes everything at once).
     Comment the middle tier as the ROLLOUT FALLBACK Prompt 4 retires after
     `--prune`.
   - Add `getAvatarStream(hash)`: `getBlobStream(avatarKey(hash))`, and on a
     miss fall back to the buffered Postgres read wrapped as a stream (or
     return the Buffer and let the route wrap it — pick the smaller diff; the
     fallback is temporary and need not be O(1) memory).
   - Fix the module header comment (it says avatars live in bytea).
2. src/lib/characters/characters.ts `fetchAvatar`: use getAvatarStream;
   forward Content-Length when known (as src/app/img/[hash]/route.ts does).
   Keep the "/", "\\", ".." guard. `fetchPublicAvatar` needs no logic change.
3. Routes.
   - src/app/api/avatars/[cardId]/route.ts: stream; headers stay forced
     `Content-Type: image/png`, nosniff, inline; Cache-Control becomes
     `public, max-age=31536000, immutable` (cardId = sha256(card JSON +
     avatarHash).slice(32), so a re-pick is a new URL).
   - src/app/api/public-avatars/[cardId]/route.ts: stream; Cache-Control
     becomes `public, max-age=86400` — BOUNDED, NOT immutable. The route
     re-checks isCardPublished per request so an un-publish / moderation
     removal falls out of caches within the §3.3 day, and the removal cascade
     purges only /img/ URLs (published-images.ts:445). Say so in the comment.
4. THE MIGRATE SCRIPT — scripts/avatars-migrate.ts, npm script
   `avatars:migrate` (same loader line as `avatars:backfill` in package.json).
   Three modes, default `--copy`; `--dry-run` prints what it would do:
   - `--copy`: keyset-paginate `character_avatar` by `hash` selecting
     `hash, length(bytes)` only; for each row, if `blobSize(avatarKey(hash))`
     equals the length → skip; else `select bytes where hash = $1` (ONE row's
     bytes in memory), check `sha256(bytes) === hash` — a mismatch is
     reported via reportError + listed and NEVER written (a wrong key would
     break provenance) — then `putBlob(avatarKey(hash), bytes,
     AVATAR_CONTENT_TYPE)`, then re-check `blobSize` equals length.
     Concurrency 2–3 (a tiny pool, no new dependency). Progress every 100
     rows; final summary {copied, skipped, mismatched, failed}; non-zero exit
     if mismatched+failed > 0. Idempotent: a second run copies 0.
   - `--verify`: every row's `blobSize(avatarKey(hash)) === length(bytes)`;
     lists every miss; exit 0 only when there are none. Also writes the
     ledger `hash,length,ok` to a file path given by `--out` (Prompt 4 and 6
     use it).
   - `--prune`: IMPLEMENT but it is NOT RUN in this prompt. Per row:
     re-check `blobSize === length`, then `DELETE FROM character_avatar WHERE
     hash = $1`; a row whose blob is missing or wrong-sized is skipped and
     listed; summary {pruned, kept}; non-zero exit if kept > 0. Refuses to run
     unless `--i-have-a-backup` is passed (the flag name is the reminder).
     The prune code lives ONLY in scripts/avatars-migrate.ts, never in src/
     (nothing in the app may ever delete an avatar row); the legal hold does
     not apply to it — the bytes are not erased, they persist in the blob
     store, and the table is not user-keyed.
   Never `select *`; never load more than a few rows' bytes at once; never
   touch persona tables. The copy + verify functions are shared with the boot
   hook (item 5) from src/lib/characters/avatar-backfill.ts; the CLI parsing
   and prune stay in the script.
5. BOOT HOOK. Repurpose the audit-#16 hook in src/instrumentation.ts
   (~lines 158–173): after the existing disk→Postgres backfill (keep calling
   it — it is a no-op when the trees are empty), if `select exists(select 1
   from character_avatar)` run the `--copy` logic in the background,
   best-effort, never blocking readiness, errors to reportError + console.
   Export the copy function from a src/ module (extend
   src/lib/characters/avatar-backfill.ts with `copyAvatarsToBlobStore`) so
   the script and the hook share ONE implementation. Every server boot —
   `next dev`, and every server a DB suite boots — runs this hook, so RUN THE
   MANUAL COPY (below) BEFORE booting any server or suite in this session;
   after it, each boot only stats 3 460 local files and copies 0. Two
   concurrent copies of the same row are harmless (same bytes, same key).
6. THE SUITE. Replace scripts/avatar-replica-tests.ts with
   scripts/avatar-migrate-tests.ts (delete avatar-replica-worker.ts — the new
   suite has no second process), replace the `test:avatar:replica` entry in
   package.json with `test:avatar:migrate`, add it to
   scripts/ci-db-suites.mjs. With TEST users and TEST hashes only
   (scripts/test-support.ts, wipeTestFootprint teardown), prove:
     a. a row inserted directly into character_avatar (bytea only, no blob)
        still serves through getAvatar / fetchAvatar (state 1 fallback);
     b. `--copy` moves it; blobSize equals length; a second `--copy` copies 0;
     c. a row whose bytes do not hash to its key is reported and NOT copied;
     d. `--verify` exits non-zero when one blob is removed, zero otherwise;
     e. `--prune` deletes a verified row and refuses an unverified one; after
        prune the avatar still serves (from the blob);
     f. a new putAvatar writes ONLY the blob (no bytea row) and serves;
     g. the §10.3 crossover (`applyImageAsAvatar`) stores the exact
        generation bytes under avatarKey(generation hash) and
        `avatarIsGenerated` is true for the owner, false for another user.
   The test may run the script's functions in-process; it never runs
   `--prune` against anything but its own test rows.
7. Existing suites that touch avatars must still pass unchanged or with
   store-level assertions: scripts/character-store-tests.ts,
   characters-native-tests.ts, creator-store-tests.ts, image-tests.ts,
   short-id-url-tests.ts (`test:short-ids`), chat-publish-tests.mjs,
   e2e-smoke.mjs, character-publish-tests.mjs, character-remix-tests.mjs.
   `wipeTestFootprint` keeps its character_avatar delete (rows still exist
   until Prompt 4).
8. Visual-regression seam: scripts/seed-visual-fixtures.ts calls putAvatar and
   scripts/lib/visual-server.ts re-roots the blob dir with CHAR_BLOB_DIR
   (.visual/blobs). The seed must write into the SAME dir the visual server
   reads, or fixture avatars 404. Check it (`npm run seed:visual` then
   `npm run test:visual` for Discover + /characters) and fix the env plumbing
   if they disagree.
9. docs/operations/deployment.md: rewrite the "Avatars in Postgres (item
   #16)" block (~line 218) as the new runbook — the four states, the
   `avatars:migrate` commands, the backup-before-prune rule, and the
   per-environment order from §Rollout order of the prompts file. Keep §0's
   agent runbook accurate.

INVARIANTS TO KEEP (CLAUDE.md): routes stay withUser / public as they are;
`putAvatar` callers still pass only `readValidatedImage(...).bytes` (upload)
or the §10.3 crossover bytes; no `any`, no `!`; `@/lib/...` imports; a failed
putBlob throws (never swallowed into "no avatar"); the script uses the `db`
client, never raw pgPool; character-store.ts keeps its existing
`assertNotHeld` import and calls (legal-hold.test.ts pins that file as a
door) — nothing new here is a deletion.

RUN THE COPY ON DEV (this is the backfill the owner asked for), BEFORE any
server or DB suite boots in this session (item 5):
  npm run avatars:migrate -- --copy      (expect ~3 460 copied, 0 mismatched)
  npm run avatars:migrate -- --copy      (expect 0 copied — idempotent)
  npm run avatars:migrate -- --verify --out data/avatars-migration/ledger-2026-10-18.csv
  du -sh data/blobs before and after (expect +12 GB — the bytea rows are
  UNTOUCHED; disk is doubled until Prompt 4 prunes; say so in the report).
Do NOT run --prune. Do NOT delete any row.

VERIFY (all of it; report each):
  - npm run typecheck && npm run lint && npm run test:guards
  - test:avatar:migrate, test:character-store, test:characters-native,
    test:creator-store, test:short-ids, test:character-publish,
    test:character-remix, test:chat-publish; then test:images ALONE; then
    npm run test:db-residue.
  - The dev DB after everything: `select count(*) from character_avatar`
    is STILL the baseline count; pg_database_size unchanged (±noise).
  - Boot a verification server on its own port + NEXT_DIST_DIR and, with
    /browse: (1) five pre-existing characters created BEFORE this prompt,
    picked from /characters and from the oldest chats, render their avatars
    in the library, the chat header, the editor and (if published) Discover
    and /c/…; (2) /api/avatars/<cardId> for one of them is 200 with the
    immutable header, and the public route of a published one is 200 with
    max-age=86400; (3) create a character with an uploaded avatar → renders,
    `blobSize(avatarKey(hash))` is the upload's length, and there is NO new
    character_avatar row; (4) pick a generated image as an avatar → renders;
    (5) an upload of a non-image is refused inline (error path). Screenshots
    of (1) for the report.

CLOSE OUT per the Contract: tick Prompt 3, write §Leftovers › Prompt 3 with
the baseline numbers (incl. dangling_before), the baseline + ledger paths,
the copy summary, the refs/cardIds of the five characters you screenshotted
(Prompt 4 and 6 re-check the same ones) and every doc you left for Prompt 4;
commit via git-committer on feat/avatars-r2-3 (store,
routes, script+hook, suite, docs as separate commits), merge --no-ff into
main, re-run typecheck+lint+guards on main, delete the branch.
```

---

## Prompt 4 — Prune, guarded drop, retire the fallback, docs (states 3–4)

> **Model:** Fable 5.1 · **effort:** high · **start with:** `/feature`

```
Read docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md §Contract,
§Rollout order, §Leftovers › Prompt 3, and
docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md
§0, §1.3, §1.4, §5.1 states 3–4, §8 Session 1 — then do Prompt 4 from the
first file. Prompts 1–3 are merged: avatars are dual-read, the dev DB's
rows have been copied and `--verify` passed (check the Leftovers entry; if it
did not pass, STOP and report).

THE RULE. This prompt contains the ONLY destructive steps of Session 1, and
each is gated: a row is deleted only after its blob is re-verified, the
table is dropped only by a migration that refuses while rows remain, and
nothing runs before a fresh backup. Persona tables are never touched.

PART A — PRUNE THE DEV DATABASE (state 3).
  1. `npm run avatars:migrate -- --verify --out data/avatars-migration/ledger-pre-prune.csv`
     must exit 0 with the same row count as Prompt 3's baseline (and the same
     hashes as baseline-2026-10-18.csv — diff them). If not, STOP: run
     `--copy` again, re-verify, and only continue at 0 misses.
  2. BACKUP. `scripts/backup.sh` writes `pg_dump` PLUS a tar of `data/`, and
     `data/blobs` is now ~25 GB (generated images + the copied avatars), so
     the archive would be ~37 GB. Check `df -h .` first. If there is not
     ~40 GB free, run it as `DATA_DIR=<empty scratch dir> scripts/backup.sh
     --tag pre-avatar-prune` so the archive is the pg_dump only (that dump,
     with the bytea rows, IS the undo for the prune; the blobs are what is
     being kept). Record the archive path and which form you used in the
     report and in §Leftovers.
  3. `npm run avatars:migrate -- --prune --i-have-a-backup`; expect
     pruned = baseline count, kept = 0.
  4. `select count(*) from character_avatar` → 0;
     pg_size_pretty(pg_total_relation_size('character_avatar')) will shrink
     only after autovacuum — do not VACUUM FULL; note the size now and in
     Prompt 6.
  5. Browser pass on a verification server (own port + NEXT_DIST_DIR): the
     same five pre-existing characters Prompt 3 screenshotted still render
     their avatars everywhere (library, chat header, editor, Discover,
     /c/…); open two of their chats and scroll — nothing errors. This is the
     "nothing broke" proof after the fallback has nothing left to find.

PART B — THE GUARDED DROP (state 4). Procedure: docs/operations/db-migrations.md.
  - New Drizzle migration, in this order and nothing else (the Drizzle
    migrator splits on `--> statement-breakpoint`; put ONE between the DO
    block and the DROP and none inside the block):
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM character_avatar) THEN
          RAISE EXCEPTION 'character_avatar still has rows — run `npm run
          avatars:migrate -- --verify` then `-- --prune --i-have-a-backup`
          on this environment first (deployment.md §Avatars)';
        END IF;
      END $$;
      --> statement-breakpoint
      DROP TABLE character_avatar;
    plus `migrations/down/<tag>.sql` re-creating the table as in
    migrations/0014_furry_dark_phoenix.sql. `npm run test:migration-checksums`
    and `npx drizzle-kit check` must pass.
  - PROVE THE GUARD on a scratch database (Contract §5; never the dev DB):
    createdb → `DATABASE_URL=<scratch> npm run db:setup` (all migrations incl.
    the new one apply; the table is empty on a fresh DB so the guard passes
    and the table is gone) → apply the down file with psql → table back →
    insert one 2-byte row → apply the up file with psql → it RAISES → delete
    that row → apply the up file again → table gone. dropdb. Record the
    RAISE text in the report.
  - Schema: remove `characterAvatar` from src/db/schema/avatar.ts and the
    src/db/index exports; KEEP the `bytea` custom type (persona.ts and
    community.ts import it) and rewrite the file's comment (the "avatars are
    small … keeps deploy + backups simple" claim is the stale one).

PART C — RETIRE THE FALLBACK AND THE MACHINERY (only now is it dead):
  - `getAvatar` / `getAvatarStream`: blob store only; a miss returns null
    (route 404 + reportError("avatars.serve", …) like /img does). Remove the
    Postgres fallback.
  - Delete the CHARACTER halves only: in src/lib/characters/avatar-backfill.ts
    remove `backfillCharacterAvatars` (it inserts into a table that no longer
    exists) and `copyAvatarsToBlobStore`; KEEP `backfillPersonaAvatars` and
    its boot call untouched (persona avatars are out of scope and must not
    change behaviour). In instrumentation.ts remove only the character copy
    branch. Delete scripts/avatars-migrate.ts and the `avatars:migrate`
    entry; keep `avatars:backfill` if it still drives the persona half,
    otherwise delete it too. Delete the `test:avatar:migrate` suite and its
    ci-db-suites.mjs entry (its assertions move, next bullet). Delete the
    `character_avatar` delete in scripts/lib/test-cleanup.mjs and the
    `avatarHashLike` option if nothing else uses it. Do NOT touch
    src/lib/personas/personas.ts.
  - Move the still-valuable assertions of the deleted suite (new putAvatar
    writes only the blob; crossover bytes land under avatarKey(generation
    hash); `avatarIsGenerated` owner true / other user false;
    `isExplicitGeneratedHash` follows the row; deleting the generated image
    leaves `blobSize(avatarKey(hash))` intact — design §1.3) into
    scripts/character-store-tests.ts so they outlive the migration.
  - grep src/ scripts/ docs/ for `character_avatar`, `characterAvatar`,
    `avatars:backfill`, `avatars:migrate`, `char-store/avatars` and resolve
    every hit (code: remove; docs: rewrite to the new state, except the
    runbook history line below).

PART D — DOCS (every one of these still says avatars live in bytea / are
small / have a backfill pending):
  - src/lib/images/library.ts:1-3 module comment
  - docs/architecture/community.md §3.3 ("Avatars stay in the existing bytea
    store") and §10.3 ("trivial at avatar sizes") — rewrite to: the crossover
    COPIES bytes into the avatar store under its own blob key; copy semantics
    unchanged; sizes are MB-scale and that is why it is the blob store
  - docs/architecture/data-storage.md §3 — one line pointing at the design doc
  - scripts/backup.sh header (lines 2–6, 36) and docs/operations/backups.md
    (§1 lines 7–9, line 22, the table rows 43–44, the restore check at 88–92):
    character avatars are no longer in pg_dump; on dev they are inside the
    `data/` tar (data/blobs is NOT excluded — say so), in prod they are in R2
    with the same posture as generated images (§3). State plainly that prod
    avatars are now covered only by R2's durability + the offsite policy; if
    the R2 bucket is not in any backup, write that in §Leftovers as the open
    risk for the owner
  - docs/operations/deployment.md: the runbook Prompt 3 wrote becomes a
    short history note ("avatars moved to the blob store 2026-10; the
    guarded drop migration <tag> requires the environment to have been
    pruned first — see §Rollout order of the prompts file") and the
    `avatars:migrate` commands are removed from §0 if they were added there
  - docs/roadmap/engineering/open-items-2026-10-17.md §B2: replace the "Do"
    list with "Done — see image-storage-format-and-avatar-store-2026-10-18.md
    §5.1 / the prompts file" and the dev before/after sizes
  - design doc §8 Session 1: tick the boxes now true; anything still open goes
    to this file's Leftovers.

VERIFY. typecheck, lint, test:guards (includes migration checksums +
drizzle-kit check); test:character-store, test:characters-native,
test:creator-store, test:short-ids, test:character-publish,
test:character-remix, test:chat-publish; test:images ALONE; test:db-residue;
`npm run check:env`. The dev DB: `select to_regclass('character_avatar')` is
NULL and `select count(*) from persona where avatar_blob is not null` is
unchanged from before the session.

CLOSE OUT per the Contract: tick Prompt 4, write §Leftovers › Prompt 4 with
the backup archive path, the prune summary, the scratch-DB guard proof and
any open doc item; commit via git-committer on feat/avatars-r2-4 (prune is
not a commit; migration / store / deletions / suites / docs as separate
commits), merge --no-ff into main, re-run typecheck+lint+guards on main,
delete the branch. Remind the owner in your final message: staging and prod
must each be copied, verified and pruned BEFORE this main is deployed there
(§Rollout order).
```

---

## Prompt 5 — Final review against the design

> **Model:** Fable 5.1 · **effort:** high · **start with:** `/code-review high` on the range below

```
Read docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md (all of it,
including §Leftovers) and
docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md
§0–§1.4, §5.1, §8 Session 1 — then do Prompt 5 from the first file. This is a
review session: it deletes nothing and runs no migration against the dev DB.

SCOPE. Prompts 1–4 are merged into main as four --no-ff merge commits whose
branch names start with feat/avatars-r2-. Find the first of them
(`git log --merges --oneline --grep='avatars-r2' | tail -1`) and review the
range from its first parent to HEAD: run `/code-review high` on that range.

REVIEW FOR, in this order:
  1. Data safety — walk every destructive statement the range added or
     touched (`git log -p <range> | grep -n 'DELETE\|DROP\|TRUNCATE\|unlink\|rm '`):
     the only live ones must be the guarded migration (RAISE before DROP) and
     test teardown on test rows. The prune code is deleted by Prompt 4; if
     any copy of it survived, it must still re-verify per row before DELETE.
  2. Contract §3 — is there ANY path where an avatar's stored hash is not the
     sha256 of the bytes handed to putAvatar, or where a derivative's bytes
     become a key? (grep every putBlob with avatarKey, every sha256 in
     src/lib/characters and src/lib/images.)
  3. Isolation — routes' authorization unchanged (withUser on /api/avatars,
     isCardPublished on /api/public-avatars); fetchAvatar still rejects path
     separators; nothing trusts a client-supplied hash (CLAUDE.md security
     rules 1, 2, 6).
  4. §1.3 copy semantics — read store.ts deleteBlobIfUnreferenced and grep
     deleteBlob( callers: no code path deletes an avatarKey. Confirm the
     Prompt 2 guard test fails when you make deleteBlobIfUnreferenced also
     delete avatarKey(hash) (revert after).
  5. The migration pair (up = guard + drop, down = re-create), checksum
     guard, and no src/ or scripts/ reference to character_avatar remains.
  6. Cache headers: immutable ONLY on the signed-in route; the public route
     bounded at a day. Streaming in both routes; Content-Length forwarded; a
     missing blob is a reported 404, not a 500 and not a silent empty image.
  7. The deleted machinery left no dangling package.json script, CI suite
     entry, doc reference or env var; deployment.md's history note matches
     what the migration actually requires.
  8. Fragility guards from CLAUDE.md on the new code: no `any`, no `!`, no
     named HTML entities, exhaustive switches, `@/lib` imports, errors
     reported via report-error not swallowed.

FIX what you find in the range if it is small and clearly within Session 1;
otherwise write it in §Leftovers › Prompt 5 with file:line. Re-run typecheck,
lint, test:guards, test:character-store, test:images (alone), test:db-residue
after any fix.

REPORT: a short table — finding, severity, fixed/left — and the dev DB size
line from §Leftovers › Prompt 4 next to a fresh measurement.

CLOSE OUT per the Contract: tick Prompt 5, write §Leftovers › Prompt 5, commit
via git-committer on feat/avatars-r2-5 (only if you changed anything), merge
--no-ff into main, re-run typecheck+lint+guards on main, delete the branch.
```

---

## Prompt 6 — Final test + verification of everything

> **Model:** Opus 5.5 · **effort:** high · **start with:** `/qa-only` for the browser/API half (report, then fix only what is listed under FIX below)

```
Read docs/roadmap/engineering/avatars-to-r2-prompts-2026-10-18.md (all of it,
including every §Leftovers entry) and
docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md
§0, §1.2–§1.4, §5.1, §8 Session 1 — then do Prompt 6 from the first file.
Prompts 1–5 are merged into main. This prompt proves the whole of Session 1
works as one thing, from a clean checkout, the way CI and a real user would
see it — and above all that NOTHING WAS LOST. It is a verification session:
measure, exercise, report. Do not refactor. It deletes nothing on the dev
machine; anything destructive happens on a scratch database and a scratch
CHAR_BLOB_DIR only.

PRECONDITIONS. `git switch main && git pull --ff-only`, working tree clean,
Colima + char-postgres up, `.env.local` present. If any Leftovers entry says
"blocked", "kept > 0", or "verify failed", STOP and report that first.

PART 1 — THE STATIC + SUITE GATE, as CI runs it.
  - `npm run ci:local` (predicts CI: typecheck, lint, guards, the DB suite list
    in scripts/ci-db-suites.mjs). Everything green or the exact failing
    command + output goes in the report.
  - The booted suites ONE AT A TIME, never in parallel: test:images,
    test:studio, test:creator-build. Then test:2fa and test:route-guard (the
    two avatar routes changed), then test:db-residue LAST.
  - `npm run check:env` on the example env file; nothing avatar-related may
    have appeared or been dropped.

PART 2 — NOTHING LOST: the ledger check. Prompt 3 saved
  `data/avatars-migration/baseline-2026-10-18.csv` (hash,length for every
  pre-migration avatar row) and the `--verify` ledger. For EVERY hash in the
  baseline, `blobSize(avatarKey(hash))` must equal its length (a small node
  script in the scratchpad, run against the real data/blobs; read-only).
  Report: baseline rows, matched, missing. Missing must be 0. Also, for every
  distinct `character_card.avatar_hash`, a blob must exist; the only allowed
  misses are the `dangling_before` count Prompt 3 recorded (cards that
  already pointed at no bytes before anything ran) — report both numbers.
    select count(*) from character_card where avatar_hash is not null;
  must equal Prompt 3's baseline plus the characters created by Prompts 3–6.
  Then the database itself (Contract §5):
    select to_regclass('character_avatar');                      -- NULL
    select pg_size_pretty(pg_database_size(current_database()));  -- vs Prompt 3 baseline
    select count(*) from persona where avatar_blob is not null;   -- unchanged
    select count(*) from published_persona_version where avatar_blob is not null;

PART 3 — THE MIGRATION PATH, replayed on a SCRATCH database + scratch blob dir
  (createdb on the char-postgres container; CHAR_BLOB_DIR=<scratchpad>/blobs;
  never the dev DB or data/blobs). Every command below runs with
  `DATABASE_URL=<scratch url> CHAR_BLOB_DIR=<scratch dir>` in its env:
  1. `git worktree add <scratchpad>/pre-drop <sha of the commit just BEFORE
     Prompt 4's merge>`; symlink the main checkout's node_modules into it
     (same lockfile for these scripts; `npm ci` if the symlink fails); run
     `npm run db:setup` there; INSERT three synthetic character_avatar rows
     directly (at that commit putAvatar already writes blobs, so a bytea-only
     row needs a direct insert — the Prompt 3 suite does the same) plus
     matching character_card rows via the store; confirm they serve through
     getAvatar (the fallback tier).
  2. Run that worktree's `npm run avatars:migrate -- --copy`, `-- --verify`,
     then `-- --prune --i-have-a-backup`; confirm count 0 and the three still
     serve from the scratch blob dir.
  3. From the main checkout (HEAD), `npm run db:migrate` against the scratch
     DB: the guarded drop passes (table empty) and the table is gone.
  4. Apply the down file with psql, insert one row, apply the up file with
     psql: it RAISES. Clean up: dropdb, `git worktree remove`, delete the
     scratch blob dir.
  This is the proof that an environment which follows §Rollout order loses
  nothing and one that skips the prune is refused.

PART 4 — THE STORE, end to end on the real dev data (read-only).
  Boot a verification server on its own port with its own NEXT_DIST_DIR
  (leave the running next dev alone). Pick the TEN oldest characters with an
  avatar (`order by created_at` on character_lineage joined to its card) and
  the five most recent; for each, GET /api/avatars/<cardId> is 200,
  Content-Type image/png, body sha256 == avatar_hash, Cache-Control
  immutable. For every PUBLISHED character, /api/public-avatars/<cardId>
  logged-out is 200 with max-age=86400 and the same bytes. Zero 404s.

PART 5 — THE BROWSER, every user state the gates care about, with /qa-only.
  Against the verification server, as: logged-out, the dev browser-pass
  account (onboarded), and the admin account.
  1. The PRE-MIGRATION characters from Part 4 render their avatars in
     /characters, the editor, the chat header, the sidebar and Discover; open
     three of their chats, scroll to the top, send nothing — no errors, every
     message and image renders. This is the owner's "nothing broke" check.
  2. Create a character with an uploaded avatar; it renders everywhere. Edit
     it WITHOUT a new upload: the avatar is kept (characters.ts carries
     avatarHash forward — the historical "silently dropped the image" bug).
  3. Generate a NEW image for that character (studio or chat image — a few
     cents on the configured provider) and apply it as the avatar (§10.3).
     New card version, new URL, renders. Delete THAT generated image from My
     images (created this session, so it is not pre-existing data): the
     character's avatar still renders (§1.3 copy semantics). If no image
     provider is configured locally, apply an existing image instead and SKIP
     the delete sub-step — never delete a pre-existing image — and say so.
  4. Publish that character: the §10.2 gate passes on the crossover avatar.
     Then try to publish a character whose avatar is an UPLOAD: refused with
     avatar_not_generated, inline message, no 500.
  5. Discover logged-out: public avatars from /api/public-avatars/<cardId>
     with max-age=86400; a reload makes 0 avatar requests (Network panel;
     screenshot). Signed-in /api/avatars/<cardId> is immutable. Logged-out
     GET /api/avatars/<cardId> is NOT 200.
  6. Unpublish the character; the public URL now 404s (the per-request
     isCardPublished check — the reason that route is not immutable).
  7. Error paths WITHOUT touching real data: on the SCRATCH server from Part
     3 (or a unit test), a card whose avatar object is missing → the avatar
     slot shows the no-avatar state, the page renders, ONE reported error,
     no stack to the client. On the dev verification server: an avatar
     upload of a non-image / oversized file is refused inline; a character
     card PNG import stores its avatar under avatarKey and renders.
  8. Persona avatar upload still works (untouched bytea path) and renders —
     proves the shared `bytea` type survived the schema edit.
  9. Mobile viewport (390 px, coarse pointer) for steps 1 and 5.
  Record each step as pass / fail with the URL; screenshots for 1, 5 and 7.

PART 6 — VISUAL REGRESSION. `npm run seed:visual` then `npm run test:visual`.
  Any diff on a page that shows avatars is either a genuine regression (fix in
  FIX below) or an expected change that must be accepted deliberately per
  docs/testing/visual-regression.md — never bulk-accepted.

FIX — only these, in this session, each as its own commit: a failing suite
whose cause is in the Session 1 range; a stale comment or doc line that still
claims bytea / pending backfill / small avatars; a missing error report on a
missing-object path. Anything larger — and ANY missing ledger hash — goes to
§Leftovers › Prompt 6 with file:line and the exact reproduction, and the
status box becomes "✅ verified — N leftovers" rather than a silent tick. A
missing ledger hash is also reported to the owner as the first line of the
final message, with the backup archive path from §Leftovers › Prompt 4.

REPORT. One table per PART (check, result, evidence); the ledger line
(rows / matched / missing); the DB before/after line; the list of screenshots
(absolute scratchpad paths); what was NOT tested and why. No "everything
works" without the table behind it.

CLOSE OUT per the Contract: tick Prompt 6, write §Leftovers › Prompt 6, commit
via git-committer on feat/avatars-r2-6 (the doc edit, plus any FIX commits),
merge --no-ff into main, re-run typecheck+lint+guards on main, delete the
branch.
```

---

## Leftovers

Each session appends its own entry. Keep file:line references; convert
relative dates to absolute. Prompt 3 records the baseline numbers (incl.
`dangling_before`), the five screenshot characters, and the paths under
`data/avatars-migration/`; Prompt 4 records the backup archive path and
which form of the backup was taken.

### Prompt 1
Done 2026-10-18 (ran on Opus 5.5, not the table's Sonnet 5.5).
`src/lib/images/sharp.ts` sets `concurrency(2)` + `cache(false)` at load;
all five encoders AND their four `*.test.ts` files import it (the guard
covers `src/**` tests too, so tests run on the same libvips settings). Guard:
`no-restricted-imports` in `eslint.config.mjs` (`src/**` block, off only for
`sharp.ts`); proven by reverting `tiles.ts` → eslint exit 1, restored → 0.

Ran: `typecheck`, `lint`, `test:guards` (106/106), `npm test`
(2069/2070), `test:images` alone (339/339), `test:db-residue` (clean).

- **Pre-existing failure, not this prompt:** `src/lib/env-contract.test.ts`
  fails on clean `main` too — `DISCORD_BOT_TOKEN` is documented and read but
  not forwarded by `docker-compose.prod.yml` (or listed in `NOT_FORWARDED`).
  Left for its owner.
- Not measured: RSS / CPU under a real delivery burst. The knobs are the §6.4
  values, unbenchmarked; Session 3 (saturation telemetry) is where that lands.

### Prompt 2
Done 2026-10-18 (ran on Opus 5.5, not the table's Sonnet 5.5).
`src/lib/images/blobs.ts`: `AVATAR_SUFFIX`, `AVATAR_CONTENT_TYPE`,
`avatarKey()`, `BLOB_KEY_RE` widened to
`^[a-f0-9]{64}(\.tile|\.avatar(\d{2,4})?)?$`, `blobSize()` (HEAD
`ContentLength` / `stat().size`, null when absent); `blobExists` is now
`blobSize() !== null`. Module comment + the `deleteBlobIfUnreferenced`
comment (`store.ts`) updated. Nothing writes an avatar key yet (Prompt 3).

Guard: `testAvatarKeyGuard` in `scripts/image-tests.ts` (random-bytes hash,
no rows; PNG + tile gone, avatar key intact at the written length; prefixed
key, bad suffixes rejected, `.avatar160` accepted). Proven with teeth: a
temporary `deleteBlob(hash + ".avatar")` added to `deleteBlobIfUnreferenced`
made the probe report the avatar gone (size null); reverted.

Ran: `typecheck`, `lint`, `test:guards` (106/106), `test:images` alone
(354/354), `test:db-residue` (clean). Not run: `npm test` (no `src` test
touches blobs.ts); no R2 run — the `ContentLength` HEAD branch is untested
locally (a HEAD that succeeds with no length returns 0, so a size compare
fails safe as a mismatch, never as "absent").

### Prompt 3
Done 2026-10-18 (ran on Opus 5.5, not the table's Fable 5.1). State 1+2 on
dev: dual-read live, every row copied and verified, nothing pruned or deleted.

**Baseline (dev DB, before any change):** `pg_database_size` 13 GB
(13 604 898 495 B) · `character_avatar` 12 GB · **3 494 rows** (not the 3 460
the design measured) totalling 12 831 316 930 B · 9 549 cards with an
avatar_hash · persona avatar_blob rows: 1 · **`dangling_before` = 3 983**
(3 070 distinct hashes), NOT the expected 0 — every one is an orphan card
record referenced by NO lineage, lineage history, pointer, published version
or usage event (content-addressed test residue whose avatar rows were wiped);
**reachable dangling = 0**. Prompt 6's card check must allow these 3 983.

**Files** (gitignored `data/avatars-migration/`): `baseline-2026-10-18.csv`
(hash,length — 3 494 rows), `ledger-2026-10-18.csv` (hash,length,ok — 3 494
ok; `hash,length` identical to the baseline, diffed), `copy-1-2026-10-18.log`.

**Copy:** `--copy` → `{copied: 3494, skipped: 0, mismatched: 0, failed: 0}`
in 87 s; second run → copied 0, skipped 3 494; `--verify` → 3 494/3 494, 0
misses. Beyond the size check, every `data/blobs/*.avatar` was sha256'd:
3 494/3 494 hash to their key. `data/blobs` 13 398 388 KB → 25 936 228 KB
(+12.0 GiB): the bytea rows are untouched, so avatar bytes exist TWICE on dev
until Prompt 4 prunes. After all suites + the browser pass: `character_avatar`
still 3 494 rows, identical hash/length to the baseline, every row's bytes
still sha256 to its key (checked in SQL); DB 13 605 045 951 B (+147 KB noise).

**Browser pass characters** (QA account `nav-qa-step2@local.dev`, all
pre-existing, all bytea-era, all copied — Prompt 4 and 6 re-check these):
| ref | name | current cardId | chat |
| --- | --- | --- | --- |
| `828yyvxpqt6z` | Amara Sterling | `581089a647276bed61367a8a59476fae` | `66h6hens5uc5` (pins card `ebdb1bec…`) |
| `mwts8xezcvaw` | Astrid Halversen | `d34eeab13ebcd693a38885063e080080` | `9w9cgwyybam7` (pins card `63688512…`) |
| `5zkwnvvfzswy` | Wren Ollivander | `17d338bc8be151d81fc42cdd89d804b4` | — |
| `xj72y9p8xpw3` | Elara Voss | `3bf207c9d0faf53a505c6cfcef740600` | — |
| `a8v2438n4zty` | Idris Falcón | `e4acaf7c8dc6af071dc59ab829ac13ec` | — |
Published, logged-out: `/c/nf5n5xj37m85` (Astrid, card `63688512…`),
`/c/za7eyux3ac4r` (Amara, card `ebdb1bec…`). Library (47 avatar imgs), the
five editors, both chat headers, guest Discover (15) and both `/c/` pages: 0
broken images; the five served bodies sha256 == avatar_hash; signed-in route
`public, max-age=31536000, immutable` + Content-Length, public route
`public, max-age=86400`, logged-out `/api/avatars` 401. Created this session
(kept, Prompt 6 counts it): `pbqfpppf5hfv` "AvR2 Upload Probe" — upload →
blob-only (170 B blob = served length, no new row), then a QA-owned
generation applied (card `9adbeca66e7032c63d342227bfa13815`, `.avatar`
byte-identical to the master); a non-image upload → 415 + inline "Avatar must
be a PNG, JPEG, or WebP image". Screenshots were scratchpad-only.

**Beyond the prompt:** `putBlob`'s local branch now writes tmp + rename (the
copy runs while routes serve `immutable`; a half-written file could otherwise
be cached for a year). `avatars:migrate` refuses blobs.ts's local fallback
when `CHAR_ENV` ≠ dev — the ops wrapper has no NODE_ENV, so a missing
`CHAR_R2_*` would otherwise "copy" into the container and let `--prune`
delete the only copy; its first line names the target bucket. Suite asserts
both.

**Ran:** typecheck, lint, test:guards (106/106); test:avatar:migrate 59/59
(teeth: disabling the bytea tier → 4 failures); test:character-store 48,
test:characters-native 42, test:creator-store 99, test:short-ids 34,
test:character-publish 123, test:character-remix 72, test:chat-publish 161,
test:csam-screen 44, then test:images alone 354 — all 0 failed;
legal-hold.test.ts 15/15; test:db-residue clean.

**Leftovers / not done:**
- `test:e2e:smoke` 54 passed / 2 failed — both "POST /memory/extract → 200"
  (gets 402 `insufficient_credit`): pre-existing since 27e81021d
  (2026-10-13, memory gated on wallet balance; the smoke's fresh user has $0).
  Its avatar checks pass. Not this session's to fix.
- `test:visual` (desktop, discover + characters): the seam is RIGHT — the
  seed's `putAvatar` writes `.visual/blobs` (5 `.avatar` objects) and every
  fixture avatar renders — but the baselines are stale vs main (Characters/
  Ideas tabs, no "Continue your story" row, Achievements nav, guest sidebar
  order): 4 diffs, none avatar-related. Not re-baselined (not this prompt's).
- **Dev Colima VM disk filled (59 GB, 100%) mid-session** → char-postgres
  checkpoint PANIC → crash recovery (clean; data verified above). Cause:
  Langfuse ClickHouse looping disk-full errors into its Docker stdout log
  (4.0 GB) + GlitchTip worker log (2.2 GB). With the owner's OK: pruned build
  cache, truncated those two logs, stopped `char-langfuse-clickhouse-1` (STILL
  STOPPED — `npm run langfuse:up` to restore). 3.2 GB free after; the VM needs
  `colima start --disk 100` or a cleanup before the next heavy session.
- Suites with fixed avatar bytes (`character-store`, `creator-store`,
  `short-ids`, `characters-native`) now leave tiny `.avatar` files in
  data/blobs instead of bytea rows (same key every run, no growth).
- UX (pre-existing): the avatar-upload error renders above Save, far from the
  avatar control at the top of the editor; the bad file still previews as "AV".
- For Prompt 4 (still say bytea / small / backfill pending):
  `src/db/schema/avatar.ts` comment, `src/lib/images/library.ts:1-3`,
  `docs/architecture/community.md` §3.3 + §10.3,
  `docs/architecture/data-storage.md` §3, `scripts/backup.sh` header,
  `docs/operations/backups.md`, deployment.md §10 + the R2 §8 note (Prompt 3
  made both say "mid-move"), `src/lib/auth/account-erasure.ts:163`, the 9
  suites that INSERT bytea rows directly (`grep -l 'INSERT INTO
  character_avatar' scripts/`) (fine until the drop, then they must
  `putBlob(avatarKey(...))` instead), `wipeTestFootprint`'s
  `character_avatar` delete, and `scripts/lib/visual-flow.ts:181`.

### Prompt 4
Done 2026-10-18 (ran on Opus 5.5, not the table's Fable 5.1). **Dev is in
state 4.** Staging and prod are NOT migrated — see the R2 blocker below.

**Before (dev, start of session):** 3 494 rows, `character_avatar`
13 335 363 584 B (12 GB), `pg_database_size` 13 605 045 951 B,
`persona.avatar_blob` rows 1, `published_persona_version.avatar_blob` rows 1.

**A1 verify:** `--verify --out data/avatars-migration/ledger-pre-prune.csv` →
exit 0, `{rows 3494, ok 3494, misses 0}`; `hash,length` diffed IDENTICAL to
`baseline-2026-10-18.csv`.

**A2 backup — pg_dump-only form** (the full form peaks at ~74 GB: backup.sh
copies `data/` into a temp dir THEN tars it, both on the host disk; 79 GB was
free): `DATA_DIR=<empty scratch dir> scripts/backup.sh --tag pre-avatar-prune`
→ **`backups/char-backup-20261018-051952-pre-avatar-prune.tar.gz`** (14.4 GB,
34 min; `db.dump` 14 406 213 560 B, git_rev 1939ab459). Its TOC was read back
with `pg_restore -l`: `TABLE DATA public character_avatar` present (91 table
data entries). This dump is the ONLY copy of the old bytea rows — keep it until
the owner decides otherwise. The blobs (the kept copy) are in `data/blobs`.

**A3 prune:** `--prune --i-have-a-backup` → `pruned 3494, kept 0`, exit 0,
3 min 27 s (log: `data/avatars-migration/prune-2026-10-18.log`). Run under a
VM-disk watchdog that turned out INERT (its `colima ssh df` read returned
nothing in the background shell) — the VM went 3.2 GB → 2.3 GB free, no
Postgres error in its log. A future heavy delete on this VM should verify its
watchdog actually reads.

**A4:** `count(*)` = 0; size right after prune 13 335 388 160 B (autovacuum
ran, TOAST pages not returned). Moot after the drop — Prompt 6 compares
`pg_database_size` instead.

**A5 (current dual-read code, table empty, own server :3044):** the five
characters + the two chat-pinned cards served by `/api/avatars` — 7/7 sha256 ==
avatar_hash; both `/api/public-avatars` logged-out — MATCH. Browser (`$B`):
library 48/48 avatar imgs loaded after scrolling, the five editors 2/2 each,
chats `66h6hens5uc5` + `9w9cgwyybam7` 3/3 each after six scroll passes, guest
Discover 15/15, `/c/nf5n5xj37m85` + `/c/za7eyux3ac4r` 2/2 — 0 broken, 0
console errors (guest proven logged-out: `/api/avatars` → 401). Every
`character_card.avatar_hash` checked against `data/blobs`: 6 519 distinct, 3 445
have a blob, 3 074 do not — NONE in the baseline, and **reachable missing = 0**
(Prompt 3's 3 070 orphan hashes + 4 more of its own suite residue).

**B migration `0106_drop_character_avatar`** (+ `down/`); the drizzle-kit
diff was only the drop. **Guard proof** on scratch DB `char_avr4_guard`
(dropped after): db:setup applied all 107 → table NULL; down → table back;
one 2-byte row; up via psql → RAISES, table + row kept:
`ERROR: character_avatar still has rows — run \`npm run avatars:migrate -- --verify\`
then \`-- --prune --i-have-a-backup\` on this environment first (deployment.md §Avatars)`;
delete → up → DROP, table NULL. ALSO through the Drizzle migrator (the deploy
path): `db:rollback --yes` → insert → `db:migrate` exit 1 with the same RAISE,
table kept → delete → `db:migrate` applies. **Dev DB after applying 0106:**
table NULL, `pg_database_size` **269 715 135 B (257 MB)**, persona blob rows 1
(unchanged), VM disk 15 GB free.

**C:** `getAvatar`/`getAvatarStream` blob-only (the bytea AND the item-#16
disk tiers are gone); `fetchAvatar` reports `avatars.serve` on a card whose
avatar has no object (both routes already 404 on null). `avatar-backfill.ts`
is persona-only (boot hook unchanged for personas; its error tag is now
`avatars.boot-backfill`); `avatars:backfill` kept (persona half);
`avatars-migrate.ts`, `avatar-migrate-tests.ts`, `avatars:migrate`,
`test:avatar:migrate` + its CI entry deleted. The nine suites that INSERTed
bytea rows now write fixture blobs via **`scripts/lib/test-avatars.mjs`**;
`wipeTestFootprint`'s `avatarHashLike` became **`avatarHashPrefix`** (sweeps
`<prefix>*.avatar` files — still used by 8 suites, so renamed, not deleted).
csam-screen / image-tests / creator-build / visual-flow cleanups moved to
avatar blobs. Moved into `test:character-store` (48 → 70): table gone,
putAvatar blob-only + stream, crossover keeps the generation hash,
avatarIsGenerated owner/other, isExplicitGeneratedHash follows the row, §1.3
through the real `deleteUserImage` (master purged, avatar copy intact), and
persona round-trip/isolation + the no-revert disk backfill (covered nowhere
else). Upload-validation checks were dropped from the move: `image-validation.test.ts`
covers them.

**D:** all listed docs rewritten; deployment.md's runbook is a history note
naming 0106 and the Prompt 3 merge `1939ab459` as where the runbook still
lives, and the ops `docker run` wrapper (which three other runbooks pointed at)
is now its own bullet. Dated history (archive, dated audits, dated changelog
entries in visual-regression.md, the "UPDATE 2026-07-08" note) left as written.

**Ran:** typecheck, lint, test:guards (all 0), `drizzle-kit check` clean;
character-store 70, characters-native 42, creator-store 99, short-ids 34,
character-publish 123, character-remix 72, chat-publish 161, community-images
112, community-browse 79, community-notifications 60, community-removal 119,
csam-screen 44 — all 0 failed; then alone: test:images 354, test:creator-build
331 — 0 failed; test:db-residue clean. `check:env` on the decrypted staging env
exit 0. Final code, own server: the 7 cards 7/7 sha256 MATCH with
`immutable`, both public avatars MATCH with `max-age=86400`, an orphan card's
missing avatar → 404, `/api/avatars` logged-out → 401 (the `avatars.serve`
report itself was not looked up in GlitchTip).

**Leftovers / not done:**
- 🔴 **Prod has NO `CHAR_R2_*`** (decrypted `.env.production.enc` → check-env:
  "R2 image storage not configured"). Since Prompt 3, `putAvatar` writes only
  the blob store, which refuses its disk fallback in production — so deploying
  Prompt 3 (or later) to prod would make every character-avatar write throw,
  and `avatars:migrate` refuses there. **The prod rollout is blocked on an R2
  bucket + its four vars.** Staging's env passes check-env.
- 🔴 **R2 is in no backup.** The restic push to B2 sends `backups/` only, so
  staging/prod character avatars (and generated images) are covered only by
  R2's own durability. Owner's call: an R2 → B2 sync, or accept it.
- Pre-existing, proven on main (worktree + scratch DB, identical results):
  `test:community-favorites` 49/1 ("favoriter's public profile shows no
  favorites tab or count") and `test:community-share` 83/3 (studio rail
  Favorites + inbox bell; logged-out Discover signed-in entries) — shell/nav
  drift, not avatars. Not fixed here.
- `check:env` (default file) fails on the stale plaintext `.env.production`
  (Sep 12, missing the mandatory moderation vars) — pre-existing; the
  decrypted envs are the real check (staging 0; prod: R2 above + the
  PhotoDNA key).
- The `0106` RAISE text names `npm run avatars:migrate`, which only exists at
  `1939ab459` — deployment.md §"Avatars → the blob store" says so.
- Not run: `test:visual` (baselines stale vs main, Prompt 3), `test:e2e:smoke`.
  The 0-request Discover reload (design "done when") is Prompt 6's.

### Prompt 5
Done 2026-10-18 (Fable 5.1). Review only: nothing deleted, no migration run.
Range `e14f2541..d890813d4` — the prompt's `--grep='avatars-r2'` also matches
the docs-plan merge `def72da1f`, so the range starts one (docs-only) merge before
`feat/avatars-r2-1`. `/code-review high` on the range (9 findings) plus the
eight ordered walks.

**Fixed (this branch):**
- `src/app/api/avatars/[cardId]/route.ts:31` — `Cache-Control` was
  `public, max-age=31536000, immutable` on a `withUser`-gated route, so a shared
  cache could serve a signed-in response to a sessionless request for a year
  (the pre-cutover header was already `public`, for an hour). Now
  `private, max-age=31536000, immutable` + `Vary: Cookie`, the `/img/[hash]`
  owner-branch rule; the browser keeps the year. Design §5.1 bullet + §8 box
  updated. **Not live-probed here** (typecheck/lint only) — Prompt 6 Part 4/5.5
  should assert `private` as well as `immutable`.
- Six stale "character avatars are Postgres `bytea`" claims Prompt 4's
  `character_avatar` grep could not see: `.env.production.example` (the R2
  section the prod rollout is blocked on), `docs/README.md:184`,
  `docs/roadmap/image-storage-and-moderation.md` §1 (note, table row, line 42),
  `docs/features/character-gallery.md:107`, `docs/architecture/data-storage.md`
  (§7 Blobs bullet + ✅ item 8), `docs/product/platform-overview.md:68`.
- `scripts/lib/visual-flow.ts:189` hand-spelled `.avatar`; now imports
  `AVATAR_SUFFIX` from `scripts/lib/test-avatars.mjs` (exported). Two copies
  remain by design (blobs.ts + the bare-node mirror, ponytail-noted).

**Verified, unchanged:**
1. Data safety — no `DELETE FROM character_avatar`, prune code or `TRUNCATE`
   survives in `src/` or `scripts/`; the only DROP is 0106 behind its RAISE;
   teardown deletes `<16-hex run prefix>*.avatar` files
   (`removeAvatarBlobsWithPrefix` refuses an empty prefix), the visual flow's
   own unreferenced fixtures under `.visual/blobs`, and suites' own test hashes.
2. §3 — ONE `putBlob(avatarKey(…))` in `src/` (`putAvatar`, hash = sha256 of
   the exact bytes). Callers hand it `readValidatedImage(...).bytes`
   (`characters.ts:851,912`), the sanitized card PNG (`import.ts:210`) or the
   generation's `getBlob(image.hash)` verbatim (`library.ts:486` →
   `updateCharacterCard`). No derivative is ever keyed.
3. Isolation — `withUser` on `/api/avatars`, `isCardPublished` per request on
   `/api/public-avatars` (proxy allowlist + route-guard allowlist unchanged),
   `fetchAvatar` still rejects `/`, `\`, `..`; the hash comes from the card row
   only (`HEX64` + `isImageHash` re-validate it).
4. §1.3 — `deleteBlobIfUnreferenced` deletes `hash` + `tileKey(hash)` only; the
   only `deleteBlob(` caller in `src/` is that function. Teeth: the guard body
   run standalone against a scratch `CHAR_BLOB_DIR` (never `data/blobs`) with
   `deleteBlob(hash + ".avatar")` added → the avatar check FAILS (exit 1);
   reverted → passes. The full `test:images` was not run sabotaged (it would
   purge test-residue `.avatar` files in the real `data/blobs`).
5. Migration pair (up = DO-RAISE + breakpoint + DROP; down re-creates the 0014
   table), `test:migration-checksums` 107/107, `drizzle-kit check` clean. The
   only `character_avatar` mentions left in `src/`/`scripts/` are comments and
   the suite asserting `to_regclass` is NULL.
6. Headers — `immutable` only on the signed-in route (now `private`), public
   route `public, max-age=86400`; both stream; `Content-Length` forwarded via
   `lengthHeader`; a missing object → `reportError("avatars.serve")` + 404.
7. No `test:avatar:*` script, CI entry, env var or compose line survives;
   `avatars:backfill` is persona-only; deployment.md's history note matches
   0106 (RAISE while rows remain; runbook at `1939ab459`).
8. Added lines: no `any`, no `!`, no named HTML entities, `@/lib` imports,
   boot-hook failure → `reportError("avatars.boot-backfill")`.

**Left (file:line):**
- `src/lib/images/blobs.ts:159,195,206` — `getBlob`/`getBlobStream` swallow
  EVERY read failure into null, so `fetchAvatar` (`characters.ts:1099`) and
  `/img` report an R2 outage as "has no stored object" and 404 it (rule 7:
  "couldn't load" ≠ "empty"). A NoSuchKey-vs-failure split is a cross-domain
  seam with its own test — not Session 1's.
- `src/app/api/personas/[id]/avatar/route.ts:36` — a per-user persona avatar
  is served `public, max-age=31536000, immutable` (pre-existing; personas are
  out of scope). Same `private` fix as above when personas are touched.
- `migrations/0106_drop_character_avatar.sql:3` — RAISE names the deleted
  `avatars:migrate` (known from Prompt 4; checksum-pinned, so not edited).
- `src/lib/images/blobs.ts:137` — a crash mid-`putBlob` leaves a `.tmp-<uuid>`
  file nobody sweeps (dev/test fallback only; R2 PUTs are atomic).
- Code-review findings dismissed: `getAvatar` "dead" (live caller
  `published-characters.ts:322`, the publish screen); the reserved
  `.avatar\d{2,4}` suffix and the `src/**`-only sharp lint are Prompt 2 / 1
  decisions; `fetchAvatar`'s Response wrapper is the pre-existing shape.
- `check:env` on `.env.production.example` is 22 ok · 10 warnings · 9 errors
  before AND after the comment edit (blank template secrets) — pre-existing.

**DB:** Prompt 4 recorded `pg_database_size` 269 715 135 B (257 MB); fresh
measurement 2026-10-18: **270 902 975 B (258 MB)**, `to_regclass` NULL,
persona / published-persona `avatar_blob` rows 1 / 1 (unchanged).

**Ran:** typecheck, lint, test:guards (19 / 194 / 59 / 4 / 5 / 107, 0 failed),
test:character-store 70/70, test:images alone 354/354, test:db-residue clean,
test:migration-checksums 107/107, `drizzle-kit check`. Not run: `test:visual`,
`test:e2e:smoke`, any browser pass (Prompt 6's).

### Prompt 6
Done 2026-10-18 (Opus 5.5). Verification only: nothing on the dev machine was
deleted except this session's own probe image (below); everything destructive
ran on scratch DBs `char_avr6_scratch` / `char_avr6_studio` and a scratchpad
`CHAR_BLOB_DIR`, all removed after. The owner chose to continue past Prompt 4's
"prod rollout blocked" note (a prod deploy blocker, not a dev failure) — **it is
still open: prod has no `CHAR_R2_*`, and R2 is in no backup.**

**Nothing lost (Part 2, read-only against `data/blobs`).** Ledger: baseline
**3 494 rows / 3 494 matched / 0 missing / 0 wrong-size**
(`blobSize(avatarKey(hash))` = baseline length). Cards: 6 559 distinct hex
`avatar_hash`, 3 447 with a blob, 3 112 without — **0 of them in the baseline,
0 reachable** (no lineage, history, pointer, chat, published version or usage
event; 3 988 orphan card rows, Prompt 3's residue plus later suite runs) — plus
one `deadbeef` hash (leftover 4). `character_card` with an avatar: 9 549 →
9 613; not an exact "baseline + created" sum because DB suites create and wipe
their own cards on dev between measurements (72 of today's are the owner's
`admin@char.chat` casts, 4 are this session's probes). DB: `to_regclass` NULL,
`pg_database_size` **271 754 943 B (259 MB)** (Prompt 3 baseline 13 604 898 495 B,
Prompt 5 270 902 975 B), `persona.avatar_blob` 1 → 2 (this session's persona,
5.8), `published_persona_version.avatar_blob` 1.

**Gate (Part 1).** `ci:local` stops at its first failure, so the rest was run
past failures on the same throwaway pgvector container: actionlint,
drizzle-kit check, typecheck, lint, route-guard ✓; **catalog template ✗**
(live OpenRouter host drift on char-flash/prime/rp/screen), **NEXT_PUBLIC
wiring ✗** (`NEXT_PUBLIC_DISCORD_CLICK_COOLDOWN_DAYS`, dropped from the example
by `ed0f7bd88` 2026-10-15), **vitest 2069/1** (`env-contract`
`DISCORD_BOT_TOKEN`, Prompt 1's), evals ✓; DB phase 55/56 suites ✓ —
**`test:langfuse` ✗** (untraced `images/generate.ts` + `providers/dispatch.ts`
call sites, identical at `e14f2541`, plus local Langfuse trace writes);
`test:admin-chat-list` 43/5 on the first pass, 48/0 on the rerun (flaky).
None is in the Session 1 range. Booted, one at a time on dev: `test:images`
354/0, `test:creator-build` 331/0, `test:2fa` 47/0, `test:route-guard` 194/0,
`test:db-residue` clean; `test:studio` 211/4 on dev and **215/0 three runs out
of three** on its own scratch DB — the dev failures come from a `next dev`
sharing the dev DB (its queue loops lease the suite's turns; the documented
collision). It was first blamed on this session's :3062 alone; a later dev-DB
run failed identically with only the owner's own :3000 up, so it is whichever
dev server is running, not one in particular. `check:env .env.production.example`
22 ok · 10 warnings · 9 errors (blank template secrets), identical to
`e14f2541`'s example with the same variable set.

**Migration path (Part 3, scratch DB + scratch blob dir).** Worktree at
`1939ab459` (= `d890813d4^1`), `db:setup` → 106 migrations; three bytea-only
rows served via `getAvatar`/`fetchAvatar` (sha match, no blob); `--copy` 3 →
second `--copy` 0 → `--verify` 3/3 → flagless `--prune` refused (exit 1) →
`--prune --i-have-a-backup` pruned 3 / kept 0 → count 0, all three still
served from the scratch blob dir. HEAD `db:migrate` applied `0106` (table
NULL, 107 migrations). Down file → insert one row → up file RAISES (exit 3,
table + row kept), the Prompt 4 text verbatim.

**Store (Part 4, own server :3062).** 10 oldest + 5 newest lineages:
15/15 `/api/avatars` 200, `image/png`, sha256 = `avatar_hash`,
`private, max-age=31536000, immutable`, `Vary` incl. `Cookie`, Content-Length =
body. All 15 live published version cards: `/api/public-avatars` logged-out
200, `public, max-age=86400`, sha match. Logged-out `/api/avatars` 401. 0 404s.

**Browser (Part 5; repo Playwright, QA account / admin / logged-out).**
1 pass — library 48/48, the five Prompt 3 editors 2/2, chats `66h6hens5uc5`,
`9w9cgwyybam7`, `k8u8tjrpe38j/prs9iv3eiu35` scrolled to the top 3/3, 3/3, 36/36,
guest Discover 15/15, 0 console errors, at 1280 and 390 px touch (the oldest
characters are the owner's, so they were covered logged-out on Discover and by
Part 4). 2 pass — `bh5eyy4tj4tc` "P6 Upload Probe" created with an upload
(blob 884 384 B, sha = key); edit without upload → v2 card keeps `226e01ca…`.
3 pass — real Venice generation `kt3y6iij7s5k` ($0.03) → "Use as avatar" → v3
card `31e3803e…`, `avatar_hash` = generation hash, `.avatar` byte-identical
to the master; that image deleted from the studio → master + tile purged,
`.avatar` kept, route 200 same sha (§1.3). 4 pass — with the source gone the
gate refused (leftover 2); "Create a portrait" (second $0.03 render
`dsx6ku3krg82`) → published `/c/xkck9vuxegdv`; upload-only `mkwihn4qwd27` →
client gate inline, server **422 `avatar_not_generated`**. 5 pass — logged-out
Discover first load 16 × `public, max-age=86400`; **reload: 16/16 from browser
cache, 0 network requests, 0 server hits** (desktop + 390 px) — design §5.1's
last "done when". 6 pass — admin `DELETE` → public avatar 404, `/c/` 404, owner
route still 200; plain user on the admin route 403. 7 pass — scratch server: a
card whose object was removed renders the initials fallback, page intact, a
bare `404 not found` with no stack, one `avatars.serve` event (with `cardId`)
per failing request, all in ONE GlitchTip issue (#953); dev: non-image → 415,
11.7 MB PNG → 413, both inline, nothing stored; card PNG import
`d7paiw2c4g3n` → `<hash>.avatar`, renders. 8 pass — persona `k6hb5ji5uxau` with
an uploaded avatar renders. Admin state: Discover 15/15. Screenshots were
scratchpad-only.

**Visual (Part 6).** The full `test:visual` was stopped at the owner's request
(slow; baselines stale vs main since Prompt 3). Narrow crawl of the avatar
pages — discover, `/c/` character, characters, five editors, chat-latest ×
phone + desktop — 24/24 passed. The owner checks the rest by hand. The aborted
full run wrote 4 untracked baseline PNGs; they were deleted, nothing accepted.

**Fixed here:** three stale "avatars are Postgres bytea" claims the earlier
greps missed — `src/db/schema/images.ts:25`, `scripts/e2e-smoke.mjs:235`,
`scripts/restore.sh:3`.

**Leftovers:**
1. `src/components/images/avatar-generation-modal.tsx:379` passes
   `roster?.models ?? []`, so while the roster loads the modal says "Image
   generation isn’t available on this instance yet" (rule 13). Seen once on a
   cold compile; not replayed warm. Pre-existing. **FIXED 2026-10-18** (same
   session, after close-out): `ImageStudio` takes a REQUIRED `rosterLoading`
   ("Loading image models…"); proven in the browser with the roster delayed 4 s
   and with it aborted ("Couldn’t load"), plus a vitest case.
2. Owner decision: deleting the generated image that a character's avatar was
   copied from makes the character unpublishable (no `generated_image` row →
   §10.2 fails), and the gate then labels the avatar "UPLOADED". Repro:
   pick a generation as avatar, delete it in the studio, ⋯ → Publish….
   Pre-existing (same logic in the bytea era). **Owner chose B + C; FIXED
   2026-10-18**: every hard-delete confirm (studio canvas, studio library
   batch, image-library viewer, chat gallery) warns with the character names
   from the new owner-scoped `GeneratedImageView.avatarFor`; the gate card
   reads "unverified — can’t confirm it was made here" and names the
   deleted-original case, as does the 422 message. Not done: A (keeping the
   row on delete). Browser-checked: viewer (1 / 2 / 0 names) and studio canvas,
   every dialog cancelled; the batch modal and chat gallery are covered by the
   shared helper's tests only.
3. `ci:local` is red for non-avatar reasons (catalog template, NEXT_PUBLIC
   wiring, env-contract, `test:langfuse`) and `scripts/ci-local.mjs` is
   fail-fast, so the first failure hides every later phase.
4. `scripts/studio-tests.ts:1965` leaves a `character_card` with
   `avatar_hash = 'deadbeef'` in the dev DB.
5. Full `test:visual` not run (above); re-baselining is its own task.
6. Dev QA account (`nav-qa-step2`) now holds this session's probes: "P6 Upload
   Probe" (published then admin-archived; image-generation opt-in ticked by
   the script), "P6 Upload Only", "P6 Card Import", "P6 Persona" (the app made
   it the ACTIVE persona). Two Venice renders ≈ $0.06 from its wallet.

---

*Written 2026-10-18. Revised the same day: the owner withdrew "no backfill,
loss acceptable" — the cutover is now the verified four-state backfill.*
