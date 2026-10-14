# Open-items audit — every doc's leftovers verified against code (2026-10-07)

**What this is.** 224 docs under `docs/` carry TODOs, "deferred", "follow-up", "open",
unchecked `- [ ]` boxes and "known flaw" notes. Many were written months ago and
the code has moved. This file is the one place that records, per doc, which of
those items are **still open in the code today**, which are **done but the doc is
stale**, and which **can't be verified from the repo** (owner/legal/vendor/ops).
Re-run the same sweep rather than re-deriving it: the method is in §0.

The code itself has **zero** `TODO`/`FIXME`/`XXX`/`HACK` markers. All open work
lives in the docs plus 113 `ponytail:` comments (deliberate ceilings with a named
upgrade path, not defects — `/ponytail-debt` harvests them; not repeated here).

Legend used throughout:

- **OPEN** — code confirms the item is absent; evidence is a `file:line` or a grep.
- **STALE** — the code has it; the doc still says it doesn't. Fix the doc.
- **UNVER** — owner decision, legal/vendor action, dashboard click, real device, or
  live-traffic measurement. Not provable from the repo.
- **by design** — open on purpose, with a recorded trigger for when to build it.

Spot-verified by hand on 2026-10-07 (not just by the sweep): the trust-marking
gap, the flag→queue gap, `account-erasure.ts` OPEN, `ssrf.ts` TOCTOU, the raw
session token, `reserveTurn`, the `generate.ts` ordering, the studio reaper,
`pruneEntityViews`, the prod env key names, `deployment.md:735`, Reply-To,
`deliver.ts` downgrade, `/t/[tag]`, `card-moderation.ts:261`, near-twin flag,
legal-hold / `/report` / appeal absence.

---

## 0. Method (to re-run)

1. `grep -rliE 'TODO|deferred|follow-up|still open|not yet|known (flaw|gap)|OPEN\b|- \[ \]'
   docs --include='*.md' | grep -v archive` — 122 candidate files.
2. Six parallel passes, one per doc group (roadmap+BACKLOG, engineering A–L,
   engineering L–T, operations, architecture, features+testing+product). Each
   read its docs in full, listed every open-phrased item, and grepped `src/`,
   `scripts/`, `migrations/`, `tests/`, `package.json`, `.github/workflows`,
   compose files and the `.env.*.enc` **key names** (SOPS keeps names in
   plaintext) for the named file/function/flag/table.
3. Re-verify the top-severity claims by hand before trusting the sweep.

---

## 1. Consolidated list — still open, by area

### 1.0 Ranked by urgency (the IDs resolve to the rows in §1.1–§1.7)

**Frame (re-checked 2026-10-07, second pass).** Production has NOT been cut over:
`BACKLOG.md` #3 "prod env is still a localhost template" is still open, O1 below
confirms the prod env file cannot pass `check:env`, and `origin-lockdown.md`
speaks of "after launch". The only running instance is staging, behind a
Cloudflare Access login wall. So there is no public exposure *today*; every
exposure below starts on the day of cutover. The tiers therefore follow the
repo's own `BACKLOG.md` convention, not "live exposure today":

- **P0 = launch blocker** — the cutover cannot happen, or must not happen,
  without it. Ordered by lead time first (owner/vendor-gated items set the
  launch date, so they start first), then by severity. Cheap items that close a
  launch-day exposure sit here too; "cheap" is a reason to do them today, not
  to defer them.
- **P1 = money/security before real traffic** — wrong at launch but not by
  itself a reason to hold the cutover; fix in the first weeks, before real
  wallets exist and public pages get crawled. Ordered by what it costs if left.
- **P2** = correctness/UX debt with a recorded ceiling — schedule.
- **P3** = parked, owner decision, or wishlist — no engineering action until decided.

What moved versus the first pass and why: **M1**, **S3** and **O3** left P0
(an unreserved cents-scale debit, an XSS-conditional token leak, and a cron
line are all "before real traffic", not "before cutover"); **L5** entered P0
(a disclosure duty already in force, one component, Tier 1 in the action
plan); **O6** rose to the top third of P1 (a prod with no off-site backup is
a cutover-week risk, not a someday item); **M9** rose beside M1 because it is
the larger of the two per-long-chat leaks.

**P0 — launch blockers**

1. ~~**L19** CSAM hash-match/classifier on upload paths — zero code; the one item every legal doc calls the launch blocker. Owner picks the vendor today; the engineering half is one hook in `readValidatedImage`.~~
   ✅ 2026-10-08 `e49eef327` (series `48c1e4a36`…`e5e318916`) — **engineering half done**: `src/lib/images/csam-screen.ts` (PhotoDNA adapter + fake in `csam-provider.ts`, sealed quarantine in `csam-quarantine.ts`), run inside `readValidatedImage` and the card-import path. **Owner half OPEN:** PhotoDNA credential, Cloudflare CSAM Scanning Tool, NCMEC ESP registration — `operations/operator-backlog.md` → "CSAM upload screen". Built and tested against the FAKE provider only; **not yet live-fired** (no credential in any env file). Prod deploys are blocked by `check:env` + `npm run check:photodna` until `PHOTODNA_SUBSCRIPTION_KEY` is set.
