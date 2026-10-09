# CSAM matches: evidence capture, preservation and reporting

Status: **mostly BUILT 2026-10-08** (see "Build status" below) · written 2026-10-08 · owner: Navid
Follows: L19 (the upload hash screen, shipped 2026-10-08 in `e49eef327`) ·
related open items: **L1** legal hold, **L16** runbook preservation period.

This document is self-contained. It explains what the CSAM upload screen does
today, what an admin can and cannot learn after a match, what US and Canadian
law ask for, and the concrete slice that closes the gaps. Read §0 if you only
have a minute.

> Not legal advice. §4 is the author's reading of the statutes, written to give
> counsel something concrete to confirm. The questions to ask them are in §7.

## Build status (2026-10-08)

The owner picked these items from §5; they shipped together with L1 and L16.
§2 and §3 below describe the state BEFORE this build and are kept as the
reasoning record.

| Item | State | Where |
|---|---|---|
| Record upload IP, user agent, door, filename, session (§5.1) | ✅ built | `src/lib/images/upload-context.ts`, `csam-quarantine.ts` |
| Keep the original file + SHA-256 + MD5 (§4.3) | ✅ built | `upload_quarantine.original_*` (migration 0098) |
| Snapshot the uploader at match time | ✅ built | `uploader_snapshot` (email, handle, birthdate, every session + IP) |
| Better admin email + error-tracker event | ✅ built | `csamMatchEmail` in `src/lib/email/templates.ts`; `csam-screen.match` |
| Encrypt both image columns with a dedicated key (§5.3) | ✅ built | `src/lib/crypto/evidence-box.ts`, `CHAR_QUARANTINE_KEY` |
| L1 legal hold, placed automatically on a match (§5.5) | ✅ built | `src/lib/community/legal-hold.ts` (migration 0099), admin user page |
| Runbook preservation periods + Canadian procedure (L16) | ✅ fixed | `docs/operations/moderation-runbook.md` §3 |
| A way to get the evidence out for the report | ✅ built | `npm run quarantine:export -- <id> <dir outside the repo>` |
| Preservation clock: report number / `reported_at` / purge job | ⬜ not built (not selected) | the hold's `reference` + `until` cover it by hand |
| Access log of quarantine reads | ⬜ not built (not selected) | |
| Admin view of quarantine rows | ⬜ not built (not selected) | email + `psql` + the export script |
| Admin users panel's ban routed through `banUser()` (one ban path) | ⬜ not done | it already preserves sessions under a hold; unifying changes temporary-ban semantics |
| AI classifier for new material | ⬜ open | image-storage doc P0 item 2 |

Tests: `npm run test:csam-screen` (DB: sealed columns, original bytes, request
context, snapshot, automatic hold, export), `npm run test:legal-hold` (DB +
booted server: every door, erasure sweep, ban, release, 409, delete-user 403),
unit `csam-screen.test.ts`, `evidence-box.test.ts`, `legal-hold.test.ts`.

---

## 0. Summary and the decisions it needs

- **What works today.** Every uploaded image is hash-checked against PhotoDNA
  (fake provider in dev). A match is refused, sealed in a quarantine table,
  filed as a report, and every admin is emailed. Nothing reaches the
  authorities automatically. Reporting is a human step.
- **What is missing to file a good CyberTipline report.** The upload's IP
  address and user agent are never recorded. The original file is thrown away
  and only our re-encoded copy is kept, so device/GPS metadata and the exact-file
  fingerprint are lost. Banning the user deletes the only IP records that exist.
- **What is wrong with how it is stored.** The quarantined image sits
  unencrypted in the main database, so it is in every backup and readable by
  anyone with database access. The law asks for a secure location, limited
  access, and handling consistent with the NIST Cybersecurity Framework.
- **Recommendation.** Build the evidence-capture slice in §5: record the
  original file and the request context at the moment of the match, encrypt the
  quarantine with a dedicated key, log every access, put the uploader's details
  in the admin email, and add the preservation clock. Pair it with L1.

**Decisions for the owner**

1. Approve keeping the **original uploaded file** in quarantine (recommended, §4.3).
2. Approve a **dedicated encryption key** for quarantined files (§5.3), which is a
   new production secret.
