# Moderation runbook — priority reports, NCMEC & DSA

**Status: drafted in-house, shipped WITHOUT counsel review.** An owner-accepted
risk recorded in [`../roadmap/community/architecture.md`](../architecture/community.md)
§11 (legal bundle, 2026-07-25) — revisit when revenue justifies counsel. This is
an operational procedure, not legal advice; where it names a legal obligation,
confirm the current text of the law before relying on it.

Written 2026-07-27 with community slice 3b, the slice that made reports exist.
Until the moderation queue UI ships (slice 7), **the priority email described
below is the only thing that surfaces a report to a human** — treat an unread
one as an unstaffed SLA.

---

## 0. What exists today (and what doesn't)

| Piece | State |
| --- | --- |
| Report affordance on public UGC | ✅ shipped (⋯ → Report on persona pages + profile bios) |
| `content_report` rows | ✅ written on every report |
| Immediate admin email on `underage` / `nonconsensual` | ✅ shipped — sent to **every `role='admin'` account** |
| Queue UI, dismiss/remove/ban actions, cascade helper, audit log | ⬜ slice 7 — **removals today are manual SQL** (§4) |
| Author notification on removal | ⬜ slice 7 |
| Automated publish screen (pre-publication) | ✅ shipped — fail-closed, strictest on apparent-minor and real-person likeness |
| Cloudflare CSAM Scanning at the edge | ⬜ ops task, not yet enabled (deployment §8·4) |
| CSAM hash screen on user UPLOADS (L19) | ✅ code shipped 2026-10-08 (`src/lib/images/csam-screen.ts`) — ⬜ not live until the PhotoDNA key is set (§7·5); staging runs it `off` |

## 1. The SLA (architecture §10.4)

| Report reason | Human review within | Sort |
| --- | --- | --- |
| `underage`, `nonconsensual` | **24 hours** | priority, emailed immediately |
| `harassment`, `spam`, `other` | 72 hours | oldest-waiting |

The clock starts at `content_report.created_at`. On a **confirmed underage hit:
remove first, investigate second.** Removal is reversible; leaving it up is not.

## 2. Triage: what the email gives you

Subject: `[Char · action within 24h] <reason> report on a <kind>`. Body: the
reason, the target kind + id, a direct link, and the reporter's note if they
left one. It deliberately contains **no reported content** (an inbox must not
become a copy of material we may be about to take down) and **no reporter
identity**.

Open the link. Decide one of:

- **No violation** → nothing to do today; record the decision (§5). The report
  row stays as the trail.
- **Violation, not illegal** (harassment, spam, ToS breach) → remove (§4).
- **Apparent CSAM** → §3, and do **not** download, copy, forward, or re-host the
  material. Removal + preservation happen server-side.

## 3. Apparent CSAM — NCMEC reporting (US)

Char is a US-facing platform, so 18 U.S.C. §2258A applies: an electronic service
provider that obtains **actual knowledge** of apparent child sexual abuse
material must report it to the **NCMEC CyberTipline** *as soon as reasonably
possible*, and must **preserve** the reported material and related data for
**90 days** from the report.

**The procedure, in order:**

1. **Remove the content from public view first** (§4). Do not wait for the
   report to be filed.
2. **Do not delete the rows or the bytes.** Everything on Char tombstones rather
   than deletes, which is what makes preservation the default — but confirm the
   underlying image blob was not purged (a screen-refused image is purged on
   purpose; a *published* one is not). Note the `generated_image.hash`,
   `content_report.id`, and the target's public id.
3. **File the CyberTipline report** at <https://report.cybertip.org/> (provider
   reporting requires a registered ESP account — registering is an owner action
   item that must be done BEFORE it is needed, not during an incident).
   Include: the URL(s), the account identifiers (user id, email, signup
   timestamp, last-seen IP if available), the report timestamp, and the
   generation prompt + model if the image was generated on Char (this is
   material context: it evidences intent).
4. **Preserve for 90 days** from filing. Do not run the retention sweep against
   the affected account in that window, and do not honour a deletion request for
   it — preservation obligations override the bounded-retention policy.
5. **Ban the account** (§4). A CSAM hit is not a warning-and-education case.
6. **Record it** (§5) with the CyberTipline report number.