2. ~~**O2** origin lockdown never applied → every Cloudflare control incl. the geo-block is bypassable by direct IP. Also the ONE item with exposure today (staging's Access wall is bypassable). One ufw script.~~
   ✅ 2026-10-08 — Hetzner Cloud Firewall `cloudflare-only` via `scripts/hetzner-firewall.sh` (label `role=web`); verified from outside, see `operations/origin-lockdown.md` Status.
3. **O1** `.env.production.enc` fails `check:env` (R2 absent is an `E()`) → cutover stops at `deploy.sh` step 2. Every missing key is launch-required anyway (R2, Stripe pk, NOWPayments, restic).
   🔧 2026-10-08 — **engineering half done, owner half OPEN.** Re-run on the real file: only **2 errors** (R2 blank, PhotoDNA blank — the latter is L19's owner half, tracked there) + warnings; prod is already real (`char.chat`, `sk_live`, `CHAR_TRUST_PROXY_HOPS=2`). Added live preflights `npm run check:r2` (put→read-back→delete probe; refuses a bucket/key/restic repo shared with staging) and `check:nowpayments`, both in `deploy.sh` step 2, plus a `check:env` rule refusing a playground key equal to the managed key. Fixed the documented prod restic cron line (`sops exec-env` can't parse `*.enc`). **Owner:** paste the keys — `operations/operator-backlog.md` → "Production env file". Full leftover list: §1.0b card 3 → "Leftovers".
4. **S5 / L7** public surface not SFW for anonymous visitors (`/t/nsfw`, raw OG tags, no viewer predicate) → payment-processor exposure from the first crawl. Two one-line quick wins today; the viewer predicate before cutover.
5. ~~**L1** no legal hold → erasure sweep and `banUser` can destroy evidence under preservation duty; the CSAM quarantine path (L19) needs it.~~
   ✅ 2026-10-08 `cf0edb4a7` (+ schema `247f55764`, tests `fa8bed6dd`): `src/lib/community/legal-hold.ts` gates every destructive door; a CSAM upload match places one automatically; admin place/release on the admin user page. One planned sub-item NOT done: the admin users panel's ban was not rerouted through `banUser()` (see the card below).
6. **L2** no logged-out `/report` + 48 h clock → TAKE IT DOWN duty in force since 2026-05-19 with no intake.
7. ~~**L5** no AI-disclosure line in chat room / story pages (EU AI Act Art. 50 live since 2026-08-02; CA SB 243). One component, two mounts.~~
   ✅ 2026-10-08 `917bec3fd` — `src/components/ai-disclosure.tsx` under the chat composer + on the `/s` ribbon, linking `/terms#safety`. Open: the SB 243 in-chat crisis-referral protocol (no detector exists) — legal plan §5 S5 Leftovers.
8. ~~**S1** forks/remixes/clones get trusted-card treatment → a public card's `system_prompt` overrides the operator policy for whoever forks it (same-user only, no cross-user read — a safety-policy bypass, not an IDOR). Fix: `markImported` in three files + isolation test.~~
   ✅ 2026-10-08 — trust derived from `character_lineage.source` instead of marked: `isImported()` = id-set row OR `source <> 'created'`, so fork/remix/clone (create AND reuse paths, legacy rows included) are demoted with no backfill and no second write that could fail open. Own content: the bare self-clone keeps the author's `created` lineage (trusted); a `?v=` self-clone or a fork of a story using your own character is a `public` lineage and IS demoted.
9. **S6** flagged screen verdicts never reach the moderation queue → both docs promise it; the soft-moderation tier the processor-facing docs describe does not exist.
10. **O4** receipts say "reply to this email" with no Reply-To → the refund promise made at launch drops into a no-reply inbox. Ten minutes.
11. **L10** no `/privacy`, `/contact`, `/dmca`, `/2257` pages — only `/terms` exists. A privacy notice is owed at first signup (GDPR Art. 13) and Stripe's survival plan lists privacy policy + contact as what the processor asks for. Static pages; the counsel-reviewed text is the owner's half.

**P0, owner-side (not engineering, but they gate the same cutover):** the items the first pass filed under P3 "decide or park" because the repo cannot prove them — **L18** adult-processor application, UK/US geo-block, DMCA agent, NCMEC ESP registration; **O14** the Stripe webhook event subscriptions (BACKLOG #4 — `stripe-preflight.mjs` fails the deploy until clicked). They are launch blockers with a mouse, not a merge.

**P1 — money/security before real traffic**

12. **M1** extraction/summary debit never reserved → the stated "prepaid, never negative" invariant is false on every long chat (cents per event, but unbounded).
13. **M9** summariser on the chat model (`summaryModelId` unpinned) + missing input-window min-clamp → the larger per-long-chat COGS leak.
14. **O6** backups: nightly dump on the same host, no PITR, no prod off-site repo → a bad migration after 03:30 loses a day of wallet ledger.
15. **S3** `/api/account/sessions` returns raw session tokens → one XSS = every device token. Owner decision pending; decide it.
16. **S2** SSRF DNS-rebinding TOCTOU (import-by-URL + both BYOK paths) — ≈20 lines with an undici dispatcher.
17. **D1** `studio_turn` prompts + `character_card_label` survive account erasure (`account-erasure.ts:125` says OPEN) → the 30-day deletion promise is false.
18. **M11** single OpenRouter credential, no failover → one revocation downs every managed model.
19. **O3** documented nightly `billing:integrity` cron targets service `app`; it is `char` → the integrity check will never run.
20. **M6 / M7** Runpod rows under-declare COGS (4 600 vs 6 400) and there is no image price feed → real margin ≈2.2×, invisible.
21. **M13** `billing-reserve-and-reasoning.md` promises a daily upstream-reprice alert that was deleted → operators believe a guard exists. Fix the doc today, decide whether to rebuild.
22. **M2** image credential read after slot + reservation → reserve/release churn and wrong error class on a dead key.
23. **M3** studio reaper ignores the lease → can `payment_timeout` a turn mid-derive.
24. **D7** `setSessionVisualOverride` RMW outside `withChatTx` → dropped overrides under the queue runner.
25. **D2** `pruneEntityViews` has no caller → `entity_view` unbounded. One line in the daily prune loop.
26. **L4** admin private-chat read/export writes no audit row.
27. **L14** real-likeness `refuse` downgraded to `flag` and delivered.
28. **L6** "90 days", "12 months", "default OFF" still in 19 doc lines → operators act on wrong retention and posture.
29. **S4** imported-chat markdown renders `<img src>` to attacker URLs.
30. **M4** late portrait COGS never enters the build debit → margin analytics wrong on exactly the cold-start builds.
31. **M8** near-twin dedupe disabled while the footnote promises it → users billed for duplicates. Decide, then flip or fix copy.
32. **M12** provider-cost reconciliation unbuilt → dashboard overstates profit; ≈$34 unrecorded on dev alone.
33. **D4** character delete is a hard delete; owner wants soft delete.
34. **D5 / D6** story reroll leaves `firstMessage` stale; card re-import drops `desire`/`identity` → user-visible data loss.
35. **O9 / O10** test-hygiene defects that make suites lie: admin flag flipped without restore, global OTP read, uncaught Postgres-down crash, darwin SIGABRT.

**P2 — schedule**

35. **M5** build stages write no `llm_task_run` row (undebuggable through the run-row practice).
36. **D9** studio `history` can exceed the 50k cap before the clamp → bricked sessions on long pastes.
37. **D8** `commitExtraction` entity write off the locked tx.
38. **S8** no lexical minor-marker guard before the paid render.
39. **L3 / L8 / L9 / L11 / L12 / L13 / L15 / L16** remaining legal slices: refusal line, deny-list, statement of reasons + appeal, image marking, per-task trace clamp, chat minors screen, tombstone purge, runbook retention.
40. **M10 / M14 / M15 / M16 / M17** fee-aware margin, screen COGS in image margin, full-hold re-reserve, sweep second process, rail steering.
41. **E1** dependency upgrades 0/5 (TS 6, sharp, lucide, js-yaml, transformers) — compat debt compounding; three deprecated lucide icons and a 3-file `js-yaml` default import are the concrete breakages.
42. **E2 / E3 / E4** eval baseline + golden sets + activate gate; `TaskDef.structured` routing; Langfuse zero-usage.
43. **U1 / U2 / U3 / U4 / U5** the UX defects users hit daily: sidebar clips Settings, raw booru tags as taxonomy, `/eighteen-plus` lockout copy to guests, inbox bell never updates, swallowed 409.
44. **U6 / U7 / U9** creator portrait quality (prose prompt + name, YAML-order default model, "mature female" prefix rows, no gender spread).
45. **S7 / S9–S15** convention misses: hand-rolled gate, missing rate limits, unvalidated localStorage, duplicated wire shapes, `.json() as`, `rk_` classifier.
46. **D10–D22** remaining data residuals (avatar disk fallback, Runpod seed discarded, `portrait_model_id` not re-frozen, schema-less `readDoc`, `lore_seeds` unused, N-turns no-op, combined pass unmeasured …).
47. **O5 / O7 / O8 / O11 / O12 / O13 / O15–O17** example env trap, `from "ai"` spend guard, playground key, `init: true`, visual baselines/LFS/CI update job, wire-check fold, Runpod reprice/LoRA assertion, provider follow-ups.
48. **U8 / U10–U20** remaining audit UX rows, design-token regression (627 `text-[Npx]`), analytics events, Discord seen-flag.
49. **E5 / E6 / E7 / E14** testing stragglers, card-screen fan-out, §3.4 job table (by design), URL-guard scope.
50. **D3** `analytics_event` retention.

**P3 — decide or park**

51. **E8** privacy-bundle 2FA cohort, subscription/entitlement layer, tier-gated depth.
52. **E9 / E10 / E11 / E12 / E13 / E15 / E16** publish-anonymously, Web Push, named revisions, library search, PNG export, group chats, scene images, LoRA, one-idea page, ST parity, growth funnels F1–F14, `/p` `/u`, gender theming, `creator-mock.ts` retirement.
53. **M18 / M19 / M20 / M21** refund automation at deletion, signup milestone checklist (flat grant shipped 2026-10-14), deal estimate drift, char-screen / char-concept pricing, superseded-model alias.
54. **L17 / L18** owner/legal checklist: incest category, EU rep, counsel, Cloudflare CSAM tool, likeness policy. (Processor application, geo-block, DMCA agent, NCMEC ESP moved to the owner-side P0 note above.)
55. **O14** dashboard and vendor clicks (Stripe subscriptions/descriptor/Radar/`rk_`, NOWPayments IPN, PKCE URL, GlitchTip rule, Discord rule, Resend key, Cloudflare tokens, Runpod levers/volume, key rotations).
56. **U21** real-device passes (`device-checklist.md` never recorded, touch targets, Firefox scrollbar).

### 1.0b Action cards for every P0 and P1 item

One card per item in ranking order. **Doc** is where the finding was first
recorded (read its section before touching code — the fix shape is often
already argued there). **Where** is the file(s) the change lands in. **Verify**
is the existing suite that must stay green, plus the new assertion to add.
Every card assumes `npm run typecheck && npm run lint` and, for routes,
`npm run test:route-guard`.

Shorthand used in the §1.1–1.7 tables and below:
`image-flows` = `roadmap/engineering/image-flows-audit-2026-09.md` ·
`cast audit` = `roadmap/engineering/cast-page-ux-audit-2026-09-16.md` ·
`creator-flaws` = `roadmap/engineering/creator-flow-flaws-2026-09.md` ·
`platform-ux` = `roadmap/engineering/platform-ux-audit-2026-09-21.md` ·
`sessions Sn` = `roadmap/engineering/llm-audit-execution-sessions.md` ·
`legal plan Sn` = `roadmap/engineering/legal-resilience-plan.md` (its §5 slice headers carry the per-slice `file:line` map) ·
`action plan Tn-m` = `operations/legal-compliance-action-plan.md` ·
`BACKLOG #n` = `docs/BACKLOG.md`.

#### P0

**1 · ~~L19 — CSAM screening on upload paths~~** — ✅ 2026-10-08 `e49eef327` (series `48c1e4a36`…`e5e318916`) — **engineering half done**. **Owner half OPEN:** PhotoDNA credential, Cloudflare CSAM Scanning Tool, NCMEC ESP registration — `operations/operator-backlog.md` → "CSAM upload screen". Built and tested against the FAKE provider only; **not yet live-fired** (no credential in any env file). Prod deploys are blocked by `check:env` + `npm run check:photodna` until `PHOTODNA_SUBSCRIPTION_KEY` is set.
- As built (differs from the card below on purpose): a match is **quarantined, not discarded** — `upload_quarantine` (bytea, no reader route, survives account erasure) because 18 U.S.C. § 2258A / the REPORT Act require one-year preservation, so the card's "store nothing" was wrong. The screen also covers the card-import door (`characters/import.ts`), which re-encodes PNG cards itself and never went through `readValidatedImage`; `npm run test:upload-seam` pins both doors. L1 (legal hold) is still open and attaches in `csam-quarantine.ts`. Suites: `test:csam-screen` (DB), `csam-screen.test.ts` / `csam-provider.test.ts` (unit), `test:upload-seam` (static).
- Problem: Users can upload images (persona avatars, character avatars, chat-import attachments). Nothing checks them against a CSAM hash database or classifier before we store and serve them from our origin. Every legal doc in the repo calls this the one hard launch blocker; the Cloudflare-side scanner is also not enabled.
- Doc: `BACKLOG.md` #1; `roadmap/image-storage-and-moderation.md` P0; `operations/moderation-runbook.md` §7 (Cloudflare CSAM Scanning Tool is the zero-code half).
- Where: `src/lib/image-validation.ts` (`readValidatedImage` is the ONE upload seam, 4 routes) — add a hash-match/classifier call after re-encode; quarantine = store nothing, write a `content_report` with a reserved reason, and (L1) legal-hold the user.
- Fix shape: vendor decision first (PhotoDNA via Cloudflare / Hive / Thorn). Owner call; engineering half is one hook in one function.
- Verify: new suite with a known-safe fixture + a mocked positive; `npm run test:card-sanitizer` stays green.

**2 · ~~O2 — apply the origin lockdown~~** — ✅ 2026-10-08, Hetzner Cloud Firewall (not ufw); details in `operations/origin-lockdown.md` Status.
- Problem: The host answers HTTP/HTTPS on its public IP directly. Every control that lives at the Cloudflare edge (Access, the UK/US age-verification geo-block, WAF, CSAM scanning once enabled) is bypassed by anyone who knows the IP. Today that means staging's Access login wall is bypassable (the one item in this list with exposure before cutover); after cutover it means the geo-block is decorative. The ufw script to close it has been written in the doc since 2026-08-07 and never run.
- Doc: `operations/origin-lockdown.md` (the ufw script is at L55-63); `operations/legal-compliance-action-plan.md` A20.
- Where: the prod host (`5.78.204.241`, `hetzner_ed25519`), not the repo. Then record the date in `origin-lockdown.md` and flip its Status.
- Verify: from OUTSIDE the host, `curl -sk https://5.78.204.241 -o /dev/null -w '%{http_code}'` must time out / refuse; the Cloudflare hostname still 200s.

**3 · O1 — make `.env.production.enc` pass `check:env`** — 🔧 2026-10-08 — **engineering half done, owner half OPEN.** Re-run on the real file: only **2 errors** (R2 blank, PhotoDNA blank — the latter is L19's owner half, tracked there) + warnings; prod is already real (`char.chat`, `sk_live`, `CHAR_TRUST_PROXY_HOPS=2`). Added live preflights `npm run check:r2` (put→read-back→delete probe; refuses a bucket/key/restic repo shared with staging) and `check:nowpayments`, both in `deploy.sh` step 2, plus a `check:env` rule refusing a playground key equal to the managed key. Fixed the documented prod restic cron line (`sops exec-env` can't parse `*.enc`). **Owner:** paste the keys — `operations/operator-backlog.md` → "Production env file". Full leftover list: §1.0b card 3 → "Leftovers".
- Problem: The encrypted production env file is missing the R2 image-store keys, the restic backup keys, the Stripe publishable key, the NOWPayments keys and the prompt-playground key. `check:env` treats a blank `CHAR_R2_*` as an error under `CHAR_ENV=production`, so `deploy.sh` will refuse at step 2 of 8. Production cannot be deployed from this file as it stands, and nobody has recorded whether that is intentional.
- Doc: `operations/margin-integrity-remaining-work.md` §2; `operations/deployment.md` §0 step 2.
- Where: `npm run env:edit -- .env.production.enc`. Missing: `CHAR_R2_ENDPOINT/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY`, `RESTIC_REPOSITORY/PASSWORD`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `NOWPAYMENTS_API_KEY/_IPN_SECRET`, `CHAR_PROMPT_TEST_API_KEY`, `CHAR_PROMPT_PLATFORM`+`LANGFUSE_*` (optional).
- Fix shape: either add the values, or if prod is deliberately pre-image-launch, downgrade `scripts/check-env.mjs:460-464` from `E` to `W` behind an explicit `CHAR_IMAGES_ENABLED=off` and document it. While in the file: **O5** — `.env.production.example:256` ships `CHAR_TRUST_PROXY_HOPS=1`; behind Cloudflare the live value is 2 (`deployment.md:636`), and 1 makes every per-IP rate limit key on Cloudflare's address. Run `npm run verify:edge -- --url https://<domain>` rather than copying the example.
- Verify: `CHAR_ENV=production npm run check:env` against the decrypted file (deploy.sh step 2/8 does this).
- **Leftovers (as of 2026-10-08, after the engineering half):**
  - **Owner — paste the keys** with `! npm run env:edit -- .env.production.enc` (never into a chat): the checklist is `operations/operator-backlog.md` → "Production env file". It covers R2, restic + B2, `pk_live`, a dedicated playground OpenRouter key, NOWPayments, PostHog, and the `EMAIL_FROM` display name, which still reads "loob".
  - **Owner — R2 dashboard check, once:** bucket → Settings → *Public Development URL* **Disabled**, with no custom domain. `check:r2` cannot see this setting (`deployment.md` §8 R2).
  - **Owner — PhotoDNA key** (L19 owner half). It is the one `check:env` error that must remain after the paste, so the prod deploy stays blocked until it lands.
  - **Engineer — verify the paste:**
    - `check:env` on the decrypted prod file shows **exactly one error, PhotoDNA**, and no R2 / Stripe-pk / restic / playground warnings.
    - `npm run check:r2 -- .env.production.enc`, `check:nowpayments` and `check:stripe` all ✓.
    - Playground key: `GET https://openrouter.ai/api/v1/key` → 200.
    - PostHog key: `POST <host>/decide/?v=3` is accepted, and a junk key is refused.
    - Key-name diff against staging shows nothing missing.
  - **Engineer — restic on the host** (`5.78.204.241`). Prod `char-app` has been running for about 3 months with nightly dumps in `/root/char-ops/production/backups` and **no off-site copy**.
    1. `/opt/char` is at `695d727a3` (August), and the symlink reads that checkout, so the new env file must reach it first: commit → push → `git pull` in `/opt/char`, with the owner's OK.
    2. `ln -s /opt/char/.env.production.enc /root/char-ops/production.env`.
    3. Run the offsite push once by hand.
    4. Run `restic restore latest` into a scratch dir and compare.
    5. Install the `37 4 * * *` line from `deployment.md` "Off-host backups".
    6. Next morning: confirm one new snapshot.
  - **Post-cutover only** (needs a prod deploy, which PhotoDNA blocks): an image renders and is served through `/img/[hash]` from the container; a NOWPayments IPN round-trip lands a credit (the IPN secret has no live API to check it against); PostHog events arrive (`NEXT_PUBLIC_*` values are baked in at build time); one playground test passes from `/admin/prompts`.
  - **Not in O1 scope:** `CHAR_GALLERY` is off (a product launch gate); `CHAR_PROMPT_PLATFORM` / `LANGFUSE_*` are optional.
  - The engineering half is committed: `265b65614` (preflights + check:env), `f4501612a` (docs).

**4 · S5 / L7 — public = SFW for anonymous visitors**
- Problem: Nothing in the public read path distinguishes a logged-out visitor from a consenting adult member. `/t/nsfw` resolves as a browse page, the OG card prints the raw tag list including `nsfw`, and `explicit` is never part of a WHERE clause for anonymous traffic. Payment processors and card-network monitors crawl public pages logged out; this is the exact exposure the Stripe survival plan says will get the account reviewed.
- Doc: legal plan §4.3 + S7 (L662); `stripe-survival-plan.md` #7/#8; `content-policy-legal-reference.md` §7.13.
- Where: quick wins today — `src/app/(public)/t/[tag]/page.tsx:96` wrap `tagKey(raw)` with `isBrowsableTag` (`community/tags.ts:44`, already exists) → 404 for `nsfw`; `src/lib/community/og.ts:165` filter tags through `displayTags()` (`tags.ts:50`) before printing. Full fix — ONE viewer predicate (`visibleTo(viewer)`) in `gallery.ts`, `published-images.ts`, `published-catalog.ts`, keyed on the stored `explicit`/`screen_verdict`.
- Verify: `npm run test:community-browse`, `test:community-share`, `test:community-images`; add "logged-out `/t/nsfw` → 404" and "logged-out gallery excludes `explicit`".

**5 · ~~L1 — legal hold~~** — ✅ 2026-10-08 `cf0edb4a7`. Built per legal plan S1: `legal_hold` table (migration 0099, no FK on `user_id`), one module `src/lib/community/legal-hold.ts`, the doors (erasure sweep, raw task-body prune, Better Auth `deleteUser.beforeDelete` → 403, `deleteUserImage` / `deleteLineage` / `deletePersona` / `truncateMessages` / `clearChat` / `deleteChatsForCharacter`, the blob probe), a generic 409 from `withUser`, `hold` / `release_hold` moderation actions with an admin UI, and session preservation: both ban paths copy the sessions they delete into the hold. Suites: `test:legal-hold` (47 checks incl. a booted server), `legal-hold.test.ts` drift guard. **Not done:** `api/admin/users/route.ts` still bans through Better Auth (it supports temporary bans; `banUser()` is permanent and tombstones everything — a product decision, not a hold gap, since that route now preserves sessions too). The raw-body prune door is pinned by the drift guard, not exercised (a zero-day run would scrub the dev DB).
- Problem: There is no way to mark an account or content as 'preserve for a legal request'. The account-erasure sweep, self-deletion, blob purge, raw-body prune and admin ban all destroy data unconditionally. Once we receive a preservation request (NCMEC report, subpoena) we would be unable to comply, and the admin ban route bypasses even the §5 removal cascade.
- Doc: legal plan §4.1 + §5 S1 (L270) + §6 "S1 in detail" (L921) — file map and runbook already written. Action plan T1-1.
- Where: new `legal_hold` column/table (migration 0097+); ONE predicate consulted by the nine destructive doors the plan lists: `auth/account-erasure.ts`, `auth/account-cleanup.ts`, `community/removal.ts:562 tombstoneAllUserContent` / `:618 banUser`, `images/purge.ts`, the raw-body prune in `instrumentation-node.ts:727`. Make `api/admin/users/route.ts:76` call `removal.ts banUser` instead of `auth.api.banUser` directly.
- Verify: `npm run test:account-erasure`, `test:community-removal`; add "held user is skipped by the erasure sweep and the ban cascade".

**6 · L2 — logged-out `/report` + 48 h clock**
- Problem: The only way to report content is `POST /api/community/reports`, which requires a signed-in user. A person depicted in an image who is not a member has no door, and no report carries a legal deadline. The TAKE IT DOWN Act's 48-hour removal duty has applied since 2026-05-19 with no intake and no clock to measure against.
- Doc: legal plan §4.2 + S2 (L330) + "S2 in detail" (L952). Action plan T1-3.
- Where: `src/app/report/page.tsx` + `src/app/api/report/route.ts` (public — deliberate `PUBLIC_PATHS` edit in `src/proxy.ts` with comment; self-verifies via Turnstile + rate-limit); `content_report.due_at` column; reason `nonconsensual_takedown` in `community/types.ts:67`; `moderation-queue.ts:86-122` sorts by `due_at` first; the 24 h SLA email in `community/reports.ts:99` gains the 48 h variant.
- Verify: `npm run test:moderation-queue`, `test:community-social`, `test:route-guard` (allowlist the public route); add "anonymous POST creates a report with `due_at = now+48h`".

**7 · ~~L5 — AI disclosure line~~** — ✅ 2026-10-08; as built + leftovers in legal plan §5 S5.
- Problem: The chat room and public story pages carry no statement that the character is an AI. Disclosure appears only on the consent gate, the auth form, the footer and the terms page. The EU AI Act Article 50 duty has applied since 2026-08-02 and California SB 243 / New York GBL require it in the conversation surface itself.
- Doc: legal plan S5 (L591); action plan T1-6.
- Where: one `ai-disclosure.tsx` component mounted in the chat room header/footer (`chats/[id]`) and `/s/[id]`; `/safety` page under `(public)` via `PublicShell`; add `SAFETY_PATH` to `app-urls.ts`.
- Verify: `npm run test:visual-crawl-guard` (new page needs a crawl row), `test:community-urls`.

**8 · ~~S1 — mark forks/remixes/clones as imported~~ — ✅ 2026-10-08**
- As built: no marks at the three sites. `isImported()` (`characters/character-trust.ts`) now reads the lineage's own `source` (userId-scoped PK lookup): anything but `"created"` is untrusted; the `character_imported` id-set stays as a secondary signal. `source` is written in the lineage INSERT and never updated, so it is fail-closed by construction; `import.ts`'s mark + rollback (which had legal-hold and shared-pointer holes) was deleted as redundant. Own content: `?v=` self-clones and self-forks are demoted (an author's published card may itself be a remix of someone else's); the bare self-clone stays trusted. Tests: `test:public-library-native` (clone, reuse, remix + reuse, own-content, composed-prompt canary for copy vs authored control — 9 checks fail on the old code), `test:chat-fork` (fork + reuse), `test:character-remix`.
- Leftovers: no backfill needed (dev had 11 unmarked `public` lineages; all are now untrusted by derivation). Behaviour change: a pre-registry `imported` lineage with no id-set row is now untrusted (dev: 0). The id-set is now redundant for every current writer; deleting the registry is a separate cleanup. Not tested: a fail-closed injection test (no separate write exists to fail).
- Problem: Any card a user forks, remixes or clones from Discover is treated as if the current user authored it. Character Card V2 fields `system_prompt` and `post_history_instructions` therefore REPLACE the operator's system prompt and take the final jailbreak slot (the demotion in `character-trust.ts` only fires for `markImported` cards). A malicious publisher can write policy-overriding instructions into a public card and every user who forks it runs them as the operator. The guard exists; three code paths skip it.
- Doc: `architecture/storage-guarantees.md` L132-136; `characters/character-trust.ts:1-21` header explains the demotion.
- Where: `src/lib/community/forks.ts:173`, `src/lib/community/remix.ts:191`, `src/lib/characters/public-library.ts:230` — call `markImported(userId, <lineageId>)` right after `addPointer(…, "public", …)`, mirroring `characters/import.ts:212`.
- Fix shape: 3 one-line additions. Then decide whether legacy public clones get a one-off backfill (`character_imported` id-set; `idSetStore`).
- Verify: `npm run test:chat-fork`, `test:character-remix`, `test:characters-native`; add an assertion that a forked/remixed card's `system_prompt` renders as a labeled block, not the operator slot (`scripts/context-budget-tests.ts` already imports `isImported`).

**9 · S6 — feed `screen_verdict='flag'` into the moderation queue**
- Problem: The publish and image screens can return `flag` (allow, but a human should look). Both architecture docs say a flag lands in the moderation queue. It does not: the queue reads only user reports and prior actions, so flagged live content is visible to the public and invisible to moderators unless someone reports it or an admin runs SQL. The soft-moderation tier the docs promise does not exist.
- Doc: `architecture/publish-screen.md` L29/L166; `architecture/community.md` L29.
- Where: `src/lib/community/moderation-queue.ts` (reads `content_report` + `moderation_action` only). Add a third source: live published rows whose `screen_verdict = 'flag'` and no `moderation_action` yet, grouped like reports.
- Fix shape: one UNION leg per published table (character/chat/persona/image) or a synthetic "system report" row. EXPLAIN it (`npm run db:explain`) — `screen_verdict` has no index.
- Verify: `npm run test:moderation-queue`; add "a flagged publish appears in the queue with zero reports".

**10 · O4 — Reply-To on receipts**
- Problem: Receipt and deletion emails tell the user to 'reply to this email' to request a refund. The sender has no Reply-To header and `EMAIL_FROM` is a no-reply address, so the replies are silently lost. The refund-on-request promise in the account-deletion flow depends on an inbox nobody receives.
- Doc: `operations/operator-backlog.md`; `BACKLOG.md` #15.
- Where: `src/lib/email/send.ts:41 sendEmail` — add `replyTo` from `EMAIL_REPLY_TO` (new env: `.env.production.example`, `scripts/check-env.mjs` pairing rule with `EMAIL_FROM`, `deployment.md` §8). Templates already say "reply to this email" (`templates.ts:521,561`).
- Verify: `npm run check:env`, `npm run email:preview`; CHAR_FAKE_EMAIL_LOG shows the header.

**11 · L10 — the paperwork pages**
- Problem: The site has a `/terms` page and nothing else. There is no privacy notice (owed at first signup under GDPR Art. 13 and by the PostHog replay disclosure), no contact page, no DMCA agent page and no 2257 statement. Stripe's survival plan lists privacy policy and contact details among what the processor reviews; a signup flow that collects a birthdate with no privacy notice is a regulator complaint waiting for its first user.
- Doc: legal plan S10; action plan T2-4; `stripe-survival-plan.md` L121-123.
- Where: `src/app/(public)/{privacy,contact,dmca,2257}/page.tsx` via `PublicShell`, mirroring `src/app/terms`; `PRIVACY_PATH` etc. in `app-urls.ts`; links in `app-footer.tsx` and the consent gate. The text is the owner's half (counsel consult in T2-4); ship the pages with the current draft rather than wait.
- Verify: `npm run test:visual-crawl-guard` (four new pages need crawl rows), `test:community-urls`.

#### P1

**12 · M1 — reserve the extraction/summary cost**
- Problem: Before a chat turn we reserve the estimated price of prompt + completion. Memory extraction and summarisation run after the turn and debit the wallet without any reservation. A wallet holding exactly one turn's price is driven negative by the extraction debit, so the 'prepaid, never negative' invariant the billing docs state is false on long chats.
- Doc: `architecture/memory-pipeline.md` L326/L741; `architecture/billing-reserve-and-reasoning.md`.
- Where: `src/lib/billing/chat-billing.ts:74-130 reserveTurn` — add an extraction/summary leg to the hold when the turn will trigger either (`memory-maintenance.ts` knows the cadence); release the unused part at settle like the completion leg. Debit sites: `memory/chat-summarisation.ts:249` and the extraction equivalent currently `debitWallet` fire-and-forget.
- Verify: `npm run test:billing:reserve`, `test:billing:wallet`, `test:memory`; add "wallet at exactly the turn price cannot go negative after extraction".

**13 · M9 — pin the summariser model**
- Problem: Summaries of long chats are generated by the same model that serves the chat turn, which is the most expensive model in the catalog for a compression task. `summaryModelId` exists in the catalog schema and ships unset. Pinning it blindly is unsafe because the summariser has no minimum input-window clamp, so a cheap model with a small context would truncate.
- Doc: `llm-prompt-flow-audit-and-optimization.md` §4.1; sessions S9; memory `summary-model-pin-s1`.
- Where: build the input-window min-clamp first (`src/lib/memory/chat-summarisation.ts:230-232` "not built here"), then set `summaryModelId` in `data/char-models.yaml:10` beside `extractionModelId`; collapse `settings.summaryModel` (`settings-schema.ts:162`) into it.
- Verify: `npm run test:memory`, `test:summariser-hang`; `npm run prompt:ab` on the summariser prompt (bars in CLAUDE.md).

**14 · O6 — backups beyond a nightly dump**
- Problem: Production backups are a single nightly dump kept on the same host. There is no point-in-time recovery and no off-site copy for prod (staging has restic configured, prod does not). A disk failure or a bad migration after 03:30 loses up to a day of wallet ledger.
- Doc: `operations/backups.md` RPO section.
- Where: `RESTIC_REPOSITORY/PASSWORD` into `.env.production.enc`; hourly dump or `wal-g`/`pgbackrest` sidecar in `docker-compose.prod.yml`; `deployment.md` §0.
- Verify: `scripts/stack.sh` restore into scratch (memory `backup-restore`).

**15 · S3 — stop returning raw session tokens**
- Problem: The sessions list on the account page is fed by an API that returns each session's raw token, the same value the auth cookie carries. Any XSS on the settings page, or a browser extension reading responses, obtains every active device's credential. The page only needs an opaque id to display and revoke.
- Doc: `testing/visual-program-report.md` (owner security decision).
- Where: `src/lib/auth/sessions.ts:25` — return `id` only (or a hash prefix for display); `src/app/api/account/sessions/route.ts` revoke-by-`id` server-side; `src/app/(app)/settings/account/account-form.tsx` consumes `AccountSession` from `lib/validators.ts` (one wire shape, rule 11).
- Verify: `npm run test:account-sessions`; add "response body contains no `token` field".

**16 · S2 — SSRF resolve-then-pin**
- Problem: `safeFetch` resolves a hostname, checks the IP is public, then calls `fetch`, which resolves the name again. A DNS server the attacker controls can answer public on the first lookup and `169.254.169.254` or `127.0.0.1` on the second. Import-by-URL and both BYOK base-URL paths use this guard, so a user can still reach internal services with a rebinding resolver.
- Doc: `roadmap/engineering/ssrf-request-filtering-agent-migration.md` (both shapes); `architecture/auth.md` §12.10; `src/lib/ssrf.ts:17-20`.
- Where: `src/lib/ssrf.ts safeFetch` — resolve once, then fetch the vetted IP with an undici `Agent({ connect: { lookup } })` that returns the pinned address and sets `servername`/Host to the original name. Same dispatcher for BYOK calls at `inference/provider.ts:217,913` (`assertByokUrl` site).
- Verify: `npx vitest run src/lib/ssrf.test.ts`; add "a resolver that flips public→private between lookups is still refused".

**17 · D1 — erase `studio_turn` + `character_card_label`**
- Problem: Account erasure deletes chats and messages after 30 days but leaves `studio_turn` (every image prompt the user typed in the studio) and `character_card_label` in place. The erasure module's own table comment says 'OPEN'. Conversation-grade text outlives the deletion promise the privacy posture makes.
- Doc: `architecture/auth.md` §4.4b L150-190; `src/lib/auth/account-erasure.ts:125` ("OPEN").
- Where: `account-erasure.ts` table list — add both (and `studio_session` if the owner decides the studio history is conversation-grade). Also `scripts/lib/test-cleanup.mjs` (the ONE delete list).
- Verify: `npm run test:account-erasure`, `npm run test:db-residue`; add "no `studio_turn` row survives the sweep".

**18 · M11 — second OpenRouter credential**
- Problem: Both encrypted catalogs list a single OpenRouter credential. If that key is revoked, rate-limited at the account level or its balance hits zero, every managed chat model is down at once; the failover ordering exists but has nothing to fail over to.
- Doc: `operations/margin-integrity-remaining-work.md` A-1/A-2; `operations/provider-selection.md`.
- Where: `data/char-models.{staging,production}.enc.yaml:2` credentials — add `or-secondary` (example already shows the shape at `:34`); confirm the catalog's failover order consumes it.
- Verify: `npm run check:catalog`, `npm run test:catalog-hosts`; `test:billing:routing` for the failover path.

**19 · O3 — fix the integrity cron**
- Problem: The deployment doc's nightly cron runs `billing:integrity` (wallet balance == ledger sum) via `docker compose exec -T app`. The compose service is named `char`, so the command fails every night with 'no such service' and the drift check the billing docs rely on has never executed in production.
- Doc: `operations/deployment.md:735`; `operations/margin-integrity-remaining-work.md` C8.
- Where: the doc line (`exec -T app` → `exec -T char`, service name per `docker-compose.prod.yml:76`) AND the live crontab on the prod host.
- Verify: on the host, `docker compose -f docker-compose.prod.yml exec -T char npm run billing:integrity` exits 0.

**20 · M6 / M7 — image COGS truth**
- Problem: The Runpod image rows declare 4 600 µUSD cost per image; the provider-options doc measured 6 400 all-in. Sell price is derived from declared cost, so real margin is about 2.2× instead of the 3× house rule, and the realized-margin sweep cannot see it because it also reads the declared figure. There is no image price feed, so the number never corrects itself.
- Doc: `operations/image-provider-options.md` (6 400 measured); `BACKLOG.md` #7; `operations/billing-open-gaps.md` P1.
- Where: `data/image-models.yaml` + both `data/image-models.{staging,production}.enc.yaml` (`npm run catalog:edit`) — Runpod rows `costMicroPerImage: 4600 → 6400`; then `npm run image-catalog:seed --force` per env. Feed: extend `scripts/catalog-reprice.ts` with an image branch, or add `measuredAt` to `image-catalog.ts` rows + a `check:catalog` staleness warning.
- Verify: `npm run check:catalog`, `npm run test:billing:margin`; `realized-margin-watch` should now show image margin ≥ `MARGIN_TARGET`.

**21 · M13 — the deleted margin alert**
- Problem: The billing-reserve architecture doc describes a daily `margin-watch` sweep that fires a `catalog-margin-risk` alert when an upstream price rises above a pinned sell price. That module was deleted on 2026-08-17. An operator reading the doc believes a reprice is caught within a day; today nothing watches upstream prices at all.
- Doc: `architecture/billing-reserve-and-reasoning.md` L229-242 (also `price-drift.md` snippet, `ai-spend-tracking.md` invariants).
- Where: docs only, today — rewrite to the three guards that exist (`char-catalog.ts:1178 assertPriceCoversDeclaredCosts`, per-debit `negative-margin`, `realized-margin-watch.ts`). Separately decide whether an upstream-price sweep comes back (`catalog-reprice.ts` is the natural home).
- Verify: `grep -rn 'margin-watch\|CHAR_MARGIN_WATCH' docs` → only historical/archive hits.

**22 · M2 — read the image credential before reserving**
- Problem: Image generation acquires a concurrency slot and places a wallet hold, then reads the provider credential. If the credential is missing or revoked, every request first reserves money and occupies a slot, then fails and releases both, and the user sees a generic failure instead of 'provider not configured'. A dead key becomes reserve/release churn across the whole user base.
- Doc: image-flows S12.
- Where: `src/lib/images/generate.ts` — move `imageCredentialKey(model)` (`:455`) above `acquireImageSlot()` (`:398`) and `reserveForTurn` (`:415`); a missing key becomes a 503 `provider_unconfigured` before any hold.
- Verify: `npm run test:images` (never in parallel with `test:studio`/`test:creator-build`); add "unconfigured credential writes zero wallet rows".

**23 · M3 — reaper respects the lease**
- Problem: The studio queue reaper fails any `queued` turn older than the cutoff with `payment_timeout`. It ignores `leased_until`, so a turn that a runner has leased and is actively deriving can be marked failed underneath it; the user is told payment timed out while their turn is mid-flight.
- Doc: image-flows ST-F10.
- Where: `src/lib/studio/queue.ts:293-300` — add `AND (leased_until IS NULL OR leased_until < now) AND (next_attempt_at IS NULL OR next_attempt_at < cutoff)` to `expireStaleStudioTurns`.
- Verify: `npm run test:studio` (`scripts/studio-tests.ts:1367` already calls the reaper); add "a leased turn older than the cutoff is NOT reaped".

**24 · D7 — `setSessionVisualOverride` inside the lock**
- Problem: The studio session's visual override (the pinned look) is read-modified-written outside the advisory-locked transaction that guards the rest of the turn. With the queue runner and a live send touching the same session, one writer can overwrite the other's override and the character's look silently reverts.
- Doc: image-flows ST-F8.
- Where: `src/lib/studio/turns.ts:333` — move the write into the `withChatTx` block at `:632` (or pass the tx).
- Verify: `npm run test:studio`; add a two-writer race test on the override.

**25 · D2 — schedule `pruneEntityViews`**
- Problem: `entity_view` holds one row per viewer per entity per 24-hour window so views are counted once. The prune function that removes rows past the window was written but is never called from the retention loop. The table grows without bound and the view-count queries slow with it.
- Doc: `architecture/community.md` L393; `src/lib/community/views.ts:170-172`.
- Where: `src/instrumentation-node.ts` — one more tick in the existing retention loop (pattern at `:727-752`), or fold into the daily prune at `:370`.
- Verify: `npm run test:community-favorites`; add a unit that the tick deletes rows older than the window.

**26 · L4 — admin access log**
- Problem: An admin can read and export a user's private chats. The only trace is a `console.info` line in the server log. There is no durable record of which admin read which user's data and when, which the legal plan and GDPR accountability both require.
- Doc: legal plan S4 (L559); action plan T1-5.
- Where: new `admin_access_log` table (migration 0097+); write from `api/admin/users/[id]/chats/export/route.ts:71` (replace `console.info`) and any admin private-read route; surface in `admin/moderation/audit/`.
- Verify: `npm run test:route-guard`; add "export writes exactly one row with admin id + target user".

**27 · L14 — real-likeness refuse stays refuse**
- Problem: The image screen's `refuse` verdict is downgraded to `flag` and the image is delivered unless the judge also set `minor`. A real-likeness refusal (a recognisable real person) is therefore delivered; the content-policy reference says it must be refused.
- Doc: legal plan S16; action plan T3-4; `content-policy-legal-reference.md` §7.12.
- Where: `src/lib/images/deliver.ts:137-140` — keep `refuse` when the judge's axis is `likeness` (add the axis to the screen schema in `prompts/tasks.ts` `image_screen`), not only `minor`.
- Verify: `npm run test:images`; add a mocked `{verdict:"refuse", likeness:true}` → not delivered.

**28 · L6 — fold the retention/posture corrections**
- Problem: Nineteen lines across the operations and architecture docs still state a 90-day preservation duty, 12-month retention figures and that the image screen 'defaults OFF'. The verified figures are one year and 'mandatory, no default'. An operator following the runbooks today acts on the wrong retention and the wrong safety posture.
- Doc: legal plan S6 (L619); action plan T1-9.
- Where: `operations/moderation-runbook.md:60,78`, `operations/content-policy-legal-reference.md:167,255,265`, `operations/legal-risk-and-content-compliance.md:45,476`, `architecture/prompts.md` L508, `architecture/llm-tasks-and-flows.md` L212/L563 — "90 days" → 1 year; "defaults OFF" → mandatory (`moderation-config.ts`).
- Verify: `grep -rnE '90 days|12 months|default(s)? OFF' docs/operations docs/architecture docs/features docs/README.md` → 0 outside the action plan.

**29 · S4 — imported-chat markdown hardening**
- Problem: Imported chat transcripts are rendered as markdown with `img` allowed and `className` allowed on every element. A crafted import can embed `<img src>` pointing at an attacker host, leaking the reader's IP and user agent on open, and arbitrary classes can restyle the room.
- Doc: `architecture/chat-import-export.md` L289-291.
- Where: `src/components/chat/message-content.tsx:16-22` sanitize schema — drop `img` (or proxy through `/img`), drop `className` from `*`.
- Verify: `npm run test:chat-import`; add a fixture with `<img src=//evil>` that renders no `img`.

**30 · M4 — late portrait COGS into the build debit**
- Problem: When a creator portrait is delivered late (the provider missed its deadline and the durable sweep finished it), the render's cost is never written against the build's charge. Cold-start builds, exactly the expensive ones, show as cheaper than they were in the margin analytics.
- Doc: image-flows C-M7.
- Where: `src/lib/characters/creator-build.ts:3356-3360 attachDeliveredBuildPortrait` — write the delivered render's COGS as a `usage_event` against the build's charge (the batch path at `:2937` shows the row shape).
- Verify: `npm run test:creator-build`; add "late-delivered portrait appears in the build's COGS sum".

**31 · M8 — near-twin: decide, then flip or fix copy**
- Problem: The creator deal can produce near-duplicate character suggestions. The dedupe that drops them is behind a flag set to `false`, so a user can be billed for two builds of the same character, while the UI footnote still promises duplicates are dropped.
- Doc: `operations/creator-near-twin-dedupe-2026-08-18.md`.
- Where: `src/lib/characters/creator-deal.ts:161 NEAR_TWIN_DROP_ENABLED` — set `true`, OR remove the footnote promise in the deal UI copy.
- Verify: `npm run test:creator-suggest`, `test:creator-store`.

**32 · M12 — provider-cost reconciliation**
- Problem: What we pay providers is not reconciled against what we recorded charging. Platform-paid calls (screens, extraction, the prompt playground) that fail to write a usage row are invisible, so the admin margin dashboard overstates profit. Roughly $34 of unrecorded spend was found on the dev account alone.
- Doc: `roadmap/engineering/provider-cost-reconciliation.md` §2–§3 (fetchers, query, admin table, threshold).
- Where: new `scripts/provider-bill-snapshot.ts` (OpenRouter `/api/v1/key`, Runpod billing, Venice/Novita balance delta) → `provider_snapshot` table (already used for Stripe/NOWPayments in `provider-snapshots.ts`); move the platform-paid predicate from `platform-cogs-watch.ts:41-46` into `margin-sql.ts`; one card on `/admin/analytics`.
- Verify: `npm run test:billing:margin`; `check:env` rules for the usage-fetch keys.

**33 · D4 — soft-delete characters by default**
- Problem: Deleting a character hard-deletes its lineage and cards. The owner's stated expectation is a soft delete that keeps revisions and lets existing chats keep rendering their pinned card. The tombstone path exists but is only used when the user chooses to keep the chats.
- Doc: `features/character-editing.md`; memory `character-delete-soft-delete-expectation`.
- Where: `src/lib/characters/characters.ts:723 deleteCharacterCard` → `tombstoneLineage` (already exists for the `deleteChats:false` branch; `deleted_at` on `character.ts:106`); all list reads already filter `deleted_at`.
- Verify: `npm run test:character-store`, `test:character-edit`, `test:chat-store`; add "deleted character's chats still open and render the pinned card".

**34 · D5 / D6 — reroll + re-import data loss**
- Problem: Two user-visible data losses. Rerolling a character's story rewrites `scenario` but leaves `firstMessage` describing the old story. Re-importing a card exported from Char drops the `desire` and `identity` extensions because the sanitizer keeps only scalar extensions, so kinks and identity data vanish on a round trip; the public character page also never shows the desire block.
- Doc: `architecture/llm-tasks-and-flows.md` L593; `architecture/prompts.md` L122-124.
- Where: `creator-build.ts:1276-1278` — story reroll also regenerates/clears `firstMessage`; `characters/card-sanitizer.ts:140` — whitelist object extensions `desire`, `identity` (schema them with zod, rule 4); `(public)/c/[id]/[[...slug]]/page.tsx` mount `DesireChips`.
- Verify: `npm run test:creator-build`, `test:card-sanitizer`, `test:characters-native`.

**35 · O9 / O10 — suites that lie**
- Problem: Several suites corrupt shared state or crash in ways that hide failures: two billing suites flip the admin `managedInferenceEnabled` flag without restoring it, the 2FA suite reads the newest OTP globally so a concurrent run passes with another run's code, the prompt-runner suite crashes uncaught when Postgres is down, and the vector suite SIGABRTs on macOS. A green or red result from these does not mean what it says.
- Doc: `operations/test-db-hygiene.md`; sessions S2/S10a/S10b.
- Where: `scripts/billing-e2e-audit.mjs:122,399`, `scripts/billing-nightly-seed.mjs:111` — snapshot/restore `managedInferenceEnabled` with the `PRIOR_ADMIN` idiom from `memory-cogate-e2e.mjs:100-121`; `scripts/two-factor-tests.mjs:241` scope the OTP read to the run user; `scripts/runner-tests.ts:335` wrap `seedPromptsIfAbsent()`; `scripts/vector-tests.ts` replace `process.exit` on darwin.
- Verify: `npm run ci:local`; `npm run test:db-residue` last.

### 1.1 Security and isolation

| # | Item | Evidence |
|---|------|----------|
| S1 | ✅ 2026-10-08 **Community forks, remixes and Discover clones are never marked imported** → a user-published card's `system_prompt` / `post_history_instructions` take the operator prompt slot (trusted-card treatment). The 2026-06 mitigation ("Discover is admin-vetted") lapsed when 5a/5b user publishing shipped. | Only `src/lib/characters/import.ts:212` calls `markImported`. `community/forks.ts:173`, `community/remix.ts:191`, `characters/public-library.ts:230` call `addPointer(…, "public")` and never mark. Trust read is `isImported()` only (`api/chats/[id]/messages/route.ts:146`, `api/tokens/context/route.ts:109`). Doc: `storage-guarantees.md` L132. |
| S2 | **SSRF DNS-rebinding TOCTOU** (resolve-then-pin) on import-by-URL AND both BYOK paths. | `src/lib/ssrf.ts:17-20` "deferred as heavier"; no undici dispatcher / `lookup` pin; `request-filtering-agent`, `ipaddr.js` absent from package.json. Docs: `ssrf-request-filtering-agent-migration.md` (proposed), `auth.md` §12.10, `BACKLOG.md` #6, fragility audit #27 `- [ ]`. |
| S3 | **`GET /api/account/sessions` returns the raw session token** to the browser. | `src/lib/auth/sessions.ts:25` `token: session.token`. Doc: `visual-program-report.md` (owner security decision pending: opaque ids + server-side revoke). |
| S4 | **Imported-chat markdown renders `<img src>` to attacker URLs** and allows `className` on `*` (reader-IP / tracking-pixel leak). | `src/components/chat/message-content.tsx:16-22`. Doc: `chat-import-export.md` L289 (acknowledged residual). |
| S5 | **Public surface is not SFW for anonymous visitors**: `/t/nsfw` resolves; OG prints raw tags; `explicit` never in a `WHERE` for logged-out viewers. | `t/[tag]/page.tsx:89-99` `resolveTag` uses `tagKey`, never `isBrowsableTag` (`tags.ts:44` exists, unused there); `og.ts:165` prints `character.tags.slice(0,2)`; no viewer predicate in `gallery.ts`, `published-images.ts`, `published-catalog.ts`. Docs: `stripe-survival-plan.md` #7/#8, `legal-compliance-action-plan.md` T2-1, `content-policy-legal-reference.md` §7.13. |
| S6 | **Flagged screen verdicts never reach the moderation queue.** Both docs promise "flag lands in the slice-7 queue via the stored verdict". | `src/lib/community/moderation-queue.ts` reads only `content_report` + `moderation_action`; zero `screen_verdict` reads. Only admin read of the verdict is `api/admin/prompts/images/route.ts` (a picker). Docs: `publish-screen.md` L29/L166, `community.md` L29. |
| S7 | `cast/(index)/layout.tsx` hand-rolls `getSession()` + `redirect("/login")` instead of `requireUserId()`. | Verbatim in that file. Doc: `cast-page-ux-audit-2026-09-16.md` triage. |
| S8 | No lexical minor-marker guard on the typed chat/avatar image prompt before the paid render + screen. | No `detectMinorMarker` in `images/generate.ts` / `api/images/route.ts`. Doc: `image-flows-audit-2026-09.md` CH-A3. |
| S9 | Handle claim has no rate limit (set-once at DB; low risk). | `api/community/handle/route.ts:28` ponytail. |
| S10 | Avatar apply route has no rate limit. | `api/images/[id]/avatar/route.ts` has no `checkRateLimit`. Doc: image-flows AV-L4. |
| S11 | Client sends `hint_tag` / `prompt_format` as "trusted". | `image-studio.tsx:177-184`. Doc: image-flows AV-L2. |
| S12 | `useLocalStorage<number|boolean>` with no `safeParse` (rule 4). | `chat-image-mode.tsx:250-253`. Doc: image-flows CH-L4. |
| S13 | `BodySchema` local to `api/images/route.ts:44`; `ImageSubject` hand-typed in `use-image-generation.ts:31` (rule 11). | Doc: image-flows CH-L6. |
| S14 | Two `.json() as` casts remain (doc says "one left"). | `memory-backfill-panel.tsx:48,78`, `token-count.tsx:52`. Doc: `BACKLOG.md` #15. |
| S15 | `check-env.mjs` only recognises `sk_` Stripe prefixes — an `rk_live_` restricted key would be mis-classified as non-live. Fix alongside the B3 `rk_` rotation. | `scripts/check-env.mjs:168,182`. |

### 1.2 Money and billing

| # | Item | Evidence |
|---|------|----------|
| M1 | **Extraction/summary debits are never reserved**; a near-zero wallet can go negative on the extraction debit. | `src/lib/billing/chat-billing.ts:74-130` `reserveTurn` sizes the hold from prompt+completion only. Docs: `memory-pipeline.md` L326/L741, `billing-reserve-and-reasoning.md`. |
| M2 | **Image credential read after slot + reservation** → dead key churns reserve/release and lands in the wrong error class on every request. | `images/generate.ts:398 acquireImageSlot`, `:415 reserveForTurn`, `:455 imageCredentialKey`. Doc: image-flows S12. |
| M3 | **Studio reaper ignores the lease** — can `payment_timeout` a turn a runner is mid-deriving. | `src/lib/studio/queue.ts:293-300` `WHERE status='queued' AND created_at < cutoff`, no `leased_until`/`next_attempt_at` term. Doc: image-flows ST-F10. |
| M4 | Late-delivered creator portrait COGS never enters the build debit — margin analytics under-report cold-start builds. | `creator-build.ts:3356-3360` docstring; `attachDeliveredBuildPortrait` writes no cost. Doc: image-flows C-M7. |
| M5 | Build stages write no `llm_task_run` row; only rerolls go through `runTask`. Blueprint/profile/opening are undebuggable through the run-row practice. | `creator-build.ts:2605-2627` (rerolls only). Doc: `creator-flow-flaws-2026-09.md` §5.5. |
| M6 | **Runpod image rows under-declare COGS** (4 600 µ in example + both enc catalogs vs 6 400 measured all-in) → real margin ≈2.2×, below the 3× rule, invisible to the realized sweep. | `data/image-models*.yaml` `costMicroPerImage: 4600`. Doc: `image-provider-options.md`. |
| M7 | **No image-COGS price feed** at all; P1 image prices are a frozen measurement with no re-measure reminder. | `scripts/catalog-reprice.ts` has zero `image` hits; no `measuredAt` in `image-catalog.ts`. Docs: `BACKLOG.md` #7, `billing-open-gaps.md` P1. |
| M8 | **Near-twin dedupe disabled**; users can be billed for true duplicates; footnote copy still promises the drop. Owner decision pending. | `creator-deal.ts:161` `NEAR_TWIN_DROP_ENABLED = false`. Doc: `creator-near-twin-dedupe-2026-08-18.md`. |
| M9 | **Summariser still runs on the chat model** (`summaryModelId` unpinned) — COGS leak on every long chat. The input-window min-clamp the pin needs is also unbuilt, and `settings.summaryModel` admin override is not collapsed into it. | `data/char-models.yaml:10` has only `extractionModelId`; `chat-summarisation.ts:230-232` "not built here"; `settings-schema.ts:162`. Docs: `llm-prompt-flow-audit…` §4.1, sessions S9, `llm-tasks-and-flows.md` L42. |
| M10 | Fee-aware margin number: no Stripe-fee term near `MARGIN_WARN`; refunds not netted from the revenue leg. | `billing/margin-policy.ts` (no fee constant); `margin-sql.ts:77-79` `revenueMicroSql` sums debits only; `realized-margin-watch.ts:17`. Docs: `billing-open-gaps.md` O2/C6/C9, `price-drift.md` G10. |
| M11 | **Single OpenRouter credential, no failover** in both encrypted char catalogs; example still carries a stale `or-secondary`. | `data/char-models.{staging,production}.enc.yaml:2` only `or-primary`; example `:34`. Docs: `margin-integrity-remaining-work.md` A-1/A-2, `provider-selection.md`. |
| M12 | **Provider-cost reconciliation** (billed − recorded, daily fetchers, admin table, anomaly threshold, platform-paid predicate moved into `margin-sql.ts`) — proposed, nothing built. ≈$34 of unrecorded dev spend already. | No fetchers in `src/`/`scripts/` beyond `novita-preflight.mjs` balance; predicate only in `platform-cogs-watch.ts:41-46`. Doc: `provider-cost-reconciliation.md`. |
| M13 | **`billing-reserve-and-reasoning.md` L229-242 describes a live daily `margin-watch.ts` upstream-reprice alert (`catalog-margin-risk`, `CHAR_MARGIN_WATCH_INTERVAL_MS`) that was deleted** in `f3613d103` (2026-08-17). Operators reading the doc believe an alert exists. What remains: write-time `assertPriceCoversDeclaredCosts` (`char-catalog.ts:1178`), per-debit `negative-margin`, `realized-margin-watch.ts`. Also stale in `price-drift.md` (snippet requires `dist/lib/billing/margin-watch`) and `ai-spend-tracking.md`. | Zero hits for `margin-watch`/`CHAR_MARGIN_WATCH` in `src/`, `scripts/`, env examples. |
| M14 | Image margin ignores screen COGS (accepted). | `realized-margin-watch.ts` has no `usage_event` leg. Doc: margin-integrity C7. |
| M15 | Refunded build re-reserves the FULL hold for a portrait-only retry. | `creator-build.ts` `retryBuildSection` ~:2575. Doc: image-flows C-L4. |
| M16 | Sweep `--apply` runs `runDueCreatorBuilds` + `sweepImageRenderTasks` in a second process (can exceed `CHAR_IMAGE_MAX_CONCURRENT`); sweep settles a stale `held` charge if it retries such a row. | `creator-cast-sweep.ts:221-222`; no `held` handling (only `user_paid_build` skip `:188/:265`). Doc: cast audit triage. |
| M17 | `availableProviders(user)` steering policy + per-rail fee accounting — unbuilt. | No `availableProviders|railFee|providerFee` in `src/lib/billing`. Doc: `billing-reserve-and-reasoning.md` L558. |
| M18 | Stripe `refunds.create` at account deletion still manual (slice 1 by design; slice 2 unscoped). | Only call site is the EFW handler `billing/stripe.ts:750`; `account-cleanup.ts:64-80` records `refundRequested`. Docs: `billing-open-gaps.md` B4, `auth.md` §4.4b. |
| M19 | ~~`signup_grant` flat welcome credit~~ **SHIPPED 2026-10-14** (flat $1.00 / 14 d / $200 budget, once per verified onboarded person; `promotions.md` §5.6). Still open: milestone checklist, first-chat credit. | `src/lib/billing/promo/signup-grant.ts`, migration 0102; suite `test:billing:promo`. |
| M20 | Deal "est." understates charge ≈2× on the pinned host (ops: `provider:survey`). | UNVER. Doc: cast audit. |
| M21 | `char-screen` 1.00× margin and `char-concept` glm pricing decisions; `default-model-migration-question.md` "superseded model" alias — no `superseded|successor|aliasOf` in `src/lib/inference/`; premise stale (enc catalogs now `defaultModelId: char-mimo-pro`). | Owner decisions, code absent. |

### 1.3 Data integrity and retention

| # | Item | Evidence |
|---|------|----------|
| D1 | **`studio_turn` prompts and `character_card_label` survive account erasure** — conversation-grade text outliving the 30-day promise. | `src/lib/auth/account-erasure.ts:125` literally `"OPEN — holds user-typed image prompts"`; `character_card_label` absent from the delete list. Doc: `auth.md` §4.4b L150-190. Open policy question beside it: do characters/personas/lorebooks expire on deletion (`:116-122`). |
| D2 | **`pruneEntityViews` has zero callers** — `entity_view` dedupe rows grow forever. | Defined `community/views.ts:172`; no other reference in `src`/`scripts`. Docs: `community.md` L393, `community-favorites-and-views.md`, `BACKLOG.md` #15. |
| D3 | No retention/pruning for `analytics_event` (owner-deferred 2026-08-25). | No `DELETE FROM analytics_event` outside test cleanup. Doc: `behavior-tracking.md`. |
| D4 | **Character delete is a hard delete by default**; owner wants soft delete propagating to revisions/chats. | `characters.ts:723` `deleteCharacterCard` → `deleteLineage`; `tombstoneLineage`/`deleted_at` only on the `deleteChats:false` branch. Doc: `character-editing.md`. |
| D5 | Story reroll rewrites `scenario` only; `firstMessage` goes stale. | `creator-build.ts:1276-1278`. Doc: `llm-tasks-and-flows.md` L593. |
| D6 | Card re-import drops `desire`/`identity` extensions (sanitizer keeps scalar extensions only); public `/c/[id]` doesn't render the desire block. | `card-sanitizer.ts:140`; `DesireChips` not imported by `(public)/c/[id]/[[...slug]]/page.tsx`. Doc: `prompts.md` L122-124. |
| D7 | `setSessionVisualOverride` RMW runs outside the `withChatTx` lock (queue runner + live send can drop an override). | `studio/turns.ts:333` (derive step) vs `:632` (tx). Doc: image-flows ST-F8. |
| D8 | `commitExtraction`'s entity write runs on a pooled connection, not the locked `tx` (pool-starvation only). | `chats.ts:1298-1303`; `applyExtraction` (`chat-memory-entities.ts:428`) takes no tx. Doc: `storage-guarantees.md` L301-307. |
| D9 | Studio `history` can exceed the 50k task cap before the R18 clamp (long pastes brick a session). | `turns.ts:434-442` `formatHistory` no per-line clamp; `tasks.ts:1256` `history: max(50_000)`. Doc: image-flows ST-F6. |
| D10 | Avatar disk read-fallback + `user-paths.ts` + `avatars:backfill` still shipped three months past "rollout only". | `character-store.ts:54,85-88` `fs.readFile(AVATAR_DIR…)`, `personas.ts:341`, `package.json:92`. Doc: `data-storage.md` L10/L100/L191. |
| D11 | Realized seed discarded on Runpod (`-1` drawn locally, never returned/stored). | `providers/runpod.ts:180`; `store.ts:26`; `generate.ts:453`. Doc: image-flows S11. Also: oversize frozen seed > `SEED_MAX` on runpod untested. |
| D12 | Batch path renders on the fallback model but never re-freezes `portrait_model_id`. | `creator-build.ts:2864-2871` `resolvePortraitModel` returns the pick, no write. Doc: cast audit. |
| D13 | `updateBuildLook` is a plain UPDATE of free-text ≤300 into `portraitPrompt` (accepted DESIGN-DEVIATION). | `creator-build.ts:2807-2818`. Doc: image-flows C-M8. |
| D14 | Schema-rejected creator row writes `served_host = NULL` on the abort path (re-check with one real reject; the no-object path passes it). | `creator-build.ts:942` vs `:970`. Doc: `creator-build-together-host-2026-10-01.md`. |
| D15 | `chat_started_count` has no per-visitor dedupe (gameable "Most chatted"); gallery/highlights aggregates scale platform-wide (no `split_part` functional index). | `views.ts:8` dedupe is `entity_view` only; `grep split_part migrations` → 0. Docs: `character-gallery.md`, `character-publishing.md`. |
| D16 | `blueprint.lore_seeds` accepted but never read. | `creator-schema.ts:710` only. Doc: `llm-tasks-and-flows.md` L592. |
| D17 | `summaryPersona` not threaded into the combined extractor. | `entity-extraction/index.ts:304-311` "deferred". Doc: `prompts.md` L190-196. |
| D18 | `memoryExtractionEveryNTurns` counts messages so `2` is a no-op; Concern 2 heuristic gate (skip no-proper-noun/short turns) unbuilt; `CONTINUE_NUDGE` outside `estimatedTokens`. | `memory-maintenance.ts:40-43`; 0 hits in `entity-extraction/`; `messages/route.ts:353-359`. Doc: `memory-pipeline.md` L89-107, L199, L694-702. |
| D19 | `memoryCombinedPass` ships OFF pending a live A/B nobody recorded. | `settings-schema.ts:184` `.default(false)`. Docs: `memory.md`, `memory-cost-and-combined-pass.md`. |
| D20 | `readDoc<T>` still schema-less in two callers (residual of Gap 3). | `char-catalog.ts:608`, `image-catalog.ts:360`. Doc: `storage-guarantees.md`. |
| D21 | `render-tasks.ts` row mapping via `as unknown as Record` + `String()`; no prompt cap in the image seam (only the route's `.max(4_000)`). | `render-tasks.ts:244-250`; `generate.ts`. Doc: image-flows S14/S15. |
| D22 | `importCharacterBook` is best-effort `try/catch` (unlike the fail-closed trust mark); `persona.lorebook` is a free-text ref. | `characters/import.ts:225`; `schema/persona.ts:28`. Noted from `lorebooks.md` pass. |

### 1.4 Legal / compliance — code halves (all absent)

Source plans: `operations/legal-compliance-action-plan.md` (T1-x/T2-x/T3-x),
`roadmap/engineering/legal-resilience-plan.md` (S1–S16),
`operations/content-policy-legal-reference.md` §7, `operations/moderation-runbook.md`.
Every slice confirmed **not started**; the plan's migration numbers 0092–0096 are
now taken by unrelated migrations — renumber to 0097+ when slices land.

| # | Item | Evidence |
|---|------|----------|
| L1 | ~~**Legal hold**~~ ✅ 2026-10-08 `cf0edb4a7` (`src/lib/community/legal-hold.ts`; admin-ban unification still open) — was: no flag; erasure sweep and `banUser` can destroy evidence the MRA (21 d) / 2258A (1 yr) require. Admin ban still calls `auth.api.banUser` directly, bypassing the §5 cascade. | Zero hits `legal_hold|legalHold|ncmec|preservation` in `src`, `scripts`, `migrations`; `api/admin/users/route.ts:76`. (S1 / T1-1) |
| L2 | **Logged-out `/report` intake + 48 h `due_at` clock** (TAKE IT DOWN, in force since 2026-05-19). Only `withUser` `POST /api/community/reports` exists; queue SLA is sort-only. | No `src/app/report`, `src/app/api/report`, `REPORT_SLA_HOURS`, `nonconsensual_takedown`, `auth/turnstile.ts`; `moderation-queue.ts:86-122`. (S2 / T1-3) |
| L3 | "Refuse ONLY for the listed categories" line not in the screen prompts; screen-decision log (`screen_decision`) absent; card-import `flag` is discarded with no record. | `tasks.ts` seeds; `card-moderation.ts:261` "nothing records it". (S3/S3b / T1-4) |
| L4 | **Admin access log** — private-chat read/export writes no audit row. | `api/admin/users/[id]/chats/export/route.ts:71` `console.info` only; no `admin_access_log`. (S4 / T1-5 / §7.11) |
| L5 | ✅ 2026-10-08 — **AI disclosure** in chat room / `/s/[id]`; `/safety` page (built as `/terms#safety`). (EU AI Act Art. 50 live 2026-08-02; CA SB 243; NY GBL.) | Disclosure only in `consent-gate.tsx`, `auth-form.tsx`, `app-footer.tsx`, `terms`. No `ai-disclosure.tsx`, `src/app/safety`. (S5 / T1-6 / §7.9) |
| L6 | Doc corrections not folded: "90 days", "12 months", "default OFF" still appear in 19 places outside the action plan. | `moderation-runbook.md:60,78`; `content-policy-legal-reference.md:167,255,265`; `legal-risk-and-content-compliance.md:45,476`; `prompts.md` L508; `llm-tasks-and-flows.md` L212/L563. (S6 / T1-9) |
| L7 | **Public = SFW for anonymous** (see S5). No `community/nsfw.ts`, `visibleTo`, `nsfw` column. | (S7 / T2-1) |
| L8 | Keyword deny-list for comments/bios/tags; `MINOR_AGE_MARKERS` not exported. | `comments.ts:19` "Not screened"; markers only in `images/visual-identity.ts`. (S8 / T2-2 / §7.14) |
| L9 | Statement of reasons + appeal route; reporter acknowledgement email. | Zero `appeal|contest` in `removal.ts`/`notifications.ts`/`src/app/api`; no `report_received` template. (S9 / T2-3 / §7.6) |
| L10 | `/privacy`, `/contact`, `/dmca`, `/2257` pages. | Only `src/app/terms` exists; no `PRIVACY_PATH` in `app-urls.ts`. (S10 / T2-4 / §7.8) |
| L11 | PNG XMP/IPTC/C2PA marking of generated images. | Zero `c2pa|XMP|IPTC|withMetadata` under `lib/images`. (S11 / T2-5) |
| L12 | Per-task Langfuse trace clamp (`SCREEN_TASKS`). | `platform.ts:326` `clampIo(text)` single-arg, one global `CHAR_LANGFUSE_IO_CLAMP`. (S12 / T2-6) |
| L13 | Live chat minors screen (`CHAR_CHAT_SCREEN`). | No screen call in `api/chats/[id]/messages/route.ts`. (S13 / T3-1 / §7.10) |
| L14 | Flagged export; age-assurance provider seam (`cf-ipcountry`); **real-likeness `refuse` still downgraded to `flag` and delivered**. | `deliver.ts:137-140`; no `ageVerif|ageAssur` in `src/lib/auth`/onboarding. (S14–S16 / T3-3/T3-4 / §7.7/§7.12) |
| L15 | 90-day tombstone purge. | `instrumentation-node.ts:727-752` prunes raw bodies/traces/erasures only. (T2-7) |
| L16 | ~~Moderation runbook: "preserve 90 days" should be 1 year (REPORT Act); no Cybertip.ca / MRA procedure.~~ ✅ 2026-10-08 `0c8a48228` — `moderation-runbook.md` §3 rewritten (one year US; MRA: Cybertip.ca + police, 21 days → 12 months under C-16 once proclaimed, no tip-off; hold-first step order). The rest of legal plan S6 is still open. | `grep -i cybertip` → 0. |
| L17 | D1 incest category not in `config/moderation-policy.yaml`; D1–D7 owner decisions. | UNVER. |
| L18 | Owner checklist: NCMEC ESP registration, DMCA agent, EU rep, counsel review, adult-processor application, Cloudflare CSAM Scanning Tool, UK/US geo-block, likeness policy. | UNVER (all docs). |
| L19 | ~~**CSAM hash-match / classifier / quarantine on upload paths**~~ ✅ eng 2026-10-08 `e49eef327` — hash match + quarantine on every upload (`src/lib/images/csam-screen.ts`); owner half (PhotoDNA key, not live-fired) open in operator-backlog. **Still open:** an AI classifier for novel/AI-generated material (hash matching cannot see it) and the conditional ClamAV AV scan. | `grep -rliE 'csam|photodna'` → `prompts/moderation-policy.ts`, `community/reports.ts` only. |

### 1.5 Ops and deploy

| # | Item | Evidence |
|---|------|----------|
| O1 | 🔧 eng done 2026-10-08, owner keys OPEN (see §1.0 #3). **`.env.production.enc` cannot pass `check:env`.** 53 keys, names in plaintext; **absent**: `CHAR_R2_*` (all four), `RESTIC_*`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `NOWPAYMENTS_API_KEY`/`_IPN_SECRET`, `CHAR_PROMPT_TEST_API_KEY`, `CHAR_PROMPT_PLATFORM`/`LANGFUSE_*`. R2 is `E()` under `CHAR_ENV=production` (`scripts/check-env.mjs:460-464`) → `deploy.sh` stops at step 2/8. Staging has R2 + restic + pk. | Docs: `margin-integrity-remaining-work.md` §2, `operator-backlog.md`, `billing-open-gaps.md`, `deployment.md`. |
| O2 | ✅ **CLOSED 2026-10-08** (Hetzner Cloud Firewall, `scripts/hetzner-firewall.sh`). ~~**Origin lockdown** (ufw to Cloudflare ranges) — no record of application anywhere; `5.78.204.241` answers directly, bypassing Access/geo-block. Open since 2026-08-07.~~ | `origin-lockdown.md` Status; README ⚠; legal plan A20. Proof curl must run from outside. |
| O3 | **`deployment.md:735` nightly cron uses `exec -T app`; the compose service is `char`** → the documented `billing:integrity` cron silently fails. | `docker-compose.prod.yml:76`. Docs: margin-integrity C8, BACKLOG #13. |
| O4 | **Receipts say "reply to this email" but no Reply-To is set** → refund requests silently dropped (the refund-on-request rule depends on them). | `src/lib/email/send.ts` no `replyTo`; `templates.ts:521,561`; no `EMAIL_REPLY_TO` in `check-env.mjs`/`.env.production.example`. Docs: `operator-backlog.md`, BACKLOG #15. |
| O5 | `.env.production.example:256` ships `CHAR_TRUST_PROXY_HOPS=1` while `deployment.md` says live is 2 (documented trap, example unchanged). ✅ **2026-10-08:** the real prod file already has `2`; the example now ships `2` too (Cloudflare is the only ingress since O2). | |
| O6 | Backups: nightly dump only; no hourly / WAL-PITR path (`pgbackrest`/`wal-g` zero hits); no prod `RESTIC_REPOSITORY`; Hetzner server backups UNVER. | `backups.md`. |
| O7 | Direct `from "ai"` imports in 9 modules with no spend-guard test (O3). | BACKLOG #13. |
| O8 | Prompt playground key absent in prod → activation gate frozen (`check:env` WARN). | `deployment.md`. |
| O9 | Test hygiene: `billing-e2e-audit.mjs:122,399` / `billing-nightly-seed.mjs:111` flip `managedInferenceEnabled` with no snapshot/restore (`PRIOR_ADMIN` idiom only in `memory-cogate-e2e.mjs`); `two-factor-tests.mjs:241` reads the newest OTP globally; `bootServer` duplicated in 28 script files (doc says six). | `test-db-hygiene.md`. |
| O10 | `test:vectors` SIGABRT on darwin (`vector-tests.ts` `process.exit`); `runner-tests.ts:335` hard-crashes when Postgres is down (`seedPromptsIfAbsent()` uncaught); `test:task-live` 3-sample majority bar still flaky. | `llm-audit-execution-sessions.md` S2/S10a/S10b. |
| O11 | Postgres container needs `init: true` (H-25). | `grep "init: true" docker-compose*.yml` → 0. `visual-triage.md`. |
| O12 | Visual gate: touch-viewport baselines not regenerated after the 2026-10-04 fixes (x86 only); no Git LFS (`.gitattributes` absent); `visual.yml` has `workflow_dispatch` but no baseline-update step; no 1-worker green run; `.visual/server/` ~770 MB local. Harness items 8/11/12/13/15/21/23 unchanged. | `visual-program-report.md`, `visual-regression.md`. |
| O13 | `docs/testing/i2-negatives/wire-check.ts` never folded into `eval:images`. | Nothing in `scripts/evals/` references it. |
| O14 | Dashboard/vendor clicks (UNVER): Stripe Dashboard event subscriptions (now caught by `stripe-preflight.mjs` at deploy), descriptor, Radar rules, `rk_` restricted key, IP allowlist, NOWPayments IPN URL + USDC/custody, PKCE return URL, GlitchTip `payment_anomaly` email rule, `DISCORD_BILLING_WEBHOOK_URL` live rule, prove an alert reaches a human, dedicated prod Resend key, Cloudflare purge token / CSAM scanning / owner list, Runpod endpoint levers, Runpod volume `8ahghawy9z` decision, rotate Venice/Novita/Runpod keys, name the $91.66 OpenRouter keys. | `billing-open-gaps.md`, `operator-backlog.md`, `provider-cost-reconciliation.md` §1. |
| O15 | Runpod: Phase 4.1 re-price from real endpoint COGS; 4.3 one paid render per row in prod; §4.4 assert no catalog row bundles a LoRA param (`IMAGE_MODEL_CAPABILITIES` includes `lora`, no assertion); ToS for adult content UNVER. | `runpod-image-generation.md`. |
| O16 | Image-provider follow-ups deferred: Venice edit probe, same checkpoints on Runpod volume, hybrid routing, fal C2PA strip (fal parked). | `image-provider-options.md` §3b/§3e/§4c. |
| O17 | `provider-selection.md`: G8 layers 3–4 (ToS + jurisdiction per pinned host) not audited; usage row with no host when the chunk carried no provider (known). | |

### 1.6 UX defects the audits list as open (spot-confirmed)

| # | Item | Evidence |
|---|------|----------|
| U1 | Sidebar clips Settings at ~900 px (L1). | `nav-images.tsx:160` `[@media(min-height:56rem)]`; `app-nav.tsx` 17 `href:` items. `platform-ux-audit-2026-09-21.md`. |
| U2 | Raw booru tags as public taxonomy (`/t/masterpiece` doorways) and in the library grid; no quality-tag stoplist; no shared TagRow pill. (T1/K1/K2) | No `masterpiece|absurdres|isPromptBoilerplate` in `tags.ts`; `characters/(index)/page.tsx:336` `const tags = c.tags`; `discover-card.tsx:45` owns `CARD_TAGS`. |
| U3 | `/eighteen-plus` shows minor-lockout copy + "Sign out" to logged-out visitors (VT-013). | `eighteen-plus/page.tsx` has no session branch. |
| U4 | Inbox bell never updates in-app (render-time count only, no poll/push); no `replied` notification kind; comment targets have no href. | `app-shell.tsx:58` `countUnread` once; `NOTIFICATION_KINDS` (`community/types.ts:94`); `comments.ts:344`; `notifications.ts:447`. `community-inbox.md`, `community.md` §11.5/§11.6, `app-shell-and-navigation.md` L160. |
| U5 | `chooseAvatar` swallows every 409 (house rule: never swallow a 409). | `use-build-sheet.ts:519`. image-flows C-M4. |
| U6 | First-portrait prompt is still prose + name + trailing framing on booru checkpoints; creator default image model = YAML order; look contract has no anti-default-triad line. (creator-flaws §2.1–2.3) | `creator-build.ts:2463/2479`; `studio/models.ts:21-31` `models[0]`; `tasks.ts:1818`. |
| U7 | `qualityPrefix` ends "mature female" ahead of the subject tag on three catalog rows (dormant Novita rows — resurface on failover); `suggestedAvatarPrompt` still "painterly lighting", no subject tag. | `data/image-models.yaml:137,188,260`; `creator-mock.ts:91`; `image-subject-probe.ts:266` only warns. `prompts.md` L553, sessions S3. |
| U8 | Creator index: "stalled" copy / no `IdeaStatus`; subtitle "an idea is a shelf you can keep growing"; Settings opens on Prompt; nav not consolidated ("Studio" label, no COMMUNITY group). (C1/C2/S1/N1/N2) | `ideas-index.tsx:320,203`; `settings-tabs.tsx:10`; `app-nav.tsx:66`. |
| U9 | Creator schema refinements: no newline/line-structure requirement on `<START>` examples or paragraph-break on `description`; ungendered seed leans female (no spread instruction). | `creator-schema.ts:909-913, :798`; `grep -i spread tasks.ts` → 0. creator-flaws §5.1, §1. |
| U10 | Cast page: no `<title>`/metadata on any `(app)/ideas/**/page.tsx`; `build-stage-strip.tsx` spinner/bar unguarded for reduced motion; no Start-chat funnel `track()`; pre-birth "all N in the Studio" lands on Studio home; clamp expanders on char thresholds; `resolveIdeaRef` runs twice. | `build-stage-strip.tsx:102,127`; `build-portrait-rail.tsx:205/297`; `build-ready-body.tsx:82-88`; `cast/(index)/page.tsx:28`. |
| U11 | Chat image mode: `reset()` drops batches but not `gen.pending`; Esc listener guarded only by `!modelOpen` (no dialog-stack); avatar modal state persists when closed; no "generation still running" notice on close; blank-editor apply via unabortable `fetch(image.url)`; `{ once: true }` abort listeners never removed. | `chat-image-mode.tsx:553-559, 425-428`; `avatar-generation-modal.tsx:200`; `characters/new/character-creator.tsx:179`; `use-studio-thread.ts:42/283`. |
| U12 | Studio popovers (`session-pill`, `studio-settings-pill`, `studio-character-picker`, `studio-finder`) still hand-rolled on `useEscapeToClose` though `ui/popover.tsx` exists; BYOK model hint shows provider id; bare z literals inside the shell's stacking context (`character-sheet.tsx:80,97`, `gallery-panel.tsx:217`, `app-nav.tsx:369,1143`). | Deliberate/owner calls, recorded. |
| U13 | Profile "Reactions received" counts persona reactions only (VT-049); `$0` vs `$0.00` (VT-067); `${searchCount} characters` plural (VT-008); persona form checkbox vs server default (VT-064); ~75 cosmetic visual-triage rows open by D9. | `u/[handle]/page.tsx:164`; `usage-table.tsx:75`; `discover-toolbar.tsx:56`; `persona-form.tsx:59`. |
| U14 | **Design-token migration regressed**: font-size tokens declared with 0 uses; `text-[Npx]` grew 460 → 627 (`text-[10px]` 147, `text-[11px]` 134); `tracking-N`/`leading-1-N`/`border-1-5`/`ring-1-5`/`shadow-pop` 0 uses; ~170 `w/h/size-[Npx]`; `--text-*` still px; `og-styles.ts` constants module absent. | `globals.css:133-137`. `design-token-mapping.md`. |
| U15 | `bg-popover` used by `ui/popover.tsx:62` but no `--popover` token exists (latent; only caller overrides with `bg-card`). | `app-shell-and-navigation.md` L321-327. |
| U16 | `/settings/billing/payments` pagination is client state (violates `ui-url-inventory.md` rule 12); `studio/[characterRef]` has no `Suspense` skeleton. | `payments-table.tsx:24`; `url-redesign-backlog.md` L90. |
| U17 | Persona publish-after-edit friction (`router.push("/personas")`); version-avatar route buffers whole bytea on a public unauthenticated path. | `personas/persona-form.tsx:125`; `public-avatars/personas/[id]/[seq]/route.ts:19`. `slice-3a-followups.md` §5. |
| U18 | Library caps: images 200 no pagination; comments 100-thread cap; sitemap flat 5000/type no `generateSitemaps`; `/t/[tag]` no sort/search/follow; no favorite star on Discover cards. | `library.ts:45`; `sitemap.ts:36`; `grep -i favorite src/components/discover/` → 0. All by design, recorded. |
| U19 | Discord: modal "seen" flag is localStorage not user record; re-engagement email absent. | `discord-invite-modal.tsx`; `grep -rli re-engagement src` → 0. |
| U20 | Analytics: `model_switched`/`chat_opened` events missing; `topSearchTerms` unsurfaced; no behavioural cards on `/admin/analytics`; no door-funnel events (`sign_in_started`, `first_generation`). | `analytics-events.ts:24`; `admin-analytics.ts:1046` comment only. `analytics-dashboard.md`, `behavior-tracking.md`, growth F14. |
| U21 | Real-device items (UNVER): 44 px touch targets, reduced-motion under emulation, sticky Start-chat covering next card at 390, Firefox classic-scrollbar check, `device-checklist.md` never recorded, a52 "owner will give further feedback" on cast. | |

### 1.7 Deferred engineering with a commitment

| # | Item | Evidence |
|---|------|----------|
| E1 | **Dependency upgrades phase 2 — 0/5**: `@huggingface/transformers` ^3.8.1 (→4), `sharp` ^0.33.5 (→0.35), `lucide-react` ^0.460.0 (→1; deprecated `AlertCircle`/`CheckCircle2` in `auth-ui.tsx:6-7`, `MoreVertical` in `character-actions.tsx:6/301`), `js-yaml` ^4.1.0 (→5; default import now in **3** files — `image-catalog.ts:20`, `moderation-policy.ts:18`, `char-catalog.ts:17` — doc lists one; `src/types/js-yaml.d.ts` still present), `typescript` ^5.6.3 (→6; `tsconfig.json` still `baseUrl`, `dom.iterable`, no `types`). Doc's gate command (`npx tsc --noEmit && npx next lint`) and "Next 14" are stale. | `package.json`. `dependency-upgrades-phase-2.md`. |
| E2 | Evals: `scripts/evals/image-baseline.json` never written (Novita blocker gone — only the `--save-baseline` step remains); no golden sets for screens / chat-turn / studio (`fixtures/` has chargen, imageprompt, images, memory, summariser); activate gate still `hasPassingTestRun` only (`admin-prompts.ts:28`); 5 memory golden labels still `"optional"`; judges `canon_consistency`/`register_fidelity` "no verdict" on `char-deep` (`judges.ts:20,142`). | `llm-prompt-flow-audit…` §4.1, sessions S5/S10. |
| E3 | `TaskDef.structured` exists (`tasks.ts:258`) but only as a `check:catalog` host-eligibility flag; `task-executor.ts` never routes on it — JSON tasks still `stripCodeFence`. Non-stream task paths don't capture `cached_tokens` (`task-executor.ts:1120-1132`). W2 fallback chains never outage-verified (no fault-injection seam). | `prompts.md` L303, sessions S6/S7. |
| E4 | Langfuse records zero token usage on `runTask` generations (no `usage`/`usageDetails` mapping in `platform.ts`). | sessions S7. |
| E5 | Testing stragglers (Tier 2/3): lazy TTL sweep firing (`billing-wallet-tests.ts:106` sets `expired` by hand), reconcile `limit`/mid-loop error, rate-limit exact boundary / `0` disabled / fail-open (only a burst test), pagination clamps `limit=0`/huge offset, `failStatus` range + `noUsage` knobs; k6 load tests; `docs/USER-FLOWS.md`; heavy-component tests (`EditCharacterForm`, `ModelPickerDialog`, `DiscoverBrowser`, `AuthForm`); Vitest `projects` consolidation. | `testing-strategy.md`, BACKLOG #10. |
| E6 | Card-import screen: chunk fan-out unbounded within 12 (`Promise.allSettled`, no pool/early exit); `card_screen` judgment unevaluated. | `card-moderation.ts:292`. sessions S5. |
| E7 | Image pipeline §3.4 general job table + client polling — by design "do NOT do yet"; note `image_render_task` + `creator_portrait_batch` are a partial job table the roadmap doesn't acknowledge. `AbortSignal.timeout()` timers not cancelled (deliberate). Per-process `portraitGate`/`acquireImageSlot`; `withPortraitSlot` busy-poll with no ceiling. | `generate.ts:106-122`; `creator-build.ts:267,274-285`. |
| E8 | Privacy-bundle 2FA cohort (`current-user.ts:138` FUTURE; no `privacyBundle` field); subscription tiers / entitlement layer (no code; `stripe.ts:2` "NOT subscription-shaped"); tier-gated history depth. | `auth.md` §11, `tier-subscription-planning.md`, `pricing.md`, `character-editing-and-revisions.md` §0. |
| E9 | Publish-anonymously for personas (`anonymous` only on `published_chat`); reporter self-hide v2; Web Push (0 hits `vapid|web-push`); linear holder fan-out on publish; image-director critique loop v2. | `community.ts:124`; `reports.ts:17`; `published-characters.ts:465`. |
| E10 | Named revisions / restore / revisions panel (no title or active-revision column on `character_lineage_history`); library search (`characters/(index)/page.tsx` parses only `sort`/`status`); PNG v3 export (no `tEXt|zTXt` writer). | `character-editing.md` Phase 2, `roadmap.md`, BACKLOG #22. |
| E11 | Group chats (`talkativeness` parsed, never consumed); in-chat scene/per-message images; Privacy Pack / incognito; per-character LoRA (parked); one-idea page (proposal — cast route still a page, `creatorIdeaCastUrl` exported, no `angle` column, `take-card.tsx` unmerged); P2 residual active-scene pointer + scene-change classification. | BACKLOG #17–20, `character-consistency-lora.md`, `creator-one-idea-page-2026-09-22.md`, `roadmap.md`. |
| E12 | ST parity: P3b Impersonate, P4 lorebook recursion (`excludeRecursion|preventRecursion|delayUntilRecursion`), P5 timed effects / groups (`sticky|cooldown|groupWeight`), P6 macros (`templating.ts` only `{{char}}`/`{{user}}`), P7 structured examples (`messageExample` one block, no `<START>` parser). Wishlist (`st-feature-gaps.md`): advanced samplers, logprobs, `<think>` parsing, world-info export, TTS/translation/regex. | `st-parity-plan.md`. |
| E13 | Growth funnels (`growth-funnels-2026-10-01.md`): F1 guest chat (`start/[id]/page.tsx:27-29` bounces to `/login` unless `?to=images`), F2 guest story continuation, F4 first-chat credit, F6 BYOK offer in zero-balance sheet, F8 social-event email, F9 next-day balance follow-up (only threshold-time `maybeNotifyLowBalance`), F10–F13 lapsed nudge / referral / creator earnings / publish-at-success, F14 door funnel. **Shipped**: F5 first top-up bonus, F7 display name (pronouns absent). | |
| E14 | URL backlog: `community-url-guard.mjs:38` walks `src/` only (extend to `scripts/` or say so in header); Stripe sandbox `card_declined` one-tap assertion needs a live run (`billing-tests.mjs:950`); speculative `GET /api/community/images` feed (route is POST-only). | `url-redesign-backlog.md` L117/L136, `url-inventory.md` §11. |
| E15 | `/p` personas index, `/u` user discovery, gender theming (`GENDER_THEMING_ENABLED = false`), collapse-preference pre-paint script. | Product/parked. |
| E16 | `creator-mock.ts` survives (imported by 3 `characters/new/*.tsx`); tasks 12–17 reachable only via rerolls; `creator-build.ts` is 3 403 lines. | `llm-tasks-and-flows.md` L594. |

---

## 2. Done but the doc still says open (stale rows to strike)

Fix these so the next reader doesn't chase them.

| Doc | Stale claim | Where the code has it |
|-----|-------------|----------------------|
| `BACKLOG.md` | #2 card-import moderation on user's key (matrix row + §1 box) | `characters/card-moderation.ts` runs `card_screen` on the platform credential, `isInfraFailure`; `test:card-moderation` |
| `BACKLOG.md` | #5 persona-avatar re-encode + upload rate limit | `image-validation.ts` re-encodes; `image_upload` bucket in `rate-limit.ts` on 4 upload routes |
| `BACKLOG.md` | #10 "no Playwright E2E" | `@playwright/test` 1.63.0, 10 flow specs `tests/visual/flows/*.spec.ts`, `visual.yml` |
| `BACKLOG.md` | #11 E-series prompt-management residue | `prompt:ab`, `eval`, `test:evals`, playground panel, `ttftMs` all shipped; shrink to R17-boot + 5 absent tasks + T8 |
| `BACKLOG.md` | #12 provider-pin defects (matrix row 12) | §3 already marks closed |
| `BACKLOG.md` | #13 O4 screen rows in `/usage`; C11 per-tier build pricing | `spend-categories.ts:43-57`; cost-plus (`creator-schema.ts:140`, `cost-plus.ts:117`) |
| `BACKLOG.md` | #14 "§3.4 job table 0 done" | `image_render_task` (`schema/images.ts:139`), `creator_portrait_batch` exist (partial) |
| `BACKLOG.md` | #24 prompt caching; first-top-up bonus | `inference/provider.ts:453-461 cachedTokens`; `topup-offers.test.tsx:49` |
| `roadmap.md`, `dependency-upgrades-phase-2.md` | "verify with `npx tsc --noEmit` + `npx next lint`" | `npm run typecheck` / `npm run lint` (Next 16, flat eslint) |
| `roadmap.md` | "still-open Wave 6" pointer | Wave 6 archived; residue in BACKLOG §2 |
| `character-editing-and-revisions.md` | §6 admin/moderation override open; §8 pinned-snapshot orphan; appendix paths `src/lib/characters.ts` / `character-store.ts` | `api/admin/community/characters/[id]/route.ts`; soft-deleted lineages (`character-store.ts:428`); paths now `src/lib/characters/*` |
| `image-storage-and-moderation.md` | header "P1 half-done, persona uploads verbatim" contradicts §3 "P1 DONE 2026-10-07"; P3 upload rate-limit; "SSRF gymnastics not recommended"; "caps at 5 MB" | `image_upload` bucket; `src/lib/ssrf.ts` is a CLAUDE.md invariant; `MAX_INPUT_PIXELS` 36 MP + re-encode |
| `st-parity-plan.md` | Phase 1 "add prefer card prompts toggle"; `src/lib/templating.ts`; `scripts/context-tests.mjs` | `settings-schema.ts:144 preferCardPrompts`; `prompts/templating.ts`; script gone |
| `st-feature-gaps.md` | chat branching absent | `community/fork-chat.tsx` "Branch from here" (published stories; own-chat branching still absent) |
| `growth-funnels-2026-10-01.md` | F5, F7 open | first-top-up campaign; `onboarding/handle-form.tsx:337` Display name (`d059de60f`) |
| `pricing.md` | "tiny welcome credit" open | `studio_first_free` grant exists (chat credit doesn't) |
| `creator-flow-flaws-2026-09.md` | header + §3 "retry navigates" + 5 DoD boxes; 5.6 retry copy; §4 DoD boxes unticked | cast-audit S1/S2: `onChangePortrait` gone, `onRetry={sheet.retrySection}` `creator-cast.tsx:431`, `build-section-card.tsx:173/278`; `REGISTER_RULE` + `creator-register.test.ts` |
| `cast-page-ux-audit-2026-09-16.md` | S9 `CREATOR_BUILD_PRICE_MICRO` flat literal; guillemets in creator panels | cost-plus `buildHoldMicro` `creator-build.ts:1589`; guillemets grep → 0 |
| `image-flows-audit-2026-09.md` | C-M2 retry navigates; C-M5 avatar route subject check; ST-F9 trait-change reply; C-L7 park increments attempts (batch path); AV-M2 portal masking; CH-N2 stale comment; `quiesce` nit | `cast/[memberRef]/avatar/route.ts:41` passes `characterLineageId`; `turns.ts:330-341`; migration 0090 `waiting`; `ui/image-lightbox.tsx:293 ph-no-capture`; `creator-build.ts:205/1698` |
| `image-pipeline-concurrency-and-memory.md` | header/§2.3 "no bound on concurrency / no maxDuration" | `images/concurrency.ts`; `maxDuration = 120` in `api/images/route.ts` + studio images route; `test:image-concurrency` |
| `ssrf-request-filtering-agent-migration.md` | Run 1 (BYOK guard + ranges + dev flag) as future | `assertByokUrl`, `ssrf.test.ts:179-185`, `check-env.mjs:583` refuses `CHAR_ALLOW_PRIVATE_BYOK` |
| `testing-strategy.md` | §7.3 Tier-1 boxes unchecked; nightly random-seed re-run open; "Playwright — Add"; §2.3 inventory (6 vitest files); `wipeUsers`; `npx tsc --noEmit` | `billing-e2e-audit.mjs:167-193`, `billing-invariants-tests.ts` in `ci-db-suites.mjs:65`; `nightly.yml:216-222` `BILLING_FC_RUNS=5000`; 194 `*.test.ts(x)`; `wipeTestFootprint` |
| `runpod-image-generation.md` | "sell = 2× measured"; Phase 4.2 "flip rows to runpod, Novita dormant"; §3.2 `RUNPOD_API_KEY` check-env rule; §7.2–7.4 listed as open | 3× (`image-model-pricing.md:10`); Venice primary (`image-models.yaml:395,416`); key validated by `check-catalog.mjs:265-270` + `runpod-preflight.mjs`; answered in-doc |
| `llm-prompt-flow-audit-and-optimization.md` | symptom table row 6 "C4 open"; P2-9 "Anthropic `cache_control` NOT built" | §2.1/§4.1 say C4 fixed (`ReplyLengthPicker`, `composer.ts:87`); `chat-inference.ts:234` `cacheControl: ephemeral` (shipped, not live-fired) |
| `llm-audit-execution-sessions.md` | S2 single-quote drift; S4 "make reply length a setting"; S7 `studio_opener` on char-prime; S8 empty reply on small maxTokens; S10c "blocked on Novita" | `prompts/dialogue-quotes.ts`; `reply-length-picker.tsx`; `task-model-pins.test.ts:57` char-flash; `billing/reply-cap.ts` provider widening; Venice/Runpod now |
| `platform-ux-audit-2026-09-21.md` | K3 personas `confirm()`/`alert()` | 0 hits; `persona-list-actions.test.tsx:3` |
| `billing-open-gaps.md` | P4/C1 promo-funded split (`PROMO_FUNDED_KEY` REMOVED 2026-08-17 — strike, don't track); O3 `novitaTxt2Img` seam; O4 users see platform-paid rows; O5 screen sub-sources; O7 breaker guardrails (breaker deleted); O8 Discord `.catch(() => {})`; S1 card-import | `spend-guard-tests.mjs:25-32 renderImage`; `usage-log.ts:286,423 includeInternal`; `schema/usage.ts:38-39,98`; `report-error.ts:151-160` checks `res.ok` |
| `margin-integrity-remaining-work.md` | ST-4 breaker; §2 `CHAR_HTTP_PORT`/`COMPOSE_PROJECT_NAME` unset; C4 `test:billing:breaker`; C11 build by portrait tier | breaker gone; both names in prod enc; script absent; cost-plus |
| `price-drift.md` | §8 checkboxes (2026-08-14 artefacts); alert-path snippet needs `dist/lib/billing/margin-watch` | char-concept repriced; file deleted |
| `ai-spend-tracking.md` | row 8/9 Runpod/Novita; `margin-watch.ts`; `novitaTxt2Img` | Venice rows first/enabled in both enc catalogs; files/seams gone |
| `default-model-migration-question.md` | premise `defaultModelId: char-deep-0813` | enc catalogs: `char-mimo-pro` |
| `image-provider-options.md` | step 4 "neither encrypted catalog contains Venice rows" | both do (`lustify-v8`/`wai-illustrious` + `credentials.venice`) |
| `provider-selection.md` | §12 `char-glm` `sail-research` pin, `char-mimo` `parasail` | prod catalog: char-glm no `order`; char-mimo `ignore: [deepinfra, streamlake, venice]`; aion `requireParameters: false` |
| `moderation-runbook.md` | §0 "queue UI / actions / cascade / audit log / notification ⬜ slice 7"; §4–5 "manual SQL until slice 7" | `api/admin/moderation/actions/route.ts`, `community/removal.ts`, `moderation-queue.ts`, `content_removed` kind |
| `content-policy-legal-reference.md` §7.2, `legal-risk-and-content-compliance.md:45`, `prompts.md` L508, `llm-tasks-and-flows.md` L212/L563 | `CHAR_IMAGE_SCREEN` defaults OFF | mandatory, no default (`moderation-config.ts:102 requireBool` refuses boot) |
| `legal-risk-and-content-compliance.md` §6 | "Stand up a crypto rail" unticked | `billing/nowpayments.ts` shipped 2026-08-09 |
| `auth.md` §9 | wire PostHog `identifyUser` | `posthog-provider.tsx:119` |
| `billing-reserve-and-reasoning.md` L258 | "webhook must subscribe to all three async events (operator backlog)" | `stripe-preflight.mjs:86-116` fails the deploy if the endpoint lacks a handled event |
| `payments-billing.md` L241 | OpenRouter price syncing / unknown model fail-safe | cost-plus settle + `wallet.ts:500 unpriced_model` |
| `community.md` | L269 no in-app generator; L342 no `/i/[id]`; L858 promo undecided; L96/164/172/367/419/424/698/798/936 bio UI, archived_at, lineage stats, persona offers, CDN purge, deletion hooks, `image_prompt_from_persona`, SLA email, `ReactionBar` | all present |
| `publish-screen.md` | L170-175 "no usage row per screen call"; L26 character screen as future | `recordInternalTaskUsage` in `publish-screen.ts:57/194`, `images/screen.ts:32`; `published-characters.ts:345` |
| `image-generation-flows.md` | roster "runpod live, novita dormant"; zero-balance queue "non-durable" | `providers/{venice,fal}.ts`; `studio/queue.ts:271 { durable: true }` |
| `studio.md` | "no production catalog file"; Novita img2img | `data/image-models.production.enc.yaml`; img2img on Runpod (`venice.ts:57` throws on `init`) |
| `memory-pipeline.md` | Concerns 2/4/5/9 "proposed, not built" | `roster.ts:82 selectRoster`, `budgeting.ts:47,112,124`, `memory-drawer.tsx:252` |
| `storage-guarantees.md` | Phase 4 homegrown `schema_migrations` DEFERRED; Gap 3 `readDoc` blind-casts; `mutateDoc` store list omits `image_catalog` | Drizzle (`src/db/migrate.ts`); `doc-store.ts:36-46` takes zod |
| `data-storage.md` | "Phase 3 not implemented; lazy `CREATE TABLE IF NOT EXISTS`"; "`ON DELETE CASCADE` from `user(id)` everywhere" | zod `readDoc` + Drizzle; no `references(() => user)` (P2 reversed to retain-for-audit) |
| `chat-import-export.md` L269 | `middlewareClientMaxBodySize` | `experimental.proxyClientMaxBodySize: "24mb"` (`next.config.mjs:72`) |
| `prompts.md` L606 | `parseVerdict` hand-roll | removed; `card_screen` on `{managed:true}` |
| `llm-tasks-and-flows.md` | L590 stale route comments; L591 prompts.md "only internal task is image_screen"; 27 vs 26 tasks (§1.1 omits `card_screen`); L430 "painterly lighting" | |
| `token-usage-scenarios.md` L48 | prompt-derivation callers = `images/generate.ts` | callers are `image-studio.tsx`, `chat-image-mode.tsx` |
| `ui-url-inventory.md` | `user.short_id` "DEFERRED, did NOT ship"; `/chats/[id]/[chatId]` never cross-checks parent; `/s` 404s until index ships | `migrations/0060_user_short_id.sql`, `app-urls.ts:175-189`; `chats/[id]/[chatId]/page.tsx:36-43` `redirectToCanonical` + `test:canonical-parent`; `(public)/s/page.tsx` |
| `url-inventory.md` | rows naming `/gallery`, `/connection`, `/library`, `/characters/[id]/edit`, `/admin/char-models`, `characterImageUrl`, `startUrl ?v=`; §9.5–9.7 lack FIXED markers | `GALLERY_PATH="/i"`, `CONNECTION_PATH="/settings/connection"`; `t/[tag]/page.tsx:142`; `url-params.ts`; 0059/0060/0064 `SET NOT NULL` |
| `analytics-dashboard.md` | `page_view`, `app_heartbeat`, `chat_started` "not yet instrumented" | `analytics-tracker.tsx:25,37`; `api/characters/[id]/chats/route.ts:101` |
| `image-studio.md` | concurrency/memory unbounded; `mode="pick"` has no caller; `CHAR_IMAGE_SCREEN` default off | `images/concurrency.ts`, `/img/[hash]/route.ts:65-72` streams; `u/[handle]/profile-avatar.tsx:108` |
| `community-forks-comments.md` | B1 gate "must be fixed in 5a"; no fork notification rows; `/s/[id]` chip broken `<img>` | `published-catalog.ts:161 publishedCharacterForCard`; kinds present; `page.tsx:488-499` |
| `character-publishing.md` / `character-remix.md` / `character-gallery.md` | `view_count` dormant; no notification rows; "Most viewed" inert; no FavoriteStar on images; no ShareSheet; no admin image-moderation UI; `character_updated` not written; no update-available offer; publish entry only in library ⋯ | `views.ts`; `favorite-star.tsx` on `/i/[id]`; `admin/moderation/`; `chat-panel.tsx:909-943`; `CharacterPublishFlow` in `build-ready.tsx`, `studio-community-browse.tsx`, `character-actions.tsx` |
| `community-browse.md` | no `/favorites` nav entry | `app-nav.tsx:112 FAVORITES_ITEM` |
| `community-moderation.md` | no audit-log browser; `comment.user_id` unindexed; desktop-only | `admin/moderation/audit/`; `0065_freezing_scourge.sql:40 comment_user_idx`; one column below `lg` since 2026-10-06 |
| `community-social.md`, `community-profile.md`, `publish-to-discover.md` | slice-7 queue/cascades future; no bio/Share/Images; "user self-publishing out of scope" | all shipped (3a/5a/5c/7/8) |
| `discord-growth.md` | header + §6 step 8 + §8 "welcome email deferred" (§4 says shipped) | `auth/welcome-email.ts` |
| `visual-regression.md` §Open findings, `visual-program-report.md` §4 | "9 broken+degraded open"; items 18/19/22 | all fixed 2026-10-04; VT-118 via `/api/account/sessions`, VT-031 `useChatScroll` ResizeObserver, `onboarding-form.tsx:51 displayNowMs()` |
| `mobile-a52-findings.md` | cast sheet bar at 320 left | sessions doc: fixed in session 4 ITEM D |
| `README.md` pointers | billing-open-gaps "top gap S1"; image-pipeline "§3.4 remaining"; testing-strategy "still open: Playwright" | see above |

---

## 3. Per-doc detail (raw sweep output)

Kept verbatim-ish so the next pass can diff against it.

### 3.1 `docs/BACKLOG.md`
- [STALE] #2 card-import moderation — `card-moderation.ts` platform credential, `test:card-moderation`.
- [OPEN] #1 CSAM screening on upload paths — policy categories only, no hash-match/classifier.
- [UNVER] #3 prod bring-up gates; #4 Stripe webhook subscriptions (preflight now catches a miss).
- [STALE] #5 re-encode + rate-limit; remaining half (avatar route posture `withUser`, `_userId` unused) is a decision.
- [OPEN] #6 SSRF resolve-then-pin — `ssrf.ts:17-20`.
- [OPEN] #7 image-COGS price feed — `catalog-reprice.ts` zero `image` hits.
- [UNVER] #8 real-provider ship-gate re-run + Tier-2/3 stragglers.
- [PARTIAL] #10 testing gaps — Playwright stale; k6, `USER-FLOWS.md`, heavy-component tests absent.
- [PARTIAL] #11 prompt-management residue — R17 save-time only (`admin-prompts.ts:65`), no boot check; 5 tasks absent from `tasks.ts` (`generate_persona|suggest_tags|impersonat|responder|chat_title`); E-series shipped.
- [STALE] #12 provider-pin defects.
- [MIXED] #13 — O4 addressed; C11 superseded; C8 `exec -T app` OPEN; C6/C9/O3 OPEN.
- [PARTIAL] #14 §3.4 — `image_render_task` + `creator_portrait_batch` exist; general worker/poller not.
- [OPEN] #15 `replyTo`; `pruneEntityViews`; version-avatar buffers; two `.json() as`; URL guard `src/` only. [UNVER] Stripe sandbox 402.
- [OPEN] #16 deps 0/5. #17 tiers. #18 in-chat scene images. #19 group chats. #20 privacy pack. #21 publish-anonymously personas. #22 library search / PNG v3 / named revisions. #23 ST tail.
- [MIXED] #24 — prompt caching DONE, first-top-up bonus DONE; blurbs/reaper/auto-mod-on-report/user directory/blog/guidelines/Telegram absent.
- [UNVER] §3 char-screen 1.00× + char-concept glm pricing (seed `char-models.yaml:780` repriced; live catalogs encrypted).

### 3.2 `docs/roadmap/*.md`, `roadmap/community`, `roadmap/monetization`, `roadmap/sillytavern-parity`
- `roadmap.md`: stale verify commands; stale Wave 6 pointer; P2 residual (`activeScene|sceneChange` 0 hits); P6/P7/P8, GEN-1 surfaces 2–3 open; open decisions 1–8 owner.
- `character-editing-and-revisions.md`: §10 Phase 2 named revisions OPEN; §0 tier-gated depth OPEN (blocked on P6); §6 admin override STALE; §8 pinned-snapshot STALE; appendix paths STALE.
- `image-storage-and-moderation.md`: P0 CSAM OPEN; header contradicts §3; P3 rate-limit STALE; avatar posture UNVER; AV scan OPEN (conditional); SSRF line STALE; 5 MB STALE.
- `slice-3a-followups.md`: §3 prod gates UNVER; §4 publish-anonymously OPEN; §5 publish-after-edit OPEN; version-avatar unstreamed OPEN; stale `next dev -p 3199` UNVER.
- `growth-funnels-2026-10-01.md`: F1/F2/F4/F6/F8/F10–F14 OPEN; F3 UNVER; F5/F7 STALE; F9 PARTIAL.
- `signup-credit-and-onboarding-funnel.md`: whole design OPEN; owner decision pending.
- `pricing.md`, `tier-subscription-planning.md`: entitlement layer OPEN (status accurate); welcome credit partial; §17 decisions UNVER (14/15 flagged pre-launch blockers); #9 top-up promo DONE.
- `monetization-opportunities.md`, `open-world-and-monetization-research.md`: wishlist/research, not tracked; image quota-per-tier blocked on P6.
- `st-parity-plan.md`: Phase 1 toggle STALE; P3b/P4/P5/P6/P7 OPEN; `context-tests.mjs` gone.
- `st-feature-gaps.md`: wishlist; spot-checked absent (group chats, impersonate, samplers, logprobs, `<think>`, world-info export, TTS/translation/regex); chat branching partially STALE.

### 3.3 `docs/roadmap/engineering/` — cast, chat-room, creator, discover, image-flows, LoRA, deps
- `cast-page-ux-audit-2026-09-16.md` (CLOSED; triage remnants): sweep run UNVER; Runpod oversize seed untested; `cast/(index)/layout.tsx` hand-rolled gate; no metadata on ideas pages; stage strip no reduced-motion; sweep `--apply` second process; stale `held` settle; `portrait_model_id` not re-frozen; `resolveIdeaRef` twice; char-threshold clamps; pre-birth Studio link; placeholders not counted toward `RAIL_VISIBLE_MAX`; no `track()` on Start-chat; judges "no verdict" on char-deep; deal "est." 2× UNVER; YAML-fallback re-freeze UNVER; real-device items UNVER; `CREATOR_BUILD_PRICE_MICRO` STALE; guillemets resolved.
- `cast-page-ux-audit-execution-sessions.md`: 11/11 ✅, board accurate.
- `character-consistency-lora.md` (PARKED): per-character LoRA OPEN; ethnicity/skin not in subject anchor (`visual-identity.ts:165,192`; only in pinned `visual` block `tasks.ts:1818`); §5 tests + §7 product calls UNVER.
- `chat-room-design-audit-2026-09.md`: SHIPPED; no open rows (`ContextPopover` on `ui/popover`; `useRereadOnSettle` 15 s).
- `chat-room-design-execution-sessions.md` "Left out": 44 px UNVER; studio popovers hand-rolled; BYOK hint provider id; user rows 3 hover icons; sheet tags plain; two zen guards; L4 15 s timer; design decisions UNVER.
- `creator-flow-flaws-2026-09.md`: §3 + 5.6 STALE (fixed in cast S1/S2); §4 boxes unticked but shipped; §2.1 portrait prompt prose OPEN; §2.3 default model pin OPEN; §2.2 look variety OPEN; §2.4/§2.5/5.7 eval runs UNVER; 5.1 newline refine OPEN; 5.5 `llm_task_run` OPEN; §1 gender spread OPEN; §7 rotate Langfuse keys UNVER.
- `creator-one-idea-page-2026-09-22.md` (PROPOSAL): nothing built; migration must renumber 0097+.
- `dependency-upgrades-phase-2.md`: 0/5 (see E1).
- `discover-character-overlay-audit.md` + sessions (SHIPPED): L24 Firefox UNVER; touch UNVER; L5 redundant guards kept (session-pill one is NOT redundant); L7 bare z literals; L6/L28 same-commit ceiling; L10/L16 UNVER; F16 `?next=` accepted.
- `image-flows-audit-2026-09.md`: Seam S11/S12/S14/S15 OPEN, S4 UNVER; Chat CH-A3/L2/L3/L4/L6 OPEN, N2 STALE; Avatar AV-M2 STALE, AV-M3 UNVER, AV-L1–L5 OPEN, AV-N3 by design; Studio ST-F6/F8/F10/F11/F13/F14 OPEN, ST-F9 STALE, ST-F7/F12 UNVER; Creator C-M2/C-M5/C-L7 STALE, C-M4/C-M7/C-M8/C-L2/C-L3/C-L4/C-L6 OPEN, C-N 3 403 lines, `quiesce` nit STALE, `llm-tasks-and-flows.md:430` STALE; coverage gaps (`expireStalePortraitBatches` exists `creator-build.ts:3194`, wired `instrumentation-node.ts:400`, untested; crash-resume double portrait) UNVER.

### 3.4 `docs/roadmap/engineering/` — image-pipeline, legal, LLM audit, UX audit, cost-recon, runpod, SSRF, testing
- `image-pipeline-concurrency-and-memory.md`: header STALE; §3.4 by design; `AbortSignal.timeout()` deliberate; §4 triggers UNVER.
- `provider-cost-reconciliation.md`: all §2/§3 OPEN; §1 owner boxes UNVER.
- `ssrf-request-filtering-agent-migration.md`: TOCTOU OPEN (both shapes); §5 boxes OPEN; audit #27 `- [ ]` correct; Run 1 STALE.
- `testing-strategy.md`: Tier-1 / nightly / Playwright / inventory STALE; k6, USER-FLOWS, heavy components, Vitest projects, Tier-2/3 stragglers OPEN; §6 decisions partly moot.
- `runpod-image-generation.md`: 2× STALE; Phase 4.2 STALE; `RUNPOD_API_KEY` rule STALE; 4.1 reprice OPEN; 4.3 prod render OPEN; §4.4 LoRA assertion OPEN; §7.1/7.5/7.6/7.7 UNVER; §7.2–7.4 STALE.
- `llm-prompt-flow-audit-and-optimization.md` §4.1: `summaryModelId` OPEN; `image-baseline.json` OPEN; activate gate OPEN; golden sets OPEN; 5 labels OPEN; `TaskDef.structured` half; W1/C3 UNVER; C4 row STALE; P2-9 STALE; `cached_tokens` non-stream deliberate; M4 OFF consistent.
- `llm-audit-execution-sessions.md`: S1 wire-check fold OPEN, re-seed UNVER; S2 majority bar OPEN, quote drift STALE; S3 `suggestedAvatarPrompt` + `mature female` OPEN; S4 STALE; S5 `card_screen` eval / `flag` discarded / fan-out OPEN; S6 structured OPEN, playground failures UNVER; S7 Langfuse usage OPEN, `studio_opener` STALE, W2 outage OPEN, held-row/cache_read UNVER; S8 STALE; S9 pin / clamp / collapse override OPEN, rot check UNVER; S10a SIGABRT OPEN, chat-turn goldens OPEN, retune UNVER; S10b runner crash OPEN, dups; S10c baseline OPEN, Novita blocker STALE.
- `platform-ux-audit-2026-09-21.md` (OPEN, no code changed): L1, T1, K1, K2, C1, C2, S1, N1/N2 OPEN; K3 STALE; G1/T1a/N1 list/S1 option/T2 UNVER.
- `legal-resilience-plan.md`: S1–S16 all OPEN (see §1.4); §2 owner checklist UNVER; migrations 0092–0096 taken.

### 3.5 `docs/operations/`
- `billing-open-gaps.md`: Discord webhook / GlitchTip rule / Resend / Radar UNVER; NOWPayments keys OPEN (absent from both enc files); P1 re-measure OPEN; P2 UNVER; P4 OBSOLETE; B1/B2/B3 UNVER (+ `rk_` classifier bug); B4 OPEN by design; O1 UNVER; O2 OPEN; O3/O4/O5/O7/O8/S1 STALE; O6 Langfuse prod OPEN.
- `margin-integrity-remaining-work.md`: ST-1/2 done, ST-3 UNVER, ST-4 obsolete; §2 port/project STALE, prod cutover keys OPEN; saved-card 402 UNVER; A-1/A-2 OPEN; DQ-1..3 UNVER; C1/C4 OBSOLETE; C5 by design; C6/C7 accepted; C8 OPEN; C9 OPEN; C11 STALE; R4 accepted.
- `operator-backlog.md`: dashboard/legal items UNVER; `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` absent in prod OPEN; email live UNVER; Reply-To OPEN; likeness policy UNVER.
- `stripe-webhooks.md`: consistent (9 cases ↔ 9 events, preflight wired `deploy.sh:79`); secret match post-deploy.
- `price-drift.md`: G1 UNVER; §8 strike; G10 OPEN; snippet STALE.
- `ai-spend-tracking.md`: rows 8/9 + invariants STALE (Venice, `renderImage`).
- `memory-cost-and-combined-pass.md`: owner decision; default false.
- `creator-build-together-host-2026-10-01.md`: §5.1–5.3 verified; §5.4 strict structured deliberate; `served_host NULL` narrow gap; quarantine UNVER.
- `creator-near-twin-dedupe-2026-08-18.md`: decision pending; flag false.
- `char-screen-margin-2026-08-17.md`: decision pending; qwen 0.8/2.3.
- `default-model-migration-question.md`: alias OPEN; premise STALE.
- `novita-outage-2026-08-28.md`: §6.1–6.3 verified; vendor probes UNVER.
- `image-provider-options.md`: step 4 STALE; Runpod COGS 4600 OPEN; §3d levers UNVER; §3b/3e/4c/fal deferred; Lustify labels UNVER; §3g verified.
- `provider-selection.md`: §12 rows STALE; single-host models by nature; G8 layers 3–4 OPEN; single credential OPEN; no-host usage row known.
- `origin-lockdown.md`: OPEN/UNVER.
- `postgres-major-upgrade.md`: DONE (pg18 both compose files).
- `backups.md`: Hetzner UNVER; PITR OPEN; prod restic OPEN.
- `deployment.md`: §8 CSAM/purge UNVER; playground key OPEN; `CHAR_TRUST_PROXY_HOPS` example OPEN; `exec -T app` OPEN.
- `moderation-runbook.md`: §0/§4–5 STALE; §3 90 days OPEN; §7 owner UNVER; DSA ack/SoR/appeal OPEN.
- `test-db-hygiene.md`: three items OPEN (see O9).
- `content-policy-legal-reference.md` §7: 7.1/7.5–7.14 OPEN; 7.2 STALE; §8 D1–D7 UNVER.
- `legal-compliance-action-plan.md`: T1-1/3/4/5/6/9, T2-1..7, T3-1..4 code halves OPEN; T1-2/7/8 UNVER.
- `legal-risk-and-content-compliance.md` §6: DMCA/lawyer/payments/crawl/likeness UNVER; crypto rail STALE; SFW-by-construction + vendor classifier OPEN; L45/L476 STALE.
- `stripe-survival-plan.md`: 1/2/5/6 UNVER; 3 click; 7 OPEN (both bugs); 8 deferred; 9 DONE.

### 3.6 `docs/architecture/`
- `auth.md`: §11 privacy-bundle 2FA OPEN; §12.10 SSRF OPEN; §4.4b `studio_turn`/`character_card_label` OPEN, library-asset expiry UNVER, refund manual by design; §9 PostHog STALE; §13/§14 re-probe UNVER.
- `billing-reserve-and-reasoning.md`: L229-242 margin-watch STALE-inverted; L258 STALE; L558 `availableProviders` OPEN; extraction reserve OPEN.
- `payments-billing.md`: PayPal UNVER; price-sync STALE.
- `promotions.md`: `signup_grant` OPEN; entitlement grants UNVER.
- `community.md`: flag→queue OPEN; `pruneEntityViews` OPEN; fan-out OPEN; `replied` OPEN; Web Push OPEN; self-hide v2 OPEN; director v2 OPEN; CSAM/geo-block/processor/counsel UNVER; many STALE rows (see §2).
- `publish-screen.md`: flag surfacing OPEN; async job conditional; prod catalog UNVER; usage row + character screen STALE.
- `image-generation-flows.md`: roster + queue durability STALE; card portrait non-durable by design.
- `studio.md`: §3.4 future (partial exists); prod catalog + img2img STALE.
- `memory-pipeline.md`: N-turns no-op OPEN; reserve OPEN; Concern 2 OPEN; nudge/shed bound acknowledged; Concerns 4/5/9/2 STALE; auto-on UNVER.
- `memory.md`: combined pass OFF; subscription rail OPEN; scene/narrator/dedup UNVER; `check:catalog` WARN by design.
- `storage-guarantees.md`: trusted clones OPEN (widened); extraction tx OPEN; Phase 4 STALE; Gap 3 STALE (2 residual); `image_catalog` list STALE; `fork()` UNVER.
- `data-storage.md`: avatar fallback OPEN; Phase 3 STALE; CASCADE claim STALE/contradictory; BlobStore premise stale.
- `chat-import-export.md`: XSS residual OPEN; body-size key STALE; scope UNVER.
- `lorebooks.md`: none; best-effort import note.
- `prompts.md`: scalar extensions OPEN; `/c` desire OPEN; `summaryPersona` OPEN; structured OPEN; `mature female` OPEN; "User" backfill UNVER; override store by design; L508 STALE; `parseVerdict` STALE.
- `llm-tasks-and-flows.md`: `lore_seeds` OPEN; story reroll OPEN; rerolls-only + mock OPEN; `summaryModelId`/near-twin product; L590/L591/count STALE; alias table re-trace.
- `zod-validation.md`: none; watch `openrouter-endpoints.ts:132`, `provider.ts:927` raw `res.json()`.
- `app-shell-and-navigation.md`: bell OPEN; collapse flash deliberate; gender theming parked; `bg-popover` latent; Chats badge/Gallery/`loading.tsx` UNVER.
- `token-usage-scenarios.md`: none; L48 STALE.
- `design-token-mapping.md`: Cat. 1/3/5/6/8/11 OPEN; rem flip OPEN; `og-styles.ts` OPEN; radius partial; 58 `@theme` tokens DONE.
- `url-redesign-backlog.md`: L117 Stripe sandbox OPEN; L136 guard scope OPEN; L90 studio skeleton half; `test:memory` failures UNVER.
- `ui-url-inventory.md`: `/p`/`/u` product; payments pagination OPEN; several STALE.
- `url-inventory.md`: §11 images feed speculative; many retired-path rows STALE.

### 3.7 `docs/features/`, `docs/testing/`, `docs/product/`, playbook, README
- `analytics-dashboard.md`: Phase-1 events STALE; `model_switched`/`chat_opened` OPEN; surfacing cards OPEN; Phase 2 UNVER.
- `behavior-tracking.md`: `topSearchTerms` OPEN; retention OPEN.
- `character-editing.md`: hard delete OPEN (partial); Phase 2 revisions OPEN; `character_id` snapshot-grained deliberate.
- `image-studio.md`: three STALE; 200 cap OPEN; CSAM UNVER.
- `community-inbox.md`: bell OPEN; `replied` OPEN; pagination/email/push deliberate.
- `community-forks-comments.md`: three STALE; Top/100 cap/persona change deliberate.
- `character-publishing.md`/`remix.md`/`gallery.md`: many STALE; `chat_started_count` dedupe OPEN; `split_part` index OPEN; arrow-key paging / shelf cap deliberate.
- `community-browse.md`/`favorites-and-views.md`: `/favorites` STALE; `pruneEntityViews` OPEN; Discover star OPEN; `/t` controls deliberate.
- `community-moderation.md`: audit browser / index / desktop-only STALE; escalation / caps deliberate.
- `community-social.md`/`profile.md`/`persona-publishing.md`/`publish-to-discover.md`: STALE; R2/purge UNVER.
- `community-share-and-og.md`: sitemap index OPEN; OG stat / `entity_shared` deliberate.
- `discord-growth.md`: welcome-email lines STALE; re-engagement OPEN; seen flag OPEN; perks product; 8 events DONE; invite URL UNVER.
- `discover-page.md`, `humane-urls.md`: none.
- `visual-triage.md`: broken/degraded 0 open; ~75 cosmetic open (VT-008/013/049/064/067 confirmed); H-25 `init: true` OPEN; touch baselines OPEN.
- `visual-regression.md`: pointer table STALE; items 18/19/22 STALE; items 8/11/12/13/15/21/23 OPEN.
- `visual-program-report.md`: raw session token OPEN (security); "9 open" STALE; LFS / CI update job / 1-worker / 770 MB OPEN.
- `visual-decisions.md`: D17 flakes UNVER.
- `mobile-a52-findings.md`: M-1..17 fixed; M-14 cast UNVER; archived one-per-row / 26 px chips left on purpose; sheet bar STALE.
- `mobile-native-sessions.md`: complete; keyboard checklist UNVER; taste calls owner.
- `device-checklist.md`: never recorded.
- `product/*.md`: Plan rail planned; Venice open questions research; others none.
- `feature-playbook.md`: none. `README.md`: origin-lockdown OPS; S1/§3.4/Playwright pointers STALE; owner decisions OPEN; URL items 6/8 OPEN; three ⚠ audits OPEN; CSAM UNVER.

---

## 4. Suggested order of attack

Follows the §1.0 ranking. Day one is "start every long-lead item and land every
ten-minute item"; the rest is in order.

1. **Owner, today:** pick the CSAM vendor (**L19**) and decide the image-launch
   posture that **O1** turns on (fill the R2/Stripe-pk/NOWPayments/restic keys, or
   downgrade the R2 rule behind an explicit off switch). Both set the launch date.
2. **Engineer, today, under an hour total:** ~~**O2** run the ufw script and flip
   the doc status~~ ✅ 2026-10-08 (Hetzner Cloud Firewall); **S5/L7** the two one-liners (`isBrowsableTag` on `/t/[tag]`,
   `displayTags()` in OG); **O4** Reply-To; **S1** three `markImported` calls +
   the isolation test.
3. **S6** flag → moderation queue (one UNION leg per published table, EXPLAINed).
4. **L1 / L2 / L5** — the first legal slice, already runbooked: legal hold (also
   what the L19 quarantine path lands on), logged-out `/report` with the 48 h
   clock, the AI-disclosure component. Then the full **S5/L7** viewer predicate.
5. Cutover. Everything above is P0; nothing below holds it.
6. **M1 + M9** the two per-long-chat leaks (reserve leg in `reserveTurn`; min-clamp
   then pin `summaryModelId`); **O6** off-site/PITR backups before real ledgers.
7. **S3** opaque session ids; **S2** SSRF resolve-then-pin; **D1** erase
   `studio_turn` + `character_card_label`; **M11** second OpenRouter credential;
   **O3** fix the cron service name.
8. **M2 / M3 / D7 / D2** the small studio and image seams (credential before
   reserve, reaper lease term, override inside the lock, schedule
   `pruneEntityViews`).
9. **M13** + §2: one doc-hygiene pass striking stale rows, starting with the
   inverted margin-watch paragraph; fold **L6** into the same pass.
10. The remaining P1 rows in §1.0 order.