3. Decide the **retention** after the one-year window: delete, or keep longer
   (the statute allows it, §4.1).
4. Take §7 to counsel.

---

## 1. How PhotoDNA works and what it does not do

- PhotoDNA turns an image into a **perceptual hash**, a fingerprint that
  survives resizing, recompression and small edits, and compares it with a
  database of hashes of **already known** child sexual abuse images.
- It answers only "match" or "no match", plus a tracking id. It checks **every**
  image sent to it. Most come back clean and are stored normally.
- Microsoft says images are converted to hashes and **not retained** by them.
- It **cannot** detect new material, including AI-generated images. That needs a
  classifier and is still open (image-storage doc, P0 item 2).
- The **Match API does not report** anything to NCMEC or the police. Whether the
  service also offers a separate reporting endpoint is unconfirmed: Microsoft's
  API reference is only visible inside the subscriber portal. Check once the
  application is approved.

## 2. What happens on a match today

Code: `src/lib/images/csam-screen.ts` (the screen), `csam-provider.ts`
(PhotoDNA adapter + fake), `csam-quarantine.ts` (the sealed write),
`src/lib/community/reports.ts` (`fileQuarantineReport`).

1. The screen runs inside `readValidatedImage` (persona avatar, character
   create/edit, cast-member card) and in card import (`characters/import.ts`).
2. On a match the uploader gets a generic 422: "This image can't be used.
   Please choose a different one." It never says why.
3. A row is written to `upload_quarantine` with the re-encoded image bytes.
4. A `content_report` row is written: reason `csam_hash_match`, target kind
   `upload`, target id = the quarantine row id, reporter = **the uploader**.
5. Every `role='admin'` account is emailed. Subject:
   `[Char · action within 24h] CSAM hash match (upload screen) report on a upload`.
   The body names the quarantine row id only. No user details, no link.
6. Nothing else: no log line, no error-tracker event, no admin screen, no
   account hold, no automatic report to anyone.

A provider outage or a misconfigured credential refuses the upload with a 503
and writes **no** quarantine or report row.

## 3. What an admin can find out today, and the gaps

### 3.1 Recorded

| Information | Where | Survives account deletion? | Survives a ban? |
|---|---|---|---|
| Uploader user id | `upload_quarantine.user_id`, `content_report.reporter_user_id` | yes | yes |
| Uploader email, name | `user` row | **no**, but kept in `deleted_account_audit` | yes |
| Uploader handle, birthdate, signup time | `user` row | **no** | yes |
| Time of the match, ms | `upload_quarantine.created_at` | yes | yes |
| The image, **re-encoded by us** | `upload_quarantine.bytes` | yes | yes |
| SHA-256 of **our re-encoded copy** | `upload_quarantine.sha256` | yes | yes |
| PhotoDNA tracking id | `upload_quarantine.provider_ref` | yes | yes |
| Login IP + user agent, **of the sign-in, not the upload** | `session."ipAddress"`, `"userAgent"` | **no**, deleted with the account | **no**, `banUser` deletes all sessions |

### 3.2 Not recorded

1. **IP address and user agent of the upload request.** The screen receives only
   the bytes and the user id. Login IPs are a weak substitute, expire with the
   session, and disappear on ban or deletion.
2. **The original file.** The original bytes are in memory at the moment of the
   match and then discarded. Lost with them: EXIF/device/GPS metadata, and the
   exact-file fingerprint that NCMEC can match against files it already knows.
3. **Upload context.** Which door it came through (persona avatar, character
   avatar, cast card, card import), the original filename, the session id.
4. **A snapshot of the uploader.** Handle, birthdate and signup time are lost if
   the account is deleted before someone looks.
5. **A trail outside the email.** If the email fails, or production has no
   `RESEND_API_KEY` yet, the database row is the only trace.
6. **The preservation clock.** Nothing records when the CyberTipline report was
   filed or its report number, and nothing deletes the material when the period
   ends.

### 3.3 Storage problems

- The bytes are **unencrypted in the main database**, so `scripts/backup.sh`
  (`pg_dump`) copies them into every local and off-site backup.