**An upload-screen match arrives already preserved.** When the in-app hash
screen matches an upload (a priority email titled "CSAM hash match (upload
screen)" on target kind `upload`), the bytes were never stored or served: they
sit in the sealed `upload_quarantine` row the email's target id names, with
`sha256`, `user_id`, `provider_ref` (PhotoDNA's `TrackingId`) and a link to the
`content_report`. Steps 1–2 are already done; start at step 3. There is no admin
UI for that table yet — read it by id in `psql`, and never export the `bytes`
column anywhere except the CyberTipline upload.

**Do not** email the material, attach it to a ticket, or put it in Slack/Discord.
Reference it by id and URL only.

> **Fiction vs. material.** Char is an adult fiction platform; text depicting
> adults is not in scope here. This section is about **apparent minors depicted
> visually**, which is where the legal exposure concentrates and where the
> automated screen is deliberately fail-closed. When a case is genuinely
> ambiguous, remove it and treat the ambiguity as a product-policy question, not
> as a reason to leave it public.

## 4. Executing a removal (until slice 7)

There is no admin UI yet. Removal is a tombstone write — never a `DELETE`:

```sql
-- Remove one published persona (public page becomes a moderation tombstone:
-- attribution chip and avatar are BOTH scrubbed for this kind).
UPDATE published_persona
   SET removed_at = (EXTRACT(EPOCH FROM now()) * 1000)::bigint,
       removed_kind = 'moderation'
 WHERE public_id = '<public_id>' AND removed_at IS NULL;
```

```sql
-- Ban an account (§5 treats a ban as the account-deletion tombstone: their
-- profile 404s and their attribution flattens to "deleted user" everywhere).
UPDATE "user" SET banned = true WHERE id = '<user_id>';
-- Their published personas must be tombstoned explicitly until removal.ts
-- lands. Kind 'account' per the §5 matrix (ban = account-deletion treatment);
-- the violating item itself was already removed as 'moderation' above — only
-- that kind scrubs attribution + imagery:
UPDATE published_persona
   SET removed_at = (EXTRACT(EPOCH FROM now()) * 1000)::bigint,
       removed_kind = 'account'
 WHERE source_user_id = '<user_id>' AND removed_at IS NULL;
```

After removing anything with imagery, **purge the CDN** for the affected
`/img/<hash>` URLs (a takedown must not survive in an edge cache; the route's
24 h TTL is only the backstop). `CLOUDFLARE_ZONE_ID` + `CLOUDFLARE_PURGE_TOKEN`
drive `src/lib/images/purge.ts`; a manual purge through the Cloudflare dashboard
works too.

Slice 7 replaces all of this with `removal.ts` + the queue, and adds the author
notification. **Note every manual removal in §5 so the slice-7 audit log can be
backfilled.**

## 5. Recording decisions

Until `moderation_action` exists (slice 7), keep an append-only log — a private
doc or a file outside the repo — with one line per decision:

```
<date> · <report id> · <target kind + public id> · <reason> · <decision: none|removed|banned>
  · <who decided> · <CyberTipline report # if filed>
```

Resolution fields exist on the row already; fill them in as you go so the queue
inherits real history:

```sql
UPDATE content_report
   SET resolved_at = (EXTRACT(EPOCH FROM now()) * 1000)::bigint,
       resolved_by = '<admin user id>',
       resolution  = 'removed'      -- or 'dismissed' / 'banned'
 WHERE id = '<report id>';
```

## 6. DSA posture (EU)

The EU Digital Services Act applies to services offered to EU users. Char is a
small provider, so the heavy VLOP obligations do not apply, but the baseline
ones do. Current state and the gap:

| DSA baseline duty | Char today |
| --- | --- |
| Notice-and-action mechanism (Art. 16) — an easy, electronic way to flag illegal content | ✅ the report control on every public surface + the closed reason list |
| Confirm receipt to the reporter | ⚠️ partial: an immediate on-screen confirmation, **no email acknowledgement** and no per-report status |
| **Statement of reasons** to the affected user on removal/restriction (Art. 17) | ❌ not built — slice 7's author notification is where this lands |
| Internal complaint-handling / appeal for six months (Art. 20) | ❌ not built — the support channel is the only route |
| Point of contact for authorities and users (Art. 11–12) | ⚠️ the support channel in the footer; not separately published as a legal contact |
| Terms that state content-moderation policies in plain language (Art. 14) | ✅ `/terms` §4–§7 |
| Transparency report (Art. 15) | ❌ not produced (annual; micro/small enterprises are exempt from Art. 15 — confirm the exemption still applies before skipping it) |

**Practical rule until slice 7:** when you remove something, send the author a
short message through the support channel stating *what* was removed, *which
rule* it broke, and that they can reply to contest it. That is the substance of
the statement-of-reasons duty, done by hand.

Geo note: the platform is geo-blocked in the UK and the US
age-verification states (Cloudflare rules, deployment §0). That block does not
remove EU obligations — the EU is served.

## 7. Owner action items (do these before they are needed)

1. **Register as an ESP with NCMEC** so a CyberTipline report can be filed
   immediately rather than during an incident.
2. **Enable Cloudflare CSAM Scanning** on the zone (deployment §8·4) — the edge
   fuzzy-hash check against NCMEC hashes, independent of the in-app screen.
3. **Make sure `role='admin'` accounts have inboxes someone reads.** The
   priority email fans out to every admin; an admin with a dead address is a
   hole in the 24 h SLA. There is deliberately no separate alias env var.
4. **Legal review** of this runbook and the `/terms` community additions when
   revenue justifies counsel.
5. **Arm the upload CSAM screen** — apply for PhotoDNA Cloud Service, set the
   key, prove it with `npm run check:photodna` (operator-backlog.md → CSAM
   upload screen). Until then prod deploys are blocked by design and staging
   uploads are unscreened.