- **Anyone with database access** can read them, and reads are not logged.
- Account deletion and the erasure sweep **do not** touch `upload_quarantine`
  (it is listed under `survives` in `ERASURE_COVERAGE`), which is correct. But
  without L1 they do delete the user row and sessions around it.

## 4. What the law asks for

### 4.1 United States: 18 U.S.C. § 2258A (amended by the REPORT Act, 2024)

- **Duty to report.** A provider must report to NCMEC's CyberTipline "as soon as
  reasonably possible after obtaining actual knowledge" of apparent CSAM. A
  hash match against known material is the textbook case.
- **What a report may include** (§ 2258A(b)): information identifying the
  person, including email address and **IP address**; the **visual depiction**;
  historical timing information; geographic location information; and "the
  complete communication" containing the depiction, including transmission
  data and attached files.
- **Preservation** (§ 2258A(h)):
  - Submitting a report is treated as a request to preserve its contents **for
    one year** after submission.
  - The provider must also preserve related "visual depictions, data, or other
    digital files that are reasonably accessible and may provide context or
    additional information about the reported material or person".
  - Preserved material must be kept in a **secure location**, with access
    **limited** to what compliance requires.
  - It must be handled consistently with the **NIST Cybersecurity Framework**
    (added 2024).
  - The provider **may** keep it longer than a year to reduce online child
    sexual exploitation.
  - Police can additionally ask for preservation under 18 U.S.C. § 2703(f).
- **Human review.** In *United States v. Wilson* (9th Cir. 2021), police opening
  a file that the provider had reported from a hash match, without anyone at the
  provider viewing it, was held to need a warrant. Having a trained person
  confirm the match before filing keeps the report usable.

### 4.2 Canada: the Mandatory Reporting Act

Char's owner is in Canada. The Mandatory Reporting Act (S.C. 2011, c. 4)
covers Char as an internet content host. As summarised in
`docs/operations/content-policy-legal-reference.md` ("Mandatory Reporting Act"):

- Report any URL where the material may be publicly available to Cybertip.ca.
- Notify police "as soon as feasible" when there are reasonable grounds to
  believe the service was used for an offence.
- **Preserve related data for 21 days.** Bill C-16 (royal assent 2026-06-18)
  raises this to **12 months** once proclaimed. The in-force date is marked
  "verify" in that doc.
- **Do not tip off** the user.
- There is no duty to monitor.

Our runbook does not describe this procedure yet (open item L16). Whether to
report to both NCMEC and Canadian authorities is a counsel question.

### 4.3 Should the original file be stored? Yes

1. **It is what the user sent.** The re-encoded copy is a derivative we created.
2. **It is "reasonably accessible" context.** We hold the original bytes at the
   moment of the match, and its metadata (camera, timestamps, GPS) can identify
   the uploader or a victim. That is what § 2258A(h) asks to preserve.
3. **It enables exact-file matching.** NCMEC can match exact file hashes against
   files it already knows. Our re-encode changes that hash.
4. **The obligation and the protection come together.** Keeping it is what
   preservation requires. The risk is in how it is stored, which §5.3 addresses.

Keep the re-encoded copy too. It is what the screen actually matched.

## 5. The proposed slice: evidence capture

### 5.1 Capture at the moment of the match

The screen needs the request, not just the bytes.

- `readValidatedImage(file, maxBytes, userId)` gains a required `ctx:
  UploadContext` argument. Every route already has `req`, so it builds
  `{ ip, userAgent, route, filename, sessionId }` from `clientIp(req)`
  (`src/lib/client-ip.ts`), the headers and the session. Making the argument
  required means the compiler finds every caller.
- `importCardFile` gets the same context through its options.
- `screenUploadForCsam` receives the **raw original bytes** as well as the
  re-encoded ones. The raw buffer already exists in `readValidatedImage`; card
  import has its input `bytes` before sanitising.

### 5.2 Quarantine row: new columns (one Drizzle migration + down file)

| Column | Content |
|---|---|
| `original_bytes` | the file exactly as uploaded, **encrypted** (§5.3) |
| `original_sha256`, `original_md5` | fingerprints of the original. MD5 because hash lists commonly use it |
| `original_filename`, `original_mime` | as the client sent them |
| `client_ip`, `user_agent` | of the upload request |
| `upload_route` | closed set: `persona_avatar`, `character_avatar`, `cast_card`, `card_import` |
| `session_id` | the session that made the request |
| `uploader_snapshot` | jsonb: id, email, name, handle, birthdate, signup time, plus the IPs and user agents of the user's current sessions. Written once, at match time, so a later deletion or ban loses nothing |
| `cybertip_report_number`, `reported_at` | set by the admin when the report is filed. `reported_at` starts the one-year clock |
| `preserve_until` | `reported_at` + 1 year, extended by a legal hold or a § 2703(f) request |

`bytes` (the re-encoded copy) should be encrypted with the same key as
`original_bytes`.

### 5.3 Storage and access

- **Encrypt both image columns** with a dedicated key that is not stored in the
  database, so backups carry only ciphertext. Reuse the pattern in
  `src/lib/crypto/` with a separate key. The new secret must ship with its
  validation per the repo rule: a `scripts/check-env.mjs` format check, an entry
  in `.env.production.example`, and a mandatory-when-the-screen-is-on boot
  check. Losing the key loses the evidence, so it also needs a documented
  backup outside the server.
- **No route reads the table**, as today. A later admin slice can add a
  metadata-only view behind `withAdmin`. The image itself should only be
  decrypted for the CyberTipline upload.
- **Log every access**: who, when, which row, why. This can be a small
  append-only table.
- **Purge job**: delete rows past `preserve_until` unless a hold is set. Before
  `reported_at` is set, never purge.

### 5.4 Visibility

- **The admin email** includes: quarantine id, report id, uploader id, email,
  handle, signup date, upload IP, time (UTC), upload route. **Never the image or
  a link to it.**
- **Error tracker**: one `csam-screen.match` event with ids only, so a mail
  outage cannot hide a match.

### 5.5 Pair with L1, the legal hold

On a match, put the uploader on hold. While held, the erasure sweep, account
deletion and `banUser`'s session wipe must not destroy their data. L1 is
designed in `docs/roadmap/engineering/legal-resilience-plan.md`. The pointer to
where it attaches is already in `csam-quarantine.ts`.

### 5.6 Tests (definition of done)

- Extend `npm run test:csam-screen`. A match records `client_ip`, `user_agent`,
  `upload_route`, `original_sha256` and `original_md5` equal to the hashes of
  the bytes actually uploaded, and the uploader snapshot.
- The stored image columns are ciphertext, and decrypting them returns the exact
  original and re-encoded bytes.
- A ban or account deletion **after** the match leaves the snapshot and IP intact.
- The admin email contains the uploader details and **no** image or URL. This
  can be checked through the fake mail sink, `CHAR_FAKE_EMAIL_LOG`.
- The purge job deletes only rows past `preserve_until` without a hold, and
  never a row with no `reported_at`.
- Every caller of `readValidatedImage` passes a context. The compiler enforces
  this; extend `npm run test:upload-seam` to check card import too.

Rough size: one migration, about six source files, one new secret with its
validation, suite extensions. Two to three days.

## 6. Handling a match by hand

Since 2026-10-08 the match email carries the uploader and the upload's IP, the
quarantine row holds a snapshot of every login session, and the automatic hold
copies sessions before any ban deletes them — so nothing below is lost by
banning. To attach the file to a report, use the export script (it decrypts one
row to a directory outside the repo and prints the fingerprints):

```bash
npm run quarantine:export -- <quarantine id> /secure/tmp/case-<n>
```

The queries below are for looking around. Connect with:

```bash
docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
```

```sql
-- 1. The match (quarantine id from the email). The image columns are
--    ciphertext — never select `bytes` / `original_bytes`; use the export script.
SELECT id, user_id, original_sha256, original_md5, original_filename,
       client_ip, user_agent, upload_route, source_url, session_id,
       provider, provider_ref, report_id, key_id,
       to_timestamp(created_at / 1000.0) AS matched_at_utc,
       jsonb_pretty(uploader_snapshot) AS uploader_at_match
FROM upload_quarantine WHERE id = '<quarantine id>';

-- 1b. The hold(s) on the uploader, with the sessions preserved in them
SELECT id, reason, reference, placed_by, to_timestamp(until / 1000.0) AS until_utc,
       released_at, jsonb_array_length(session_snapshot) AS sessions_kept
FROM legal_hold WHERE user_id = '<user_id>' ORDER BY placed_at DESC;

-- 2. The uploader
SELECT id, email, name, handle, birthdate, "createdAt", banned
FROM "user" WHERE id = '<user_id>';

-- 2b. If the account was already deleted (email + name survive here)
SELECT data FROM deleted_account_audit WHERE id = '<user_id>';

-- 3. Login IPs. NOT the upload IP. Copy them out now: a ban deletes these rows.
SELECT "createdAt", "updatedAt", "ipAddress", "userAgent"
FROM session WHERE "userId" = '<user_id>' ORDER BY "updatedAt" DESC;

-- 4. Other matches from the same account
SELECT id, to_timestamp(created_at / 1000.0) FROM upload_quarantine
WHERE user_id = '<user_id>' ORDER BY created_at;
```

Then follow `docs/operations/moderation-runbook.md` §3: review, file the
CyberTipline report, preserve, ban, record the report number. Do not email,
screenshot or copy the image anywhere except the CyberTipline upload.

## 7. Questions for counsel

1. Does a PhotoDNA hash match alone give "actual knowledge", or should a person
   confirm it first? What is a reasonable time to file?
2. Should we file with NCMEC, Canadian police / Cybertip.ca, or both, given a
   Canadian owner and US users? In which order?
3. Is storing the **original** file, encrypted, the right reading of
   "reasonably accessible ... context" in § 2258A(h)?
4. Who may access preserved material? Is a single owner/admin acceptable?
5. After the one-year (US) and Canadian periods, delete or keep? If keep, for
   how long? Is C-16's 12-month period in force yet?
6. Is a backup copy of encrypted evidence a problem, or required?
7. What do we tell the user? Today: nothing about why, which fits the Canadian
   no-tip-off rule. Can we close the account without notice, and is a generic
   "account closed" message itself a tip-off?
8. Does the same apply to material that our generation-time screen blocks
   before it is ever delivered? Today those images are discarded.

## 8. Owner actions that gate all of this

The operator backlog is the master list (`docs/operations/operator-backlog.md`
→ "CSAM upload screen"); this is the summary:

- [ ] Apply for Microsoft PhotoDNA Cloud Service and set
      `PHOTODNA_SUBSCRIPTION_KEY` in production. Prove it with
      `npm run check:photodna -- .env.production.enc`. Until then **every prod
      deploy is blocked**, by design.
- [ ] Register with NCMEC as an electronic service provider, so a report can be
      filed the day a match lands.
- [ ] Enable the Cloudflare CSAM Scanning Tool on the zone.
- [ ] Make sure production can send email (`RESEND_API_KEY`), or the admin
      notification never arrives.
- [x] Fix the runbook's preservation period (L16) — done 2026-10-08:
      one year US; Canadian procedure (21 days, 12 months once C-16 is in force,
      no tip-off); hold-first step order (moderation-runbook.md §3).
- [ ] Take §7 to counsel (and confirm whether C-16 is in force).
- [ ] Decide the three open items in operator-backlog.md → "Decisions this
      work left with you": one ban path or two, the `image_render_task`
      erasure policy, and which unselected evidence items to build.

## Sources

- 18 U.S.C. § 2258A, current text: <https://www.law.cornell.edu/uscode/text/18/2258A>
- Mandatory Reporting Act: <https://laws-lois.justice.gc.ca/eng/acts/I-20.7/page-1.html>
- Bill C-16: <https://www.parl.ca/legisinfo/en/bill/45-1/c-16>
- PhotoDNA Cloud Service: <https://www.microsoft.com/en-us/photodna/cloudservice>
- PhotoDNA documentation pointer: <https://www.microsoft.com/en-us/PhotoDNA/Documentation>
- In-repo: `docs/operations/moderation-runbook.md` §3, §7 ·
  `docs/roadmap/engineering/legal-resilience-plan.md` (L1) ·
  `docs/roadmap/engineering/open-items-audit-2026-10-07.md` (L1, L16, L19) ·
  `docs/operations/content-policy-legal-reference.md` (Mandatory Reporting Act, C-16) ·
  `docs/roadmap/image-storage-and-moderation.md` §P0
