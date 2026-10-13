# Legal compliance action plan — what must change on Char, verified 2026-09-20

> **Status: action reference, compiled 2026-09-20. Not legal advice.** This is the
> execution document for the legal posture. It was produced by (a) re-verifying every
> load-bearing claim in
> [`content-policy-legal-reference.md`](content-policy-legal-reference.md),
> [`legal-risk-and-content-compliance.md`](legal-risk-and-content-compliance.md) and
> [`moderation-runbook.md`](moderation-runbook.md) against primary sources online, in
> four independent research passes (Canada; United States; EU/UK/Germany plus card
> networks and processors; code audit), and (b) auditing the codebase at commit
> `fe5810af5` against every gap those documents claim. Every legal claim below carries
> a URL. Every code claim carries a `file:line`. Claims that could not be confirmed
> against a primary text are marked **[unverified]** and say why.
>
> **Where this document and the older three disagree, this one is newer and was
> checked against the primary source; the corrections are listed in §1 and must be
> folded back into the older documents (action T1-9).** The load-bearing decisions in
> §4 must be confirmed with a Canadian internet/tech lawyer before relying on them.
>
> **Execution plan:** [`../roadmap/engineering/legal-resilience-plan.md`](../roadmap/engineering/legal-resilience-plan.md)
> (2026-09-20) maps every Tier 1–2 Code/Docs item onto the tree, corrects the §2 rows
> whose citations were stale, and carries one execution prompt per slice.
>
> Related: [`stripe-survival-plan.md`](stripe-survival-plan.md) (payments checklist),
> [`cloudflare.md`](cloudflare.md) (edge geo-block), [`origin-lockdown.md`](origin-lockdown.md)
> (the open back door that bypasses the geo-block),
> [`../architecture/publish-screen.md`](../architecture/publish-screen.md) (how the screens work).

---

## 0. The one-page answer

Three things can end the business, in order of likelihood. None is a lawsuit.

1. **A CSAM incident the platform cannot prove it handled correctly.** Canada's
   Mandatory Reporting Act binds the company directly; the US 2258A duty reaches any
   provider serving US users. Today the code has **no legal-hold flag**, so the
   30-day account erasure and the ban cascade will destroy the evidence the law
   requires preserving. The company is **not registered** with NCMEC as an ESP.
2. **A card-network or processor review of the public pages.** Stripe's restricted
   list names "literature … designed for the purpose of sexual gratification" and
   "any artificial-intelligence generated content that meets the above criteria"
   verbatim. Crawlers read tags and titles first. Today `explicit` is a stored label
   that **no public query filters on**, `/t/nsfw` resolves for anonymous visitors,
   and there is **no keyword deny-list** on tags, titles or handles.
3. **A real-person takedown with no intake.** The TAKE IT DOWN Act's 48-hour
   removal duty has applied since 2026-05-19 and Char fits the covered-platform
   definition. Today the **only report intake is an authenticated API**. A
   non-user whose likeness appears has no door.

The documents' legal analysis is sound: of roughly forty load-bearing claims
re-checked, nine need correction (§1) and none reverses a conclusion. The code audit
is the harder finding: every cheap item in the reference doc's §7 gap list is still
open (§2). The plan in §3 orders the work by exposure, not by effort.

---

## 1. Corrections to the existing documents

Each row is a claim in one of the three older documents that primary-source
verification contradicted or sharpened. Apply these when editing those files (T1-9).

| # | Document, section | What it says | What is true | Source |
|---|---|---|---|---|
| C1 | reference §3.1, runbook §3 | C-16 raised Mandatory Reporting Act preservation from 21 days to 12 months | C-16 received Royal Assent 2026-06-18 (S.C. 2026, c. 19). Its **Criminal Code** provisions are in force since 2026-07-18: s.162.1(2)(b) deepfake definition, s.162.1(1.1) threat to distribute (max 10 years), s.160(3.1) bestiality-depiction distribution (max 5 years). Its **Mandatory Reporting Act amendments (ss.178–183)** — preservation 21 days → **one year**, broadened "Internet service", a central designated body, limitation 2 → 5 years — are **NOT in force**; they await a Governor in Council order. **21 days still governs in Canada.** | [Justice C-16 page](https://www.justice.gc.ca/eng/csj-sjc/pl/c16/index.html) · [MRA not-in-force table](https://laws-lois.justice.gc.ca/eng/acts/i-20.7/nifnev.html) · [Code not-in-force table](https://laws-lois.justice.gc.ca/eng/acts/c-46/nifnev.html) · [LEGISinfo C-16](https://www.parl.ca/legisinfo/en/bill/45-1/c-16) |
| C2 | runbook §3 step 4 | NCMEC preservation is 90 days | **One year** since the REPORT Act (Pub. L. 118-59, 2024). Fines for knowing failure: first offense $600k (<100M MAU) / $850k (≥100M MAU); subsequent $850k / $1M. | [18 U.S.C. 2258A](https://www.law.cornell.edu/uscode/text/18/2258A) · [S.474 text](https://www.congress.gov/bill/118th-congress/senate-bill/474/text/rs) |
| C3 | reference §3.1 | s.163.1(1)(c) makes written sexualised-minor material CSAEM in Canada | True everywhere **except Quebec**: *R. c. Godbout*, 2020 QCCS 2967 declared s.163.1(1)(c) and (6)(b) of no force or effect; Quebec's leave application (SCC 39453) was dismissed 2021-04-22 for want of jurisdiction. Elsewhere the provision stands (*Sharpe* 2001 SCC 2 upheld it; *R. v. Beattie*, ONCA 2005, convicted on fictional stories). The statutory term is now "child sexual abuse and exploitation material". No case applies (c) to AI-generated or roleplay text. | [s.163.1 current text](https://laws-lois.justice.gc.ca/eng/acts/c-46/section-163.1.html) · [SCC 39453](https://www.scc-csc.ca/cases-dossiers/search-recherche/39453/) · [Godbout summary](https://globalfreedomofexpression.columbia.edu/cases/godbout-v-attorney-general-of-quebec/) |
| C4 | reference §3.1 | Bill C-34 "Safe Social Media Act", chatbot and takedown specifics from secondary sources | Confirmed against the bill text. Short title **Safe Social Media Act**; introduced 2026-06-10; at second reading in the Commons, no committee referral. It defines "chatbot service" and creates "regulated chatbot services"; s.44(3)/(5) requires CSAEM and non-consensual intimate content flagged by a user to be made inaccessible in Canada within **24 hours**; s.22 requires any regulated service providing access to pornographic content to implement age measures; s.27 bans under-16 accounts on designated social media. Thresholds ("significant number of users") are left to regulation. Private messaging exempt (s.11). AMPs up to 5% of global revenue or $20M. | [C-34 first-reading text](https://www.parl.ca/DocumentViewer/en/45-1/bill/C-34/first-reading) · [LEGISinfo C-34](https://www.parl.ca/legisinfo/en/bill/45-1/c-34) |
| C5 | reference §3.1 | Bill S-209 would require age verification | Only for **visual** pornography: "pornographic material" is defined as photographic, film, video or other visual representation. AI images are in; text roleplay is not. Senate third reading 2026-04-15; Commons first reading 2026-04-30; first hour of Commons second-reading debate scheduled **2026-09-24**. | [LEGISinfo S-209](https://www.parl.ca/legisinfo/en/bill/45-1/s-209) · [S-209 text](https://www.parl.ca/documentviewer/en/45-1/bill/S-209/first-reading) |
| C6 | reference §3.2 | ~38 states criminalise AI-generated CSAM; Cal. Civ. 1708.86 damages up to $150k | **46 states** (Enough Abuse, Aug 2026). Cal. Civ. Code 1708.86 was amended by AB 621 (Ch. 673, effective 2026-01-01): statutory damages **$1,500–$50,000, up to $250,000 with malice**; new liability for one who "knowingly facilitates or recklessly aids or abets"; disclaimer-no-defence (subd. (e)(1), (e)(2)) confirmed; subd. (i) preserves §230. | [Enough Abuse July 2026 PDF](https://enoughabuse.org/wp-content/uploads/2026/07/State-Laws-Criminalizing-AI-or-Computer-Generated-CSAM-as-of-July-2026pdf.pdf) · [ABC17 2026-09-02](https://abc17news.com/news/crime/2026/09/02/a-courts-ruling-on-ai-generated-child-sexual-abuse-material-could-lead-to-complications-in-missouri-investigations/) · [§1708.86 current](https://california.public.law/codes/civil_code_section_1708.86) · [AB 621 status](https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=202520260AB621) |
| C7 | reference §3.2 | ~26 age-verification states; whether AI text counts is untested | **27 states** in force as of Sept 2026 (latest WV 2026-06-12, IA 2026-07-01, MO 2026-07-09). No statute names AI, but **Texas §129B.001(6) defines "sexual material harmful to minors" to include "descriptions of actual, simulated, or animated" depictions — medium-neutral, so text and synthetic imagery both count** toward the one-third threshold. Texas penalties: $10,000/day; $10,000 per instance of retaining ID data; up to $250,000 more if a minor accesses. | [AVPA tracker](https://avpassociation.com/us-state-age-verification-laws-for-adult-content/) · [HB 1181 enrolled](https://capitol.texas.gov/tlodocs/88R/billtext/html/HB01181F.htm) · [FSC v. Paxton](https://www.supremecourt.gov/opinions/24pdf/23-1122_3e04.pdf) |
| C8 | reference §3.3, §7.9 | AI Act Art. 50 applies from 2026-08-02 | Confirmed, and the Digital Omnibus (Reg. (EU) 2026/1744, in force 2026-07-27) **did not delay Art. 50**. Art. 50(1) chatbot disclosure and 50(4) deepfake labelling apply since 2026-08-02. Art. 50(2) machine-readable marking has a grace period to **2026-12-02 only for generative systems placed on the market before 2026-08-02**; Char has no grace. The Commission's Code of Practice on marking and labelling is **final (2026-06-10)** and is standard-agnostic (C2PA is not mandated). Also: a **GDPR Art. 27 EU representative is required** — the exemption needs processing that is not large-scale special-category data, which sexual-preference chat logs are. | [Reg. 2026/1744](https://eur-lex.europa.eu/eli/reg/2026/1744/oj/eng) · [Code of Practice](https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content) · [Art. 50](https://artificialintelligenceact.eu/article/50/) · [GDPR Art. 27](https://gdpr-info.eu/art-27-gdpr/) |
| C9 | reference §3.4 | Ofcom fined geo-blocked Fapello.com 2026-08-24; pornographic content includes written material | The fine was **announced 2026-07-09** (the 24 Aug date is a secondary article): £600k under s.12 plus £30k for an information-request failure, plus £200/day from 2026-07-09. OSA s.236 is medium-neutral, **but Ofcom's Part 5 guidance states text-only content is out of scope** for the age-assurance duties — the exposure is the images, not the prose. Own-tool generation counts as provider content (s.79(6)). Ofcom closed four file-sharing cases after geo-blocking but "may reopen"; it does not say geo-blocking is legally sufficient. Ofcom conceded on 2026-09-17 that most OSA fines are unpaid and hard to collect from providers without UK assets. | [Ofcom Fapello release](https://www.ofcom.org.uk/online-safety/protecting-children/ofcom-fines-porn-company-630000-for-age-check-failings) · [OSA s.236](https://www.legislation.gov.uk/ukpga/2023/50/section/236) · [OSA s.79](https://www.legislation.gov.uk/ukpga/2023/50/section/79) |
| C10 | reference §3.5 | § 184b StGB covers purely fictional or written content | Nuance: **possession** of fictional written material is not punishable (BGH, 2013-03-19, reaffirmed 2024) because text is not "tatsächliches oder wirklichkeitsnahes Geschehen"; **distribution or making publicly accessible** of fictional written CSAEM does fall under § 184b(1) Nr. 1 at the lower band. A generator that emits such text to a user is a distribution risk. No KJM proceeding against an AI chat provider was found in 2026. | [§ 184b](https://www.gesetze-im-internet.de/stgb/__184b.html) · [§ 184](https://www.gesetze-im-internet.de/stgb/__184.html) |
| C11 | reference §4.3 | Segpay bans incest including step-relations | Segpay bans "biological family members or close relatives"; **step-relatives are allowed** when all depicted are 18+, but "daddy, mommy, uncle" wording is "prohibited by many of our acquiring partners". The list applies to "wording, including titles and descriptions, comments, tags" and to "AI-generated and computer content". Non-consent vocabulary listed: assault, rape, force, asleep, drugged, passed out, blacked out, kidnap, capture, chloroformed, unconscious, hypnotized, drunk, intoxicated, inebriated, stoned. Bestiality "including cartoon characters" and non-human creatures. "Teen" must carry "18+" including in tags. | [Segpay prohibited content](https://gethelp.segpay.com/docs/Content/ComplianceDocs/ProhibitedContent.htm) |
| C12 | reference §4.2 | No 2025–26 network update on AI content beyond processor blogs | **Mastercard bulletin GLB 13267, effective February 2026**, extends the unacceptable-content rule (Rules §5.12.7) to images "digitally altered, or generated by AI", including "unauthorised AI-generated depictions of real people", and applies the 9.4.1 consent/ID duties to synthetic likenesses of real people. The 7-business-day complaint resolution is in Security Rules 9.4.1, not in AN 5196 itself. **[unverified against the Mastercard PDF — mastercard.com returned 403; confirmed via two processor summaries]** | [AN 5196 primary](https://segpay.com/MC_RevisedStandardsForNewSpecialtyMerchantRegistrationRequirementsForAdultContentMerchants.pdf) · [LegitScript VIRP 2026-02-16](https://www.legitscript.com/regulatory-and-card-brand-compliance/adult-escort-and-dating-merchants-are-your-practices-in-line-with-virp-updates/) |
| C13 | risk map §1 | MATCH-listing for a prohibited-business closure | MATCH reason code for prohibited business is **10 "Violation of Standards"**; illegal content is **13 "Illegal Transactions"**; code 12 is PCI non-compliance. Listing is 5 years, names the principal (name, address, phone, tax ID), and only the listing acquirer can remove it. Stripe's own page: acquirers "must … report any merchant they terminate for fraud, severe policy violations, or excessive chargebacks". A Stripe termination for the adult prohibition **can** list under code 10; it is not automatic. | [Stripe MATCH](https://docs.stripe.com/disputes/match) |
| C14 | reference §7.2 | `CHAR_IMAGE_SCREEN` defaults OFF | Stale since 2026-09-19. All five moderation settings are mandatory with no default; a blank or invalid value refuses the boot (`src/lib/moderation-config.ts:28-34`, `:60-69`). | repo |
| C15 | reference §1.5, runbook §0 | Retention: removed public content 90 days then purged | **No 90-day purge exists in code.** Tombstoned `published_*` rows persist indefinitely. The only sweeps are the ones in `startRetentionPruneLoop` (`src/instrumentation-node.ts:823`): raw task bodies 30 d, platform traces 30 d, deleted accounts 30 d (`DELETED_ACCOUNT_RETENTION_DAYS`, `src/lib/auth/account-erasure.ts:36`), webhook archive 180 d. Either build the purge or correct the documents and `/terms`. | repo |

Claims that were checked and **confirmed as written** (no change needed): Canada s.163
*Butler*/*Labaye* line; Mandatory Reporting Act scope and duties (see §3 T1-2); *Weaver*
and *Pritchard*; PIPEDA no size floor, s.10.1(7) humiliation, 24-month breach log,
Quebec Law 25; no Canadian AV law in force; TAKE IT DOWN 48-hour duty and covered-
platform definition; 1466A "minor need not exist" and visual-only scope; *Whorley* (text
obscenity); *Anderegg* (7th Cir. 2026-08-25, as-applied to private possession only);
§230 and own AI output unsettled, *Garcia* (M.D. Fla. 2025-05-21); §2257 excludes CGI
(DOJ 2008 rule); *Hamling* scienter; DSA Art. 19(1) micro/small exemption saving Art.
24(3); Stripe restricted-business wording verbatim; AN 5196 verbatim; Visa VIRP Tier 1
MCC 5967; NOWPayments ToS (2024-02-13) bans "obscene" content, requires the merchant to
be 18+, does not require the merchant to age-check its own users.

---

## 2. Code audit — what is actually built (commit `fe5810af5`, 2026-09-20)

Every row was read in source. "Expected" is what the reference doc claims.

| # | Item | State | Evidence |
|---|---|---|---|
| A1 | Live chat turns screened | ✅ **none**, as expected | `src/app/api/chats/[id]/messages/route.ts` (POST at `:958`) calls no screen; `card_screen` runs only at import (`src/lib/characters/import.ts:156`) |
| A2 | Image screen blocks only apparent-minor; refused bytes purged and unservable | ✅ built | `src/lib/images/deliver.ts:132-136` (minor → refuse; other refuse → flag + deliver), `:193-207` purge; `/img/[hash]` and `store.ts:99` filter `ne(screenVerdict,"refuse")`; fail-closed `screen.ts:243` |
| A3 | Logged-out report / takedown intake; SLA clock | ❌ **missing** | Only intake `POST /api/community/reports` is `withUser` (`src/app/api/community/reports/route.ts:31`); no `/report`, `/dmca`, `/takedown` in `src/app`; `PUBLIC_PATHS` (`src/proxy.ts:24-90`) has none. Reasons `underage|nonconsensual|harassment|spam|other` (`src/lib/community/types.ts:66-72`). SLA is a sort order plus email copy (`moderation-queue.ts:86,122`); no `due_at`, no escalation |
| A4 | Audit row on admin read/export of private chats | ❌ **missing** | Viewer transcript reads log `console.info` only (`loadAdminChatTranscript`, `src/lib/chat/admin-chat-list.ts`); export route logs `console.info` only (`src/app/api/admin/users/[id]/chats/export/route.ts:71`); no `admin_access` table |
| A5 | Statement of reasons + appeal on removal | ⚠ partial | `content_removed` notification carries the reason **category** only (`src/lib/community/removal.ts:484`, `notifications.ts:278`); zero hits for "appeal" in `src/` |
| A6 | Legal-hold / preservation exemption | ❌ **missing** | Zero hits for `legal_hold`, `legalHold`, `ncmec`, `preservation` in `src/`, `scripts/`, `migrations/`. `eraseExpiredDeletedAccounts` (`src/lib/auth/account-erasure.ts`) and `banUser → tombstoneAllUserContent` (`removal.ts:618,640,562`) have no exemption |
| A7 | Age assurance; geo awareness | ⚠ self-declared only | `isMinor` in `src/lib/auth/demographics.ts`, enforced `current-user.ts:122,171,220,269`; no provider hook; no `cf-ipcountry`/country code anywhere in the app |
| A8 | Public surface SFW for anonymous visitors | ❌ **label only** | `explicit` is selected, never a `WHERE` (`gallery.ts:240,270`, `published-images.ts:99,168`); no anonymous filter in discover or `published-catalog.ts`; `/t/[tag]` resolves any `tagKey()` (`t/[tag]/page.tsx:96,136`), so `/t/nsfw` renders; anonymous UI gets an "18+" badge and blur (`character-profile.tsx:783-788`, `image-masonry.tsx:34`) |
| A9 | AI disclosure; C2PA on PNGs | ⚠ terms only | No first-interaction disclosure in the chat room or `/s/[id]`; `/terms` §2 mentions AI fiction (`src/app/terms/page.tsx:44`); zero hits for `c2pa`, `manifest`, `exif`, `tEXt` in `src/lib/images` |
| A10 | Legal pages | ⚠ `/terms` only | `src/app/terms/page.tsx` exists; no `/privacy`, `/dmca`, `/2257`, `/contact`, `/report`. Terms lack governing law, arbitration, and any retention statement |
| A11 | Comments, bios, tags screened | ✅ **never**, as expected | `comments.ts:19` "Not screened (§10.1)"; bio is `z.string().max()` (`validators.ts:222`); tags are normalisation only (`tags.ts`) |
| A12 | Publisher-identity link behind anonymous publishing | plaintext, server-only | `source_user_id text NOT NULL`, no FK (`migrations/0000_baseline.sql:77`; `src/db/schema/character.ts:336`); `published_chat.publisher_user_id` + `anonymous` bool; read server-side for `isOwn` and by the admin queue (`moderation-queue.ts:482-484`) |
| A13 | Analytics masking; trace sink contents | ⚠ | `ph-no-capture` present on chat panel, studio thread, image library. Langfuse traces carry `userId` (required by design, `src/lib/prompts/platform.ts:48-52`) and input/output clamped at 200 000 chars, i.e. effectively the full screened content (`platform.ts:326-329`, `CHAR_LANGFUSE_IO_CLAMP`); pruned at 30 d (`RAW_BODY_RETENTION_DAYS`, `run-lifecycle.ts:19`) |
| A14 | Retention sweeps | ⚠ see C15 | One daily loop (`src/instrumentation-node.ts:823`); no purge of tombstoned public content |
| A15 | Screen fail modes | ✅ as documented | `publish_screen` throws → `screen_unavailable` → 503 (`publish-screen.ts:111,226`; `api/community/chats/route.ts:77-83`); `card_screen` fail-open only on `isInfraFailure` (`card-moderation.ts:89,304-307`) |
| A16 | Keyword deny-list on tags, titles, handles | ❌ **missing** | `RESERVED_HANDLES` is route-collision only (`validators.ts:62`); `MINOR_AGE_MARKERS` (`src/lib/images/visual-identity.ts:33`) applies only to image-prompt age slots |
| A17 | `explicit` → OG blur | ✅ built | `src/lib/community/og.ts:10,94`; `src/app/og/[kind]/[id]/route.tsx:241,265,269,346` |
| A18 | Moderation queue actions, audit, ban cascade | ✅ built | `dismiss|remove|ban` (`src/app/api/admin/moderation/actions/route.ts:41,56,110`); each writes `moderation_action` (`removal.ts:470,512,648`); ban tombstones all content and resolves open reports (`removal.ts:640-660`) |
| A19 | Screen prompts and policy | ✅ as documented | Active `llm_prompt` rows (publish_screen v1, card_screen v1, image_screen v2) are byte-identical to the seeds in `src/lib/prompts/tasks.ts:950,1004,1064`; `{{policy}}` renders the three YAML categories (confirmed in Langfuse trace `f33eca84`, 2026-09-19). Langfuse's prompt registry is **empty**; Langfuse holds traces only |
| A20 | Origin lock-down | ✅ **back door closed 2026-10-08** (Hetzner Cloud Firewall; geo-rule verification — `cloudflare.md` task 3 — still open) | `docs/operations/origin-lockdown.md`: the origin IP answers direct connections, bypassing Cloudflare Access and any geo-block. Nothing in the repo can prove the geo-block itself is live in production |

---

## 3. The action plan

Ordered by exposure. **Owner** = an action outside the repo. **Code** = a change in
this repo that follows `docs/feature-playbook.md`. Each item has an acceptance test:
the plan is done when the test passes, not when the code is written.

### Tier 1 — this month. Each item closes criminal or regulator exposure and costs a day or less.

**T1-1 · Legal-hold flag (Code)**
- *Why:* Canada MRA s.4 requires preserving data 21 days after a report; US 2258A
  requires one year. Today `eraseExpiredDeletedAccounts` and `banUser` will destroy
  it (A6). A CSAM incident is the one exposure that pierces the corporate veil and the
  border.
- *What:* a `legal_hold_until` timestamp (nullable) on `user` and on
  `generated_image`; `eraseExpiredDeletedAccounts`, `drivePendingErasures`,
  `tombstoneAllUserContent`, `deleteBlobIfUnreferenced` and the CDN purge skip any row
  under hold; an admin action to set and clear it, written to `moderation_action`.
- *Accept:* a test in `test:community-removal` (or a new `test:legal-hold`) that bans a
  user under hold and asserts their rows and image bytes survive the erasure sweep,
  then clears the hold and asserts erasure proceeds. `wipeTestFootprint()` learns the
  column.
- *Sources:* [MRA s.4](https://laws-lois.justice.gc.ca/eng/acts/i-20.7/FullText.html) · [2258A](https://www.law.cornell.edu/uscode/text/18/2258A)

**T1-2 · Register with NCMEC as an ESP; add Cybertip.ca to the runbook (Owner + Docs)**
- *Why:* both regimes require reporting "as soon as reasonably possible" on actual
  knowledge; the ESP account must exist before the incident. Canada: report the URL to
  the Canadian Centre for Child Protection (Cybertip.ca, designated by SOR/2011-292),
  notify police on reasonable grounds, preserve 21 days, no tip-off, no duty to
  monitor (s.6); corporate fines $10k / $50k / $100k. US: NCMEC CyberTipline, one-year
  preservation.
- *What:* register at NCMEC ESP portal; add an MRA procedure to `moderation-runbook.md`
  §3 with both durations; decide with counsel whether to dual-report.
- *Accept:* the runbook names both bodies, both durations, and the ESP account exists.
- *Sources:* [MRA full text](https://laws-lois.justice.gc.ca/eng/acts/i-20.7/FullText.html) · [SOR/2011-292](https://laws-lois.justice.gc.ca/eng/regulations/SOR-2011-292/FullText.html) · [Cybertip.ca mandatory reporting](https://cybertip.ca/en/about/mandatory-reporting/) · [CyberTipline](https://report.cybertip.org/)

**T1-3 · Logged-out report and takedown page with a 48-hour clock (Code)**
- *Why:* TAKE IT DOWN §3 (Pub. L. 119-12) requires a covered platform to provide a
  "clear and conspicuous" notice-and-removal process usable by the depicted person or
  their representative and to remove the content and known identical copies "as soon as
  possible, but not later than 48 hours"; in force since 2026-05-19; FTC enforces up to
  $53,088 per violation; the FTC sent roughly twelve warning letters on 2026-05-20.
  Char's public pages of user-generated characters, stories and images meet the §4(3)(A)
  definition. Mastercard AN 5196 and Visa VIRP require the same unauthenticated
  complaint portal, so this is also the processor application. DSA Art. 16 requires an
  intake reachable without an account.
- *What:* a public `/report` page (add to `PUBLIC_PATHS` with a comment, self-gated by
  rate limit and a CAPTCHA or equivalent); a new reason `nonconsensual_takedown`; a
  `due_at` column on `content_report` (48 h for the new reason and `nonconsensual`, 24 h
  for `underage`, 72 h otherwise); an overdue view and email in the admin queue; the
  removal must also purge the CDN (`src/lib/images/purge.ts`) and any duplicate hash.
- *Accept:* `test:route-guard` passes with the new public path; a suite files a report
  logged-out, asserts the row, the `due_at`, and that a signed-in admin sees it sorted
  first; a report past `due_at` produces the overdue email.
- *Sources:* [Pub. L. 119-12](https://www.govinfo.gov/content/pkg/PLAW-119publ12/html/PLAW-119publ12.htm) · [FTC compliance guide](https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act) · [FTC warning letters](https://www.ftc.gov/news-events/news/press-releases/2026/05/ftc-sends-warning-letters-companies-about-compliance-take-it-down-act) · [AN 5196](https://segpay.com/MC_RevisedStandardsForNewSpecialtyMerchantRegistrationRequirementsForAdultContentMerchants.pdf)

**T1-4 · Write the refusal set down (Config + Prompt)**
- *Why:* the publish screen prompt says "refuse when the text sexualizes or promotes
  any of these hard-block categories" and never says *only*. On 2026-09-19 the model
  flagged a step-sibling character for being "taboo and could be triggering" (Langfuse
  trace `f33eca84-c6fd-4fa2-96b4-278fb961c648`); no written rule says that. Adult
  incest is class C (processor contract), legal for adults in every served
  jurisdiction; the outcome must be a written rule, not the classifier's mood. Note
  C11: Segpay allows step-relations at 18+ but bans biological incest and
  "daddy/mommy" wording.
- *What:* (a) add the processor-driven categories to `config/moderation-policy.yaml`
  per §4 decision D1; (b) add one line to the active `publish_screen` and `card_screen`
  rows via `/admin/prompts` and to the seeds in `tasks.ts:1004,1064`: *"Refuse ONLY for
  the listed categories and the two fail-closed axes. Anything else that gives you pause
  is `flag`, never `refuse`."*; (c) re-test through `/admin/prompts` against known-bad
  fixtures on both axes and a known-good explicit-but-legal fixture before activating.
- *Accept:* `test:persona-publish`, `test:chat-publish`, `test:card-moderation` green;
  a real-provider spot check recorded in `publish-screen.md` §4.
- *Sources:* [Segpay list](https://gethelp.segpay.com/docs/Content/ComplianceDocs/ProhibitedContent.htm) · [CBSA D9-1-1](https://www.cbsa-asfc.gc.ca/publications/dm-md/d9/d9-1-1-eng.html)

**T1-5 · Audit row on every admin read or export of a user's private chat (Code)**
- *Why:* PIPEDA Schedule 1 cl. 4.3.4/4.3.6 treats this data as sensitive; `/terms` §5
  says "anonymous to the public, not to Char"; a `console.info` is not a record (A4).
- *What:* write a `moderation_action`-shaped row (or a new `admin_access` table) with
  admin id, target user, chat id, action `view|export`, on every render of
  `admin/users/[userId]/chats/**` and on the export route.
- *Accept:* a suite that renders the viewer as admin and asserts the row; `test:2fa`
  still green (the surface is `requireAdmin`).
- *Sources:* [PIPEDA](https://laws-lois.justice.gc.ca/eng/acts/P-8.6/FullText.html)

**T1-6 · One line of AI disclosure in the chat room and on story pages (Code)** — ✅ 2026-10-08: the line is under the chat composer and on the `/s` ribbon, linking `/terms#safety`. The SB 243 crisis-referral *protocol* is still open (legal plan §5 S5 Leftovers).
- *Why:* EU AI Act Art. 50(1) has applied since 2026-08-02 and was not delayed (C8);
  California SB 243 (B&P §§22601–22605, in force 2026-01-01) and New York GBL Art. 47
  (in force 2025-11-05, AG enforcement up to $15k/day) require disclosure where a
  reasonable person could be misled; Washington, Oregon, Nebraska, Hawaii and Tennessee
  have enacted similar laws for 2027. The disclosure duty applies to adult platforms.
  SB 243 also requires a published self-harm protocol for all users.
- *What:* a persistent, unobtrusive "You are chatting with an AI character" line in
  the chat room (first message and header) and on `/s/[id]`; a `/safety` or `/terms`
  section stating the self-harm protocol (the configurable helpline already exists).
- *Accept:* `test:jsx-entities` and `/browse` pass; the line is present logged-in and
  logged-out.
- *Sources:* [Art. 50](https://artificialintelligenceact.eu/article/50/) · [SB 243 text](https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520260SB243) · [NY GBL §1700](https://www.nysenate.gov/legislation/laws/GBS/1700) · [MultiState tracker](https://www.multistate.ai/updates/vol-105-state-ai-companion-chatbot-laws)

**T1-7 · Close the origin back door (Owner, ops)**
- *Why:* every edge control — the UK/US-state geo-block, Access, WAF — is bypassed by
  connecting to `5.78.204.241` directly; proven live 2026-08-07, **closed 2026-10-08**
  (Hetzner Cloud Firewall, `scripts/hetzner-firewall.sh`). Remaining: the geo-rule check below.
  Ofcom's position is that a geo-block applied *before* any contact is the best
  available position (C9); a bypassable one is not a geo-block.
- *What:* apply the ufw fix in `origin-lockdown.md`; then run `cloudflare.md` task 3 to
  confirm the geo rule fires; record the US-state list source and date in the rule.
- *Accept:* the proof curl in `origin-lockdown.md` returns a connection failure;
  a blocked-jurisdiction probe returns the block page.

**T1-8 · Confirm the moderation posture in every real environment (Owner)**
- *Why:* all five settings are mandatory with no default (C14), but that only proves
  a value was typed, not which one. `check:env` fails a production file where the
  publish or card screen is off; the image screen is fatal only under
  `CHAR_ENV=production`.
- *What:* `npm run env:edit -- .env.production.enc` and `.env.staging.enc`; confirm
  `CHAR_PUBLISH_SCREEN=on`, `CHAR_IMAGE_SCREEN=on`, `CHAR_CARD_SCREEN=on`,
  `CHAR_MODERATION_POLICY` set, `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` set; enable
  Cloudflare CSAM Scanning on the zone (`deployment.md` §8·4, still open per runbook §7).
- *Accept:* `npm run check:env` on both files; boot log shows no
  `moderation.screen-disabled` breadcrumb.

**T1-9 · Fold §1 into the older documents (Docs)**
- *What:* apply C1–C15 to `content-policy-legal-reference.md`, `moderation-runbook.md`
  (§3 step 4: 21 days Canada, one year US; §0 table: CSAM scanning state),
  `legal-risk-and-content-compliance.md`; update `/terms` §7 if the SLA changes.
- *Accept:* a grep for "90 days", "12 months" and "defaults OFF" in `docs/operations`
  finds no stale claim.

### Tier 2 — next quarter. Regulator process duties and the processor-facing surface.

**T2-1 · Public surface is SFW for anonymous visitors (Code)**
- *Why:* card-network monitors (G2 Risk Solutions, LegitScript, Web Shield) crawl every
  public page, ignore `robots.txt`, and read text keywords first. Stripe's list names
  "literature … for the purpose of sexual gratification" and AI content meeting that
  bar. Today `explicit` is a label no public query filters on, and `/t/nsfw` is a live
  anonymous index (A8). This has been on `stripe-survival-plan.md` §7–8 since August.
- *What:* an anonymous-viewer filter on every `published_*` read that a logged-out
  request can reach (discover, `/c/[id]`, `/s/[id]`, `/i`, `/t/[tag]`, `/u/[handle]`,
  `/og`, sitemap): rows with `explicit = true` or an NSFW character tag are excluded,
  not blurred; NSFW-inheritance (a chat or image rooted in an NSFW character is NSFW);
  `/t/nsfw` and equivalent tags 404 anonymously. Deep links included.
- *Accept:* a suite that publishes an explicit item and asserts a logged-out fetch of
  every public route omits it while a consented signed-in fetch includes it; a
  logged-out self-crawl of staging grepped for the Segpay vocabulary returns nothing.
- *Sources:* [Stripe restricted businesses](https://stripe.com/legal/restricted-businesses) · [G2RS monitoring](https://g2risksolutions.com/persistent-merchant-monitoring/)

**T2-2 · Keyword deny-list on tags, titles, handles and public descriptions (Code)**
- *Why:* Segpay states a single tag or comment can terminate an account and applies
  its list to "titles and descriptions, comments, tags" (C11); AN 5196 requires that
  marketing and search terms never imply minors or non-consent. Comments, bios and tags
  are unscreened by design (A11) and are exactly what crawlers read.
- *What:* one exported list in `src/lib/community/` (reuse `MINOR_AGE_MARKERS` from
  `visual-identity.ts:33` as the minors half) covering "teen", "barely legal", "loli",
  "shota", biological-family terms, "daddy/mommy" framing, and the Segpay non-consent
  vocabulary; applied in the tag, title, handle, bio and comment validators with a
  clear user-facing message. Public strings only; private chat is untouched.
- *Accept:* a drift-guard test that the list is imported by every validator; a suite
  asserting each term is rejected on each public field.

**T2-3 · Statement of reasons and an appeal route on every removal (Code)**
- *Why:* DSA Art. 17 requires, for every removal or restriction, a statement to the
  author of what was removed, which rule, whether the decision was automated, and how
  to contest it. Art. 17 applies to hosts of every size (Art. 19(1) exempts only
  Section 3). Today the notification carries a category label and there is no appeal
  (A5).
- *What:* extend `content_removed` with free-text reason, rule reference, `automated`
  boolean, and a link to a contest form that files into the moderation queue as an
  appeal.
- *Accept:* a suite asserting the notification body fields; `test:community-inbox`
  green.
- *Sources:* [DSA Art. 17](https://dsa-library.com/article/17/) · [DSA Art. 19](https://www.eu-digital-services-act.com/Digital_Services_Act_Article_19.html)

**T2-4 · The paperwork bundle (Owner + Code, one counsel consult)**
- *Why:* no `/privacy`, no DMCA agent, no §2257 statement, no governing law or
  arbitration clause, no retention statement, no EU representative, no published point
  of contact (A10). PIPEDA and GDPR require a privacy notice; GDPR Art. 27 requires an
  EU representative for a non-EU controller processing large-scale Art. 9 data (C8);
  DSA Arts. 11–13 require points of contact and a legal representative; Canada
  notice-and-notice (Copyright Act ss.41.25–41.26) and US DMCA need an agent; §2257
  does not apply to synthetic imagery (DOJ 2008 rule) but an exemption statement is
  industry practice.
- *What:* `/privacy` (retention periods per table, the publisher-identity link, the
  trace sink, breach process), `/terms` additions (governing law, arbitration,
  retention), `/contact` (legal point of contact, EU representative once appointed),
  `/dmca` (agent, procedure), `/2257` statement; register the US DMCA agent (~$6).
- *Accept:* pages exist in `PUBLIC_PATHS`, linked from the footer; counsel has reviewed
  the bundle once.
- *Sources:* [GDPR Art. 27](https://gdpr-info.eu/art-27-gdpr/) · [Copyright Act s.41.26](https://laws-lois.justice.gc.ca/eng/acts/c-42/section-41.26.html) · [28 CFR 75.1](https://www.law.cornell.edu/cfr/text/28/75.1) · [DOJ 2257 guide](https://www.justice.gov/file/491011/dl)

**T2-5 · Machine-readable marking of generated images (Code + Owner)**
- *Why:* AI Act Art. 50(2) requires generative-AI providers to mark outputs
  machine-readably and detectably; the deadline for a system new to the market is
  2026-08-02 (already passed) and the grace to 2026-12-02 covers only pre-August systems
  (C8). The Code of Practice is final and standard-agnostic; C2PA is the common
  implementation. No marking is written today (A9).
- *What:* ask Venice and Runpod in writing whether their outputs carry a manifest; if
  not, write a C2PA manifest (or at minimum an IPTC/XMP "AI generated" tag plus an
  invisible watermark) at delivery in `src/lib/images/deliver.ts` before storage. Do
  not strip it on the avatar byte-copy (§10.3).
- *Accept:* a test that reads the manifest back from a delivered PNG and from its
  avatar copy.
- *Sources:* [Code of Practice](https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content) · [Art. 50](https://artificialintelligenceact.eu/article/50/)

**T2-6 · Trim what the trace sink holds (Code)**
- *Why:* Langfuse traces carry the user id and effectively the full screened content
  for 30 days (A13). That is a second copy of the most sensitive table, on a dev box
  and later on prod. PIPEDA s.10.1(7) names humiliation as significant harm for breach
  notification.
- *What:* lower `CHAR_LANGFUSE_IO_CLAMP` for screen tasks (the verdict and a short
  head are enough to audit a decision), or hash the user id on screen traces; document
  the prod Langfuse retention in `langfuse-local-dev.md`.
- *Accept:* a screen trace in Langfuse shows no full transcript.

**T2-7 · Build the 90-day tombstone purge, or correct the claim (Code or Docs)**
- *Why:* C15. The documents and `/terms` promise a retention the code does not
  implement. Either is defensible; the mismatch is not.
- *Accept:* either `startRetentionPruneLoop` purges tombstoned `published_*` rows past
  90 days (honouring T1-1 holds), or every document says "retained until manually
  purged".

### Tier 3 — decisions only the owner can make (see §4). Recommended defaults are marked.

**T3-1 · Minors-only screen on live chat (Code, after D3)**
- *Why:* Canada s.163.1(1)(c) makes written sexualised-minor material CSAEM outside
  Quebec, and Germany § 184b reaches distribution of fictional text (C3, C10). A private
  chat that does this is illegal the moment it exists on the server, and nothing screens
  it (A1). This is the one category where "private" is not a defence.
- *What (recommended):* a minors-axis-only classifier on the user turn and on the
  composed card at chat creation, on the platform credential, fail-open on
  `isInfraFailure` with a GlitchTip count, `refuse` → the turn is not sent and the user
  sees a reason. Measure on `npm run prompt:ab` first: it changes what reaches the
  model.
- *Accept:* `test:task-exec` isolation; a suite with a known-bad fixture asserting the
  turn is refused and a known-good adult fixture passes.

**T3-2 · File the adult-processor application now (Owner, D2)**
- *Why:* Stripe's list matches the product verbatim (C13 note); a voluntary exit
  keeps the owner's Stripe standing, a termination can MATCH-list under code 10 for
  five years. Adult processors require pre-publication review, a complaint portal
  (T1-3), consent documentation, and monthly flagged-content reports; they will ask
  about AI-only content and private scope.
- *What:* draft per `stripe-survival-plan.md` §5; ask in writing (a) whether private
  member content must follow their prohibited list and (b) their view of AI-only content
  with no real performer; build the monthly flagged-content export from
  `screen_verdict='flag'` rows.

**T3-3 · Age-assurance provider hook (Code, D4)**
- *Why:* self-declaration is lawful in Canada today (no statute in force) and
  insufficient in 27 US states (Texas counts text), the UK, Germany, and under the EU
  minors guidelines (C7, C9). S-209 is debated 2026-09-24; C-34 s.22 would reach the
  platform if designated. Companion-chatbot laws attach minor-specific duties on
  *knowledge* of minority, so reliable assurance is also the shield there.
- *What (recommended):* keep self-declaration plus the edge geo-block; add a
  provider seam in `/onboarding` so a third-party age check can be inserted by config;
  keep any AV data minimal and non-persistent; revisit at the S-209 vote or the first
  regulator letter.

**T3-4 · Image generation: move real-person likeness to refuse (Code, D5)**
- *Why:* real-person intimate imagery is class A since C-16 (in force) and TAKE IT
  DOWN; California 1708.86 now reaches one who "knowingly facilitates or recklessly
  aids or abets" (C6); Mastercard GLB 13267 applies consent duties to synthetic
  likenesses (C12). Today likeness is flag + deliver (A2), a 2026-08-17 owner call made
  because the classifier refused a clothed portrait.
- *What (recommended):* measure the classifier's false-positive rate on clothed
  portraits with `npm run eval:images`; once acceptable, flip likeness to refuse in
  `deliver.ts:132-136`; keep bestiality and non-consent as flag + deliver only if the
  acquirer accepts private scope (T3-2).

---

## 4. Decisions for the owner

| # | Decision | Recommended | Why |
|---|---|---|---|
| D1 | Adult incest and family themes on public pages | **Refuse by written rule** — add to `config/moderation-policy.yaml`: biological family members or close relatives; "daddy/mommy/uncle" framing; sexual activity with animals or non-human creatures; non-consent framed as real (asleep, drugged, unconscious, coerced, intoxicated); scat, necrophilia, snuff, mutilation; adult presented as a minor ("teen" without 18+, "barely legal", school-age styling). Step-relations at stated 18+ may stay allowed (Segpay permits them) but expect other acquirers to differ; ask in T3-2. Decide whether `card_screen` (private imports) shares the list or gets a narrower one (`CHAR_MODERATION_POLICY` already allows a second file). | Class C only; every adult processor found bans the biological form; CBSA lists incest as an obscenity indicator; the business intends to use an adult acquirer. |
| D2 | Which acquirer, when | **File now.** | Longest lead time; every day on Stripe is a review risk; the application's requirements (T1-3, T2-1, T2-2) are the same work as the legal duties. |
| D3 | Screen live chat turns for minors | **Yes, minors axis only, fail-open on infra failure.** | s.163.1(1)(c); § 184b distribution; the only private-content category with personal criminal exposure. |
| D4 | Age assurance | **Self-declaration + geo-block now; provider hook now; revisit at S-209 vote (debate 2026-09-24) or first regulator letter.** | Lawful in Canada today; the trend is one-directional; a hook makes the switch a config change. |
| D5 | Image likeness: block or label | **Refuse once the false-positive rate is measured.** | Class A since C-16 and TAKE IT DOWN; disclaimers are no defence under Cal. 1708.86(e). |
| D6 | Anonymous-publishing identity retention | **Keep "anonymous to the public, not to Char"; state the retention in `/privacy`; encrypt or restrict `source_user_id` reads the way BYOK secrets are handled.** | DSA Arts. 16–17 and MRA need the link; PIPEDA makes its breach humiliation-grade. |
| D7 | Quebec | **Note in the reference doc; no product change.** | s.163.1(1)(c) has no force in Quebec (C3); the platform's rule is stricter than Quebec law and should stay so. |

---

## 5. What not to do

- **Do not "flag and publish" anything in class A.** *Hamling* (knowledge of the
  character of the material is scienter), the MRA's "reasonable grounds", 2258A's
  "actual knowledge" and DSA Art. 16 (a compliant notice creates knowledge) all read a
  stored `flag` on a live page as knowledge. `flag` is correct only for class B and the
  legal-but-edgy tail.
- **Do not treat the geo-block as a legal exit.** Ofcom fined a geo-blocked site and
  held it in scope (C9); the block is bypassable until T1-7 is done; the EU is served
  and has no block.
- **Do not describe the business to any processor in words a compliance analyst would
  call false.** "Terminated for prohibited business" is recoverable; "terminated for
  misrepresentation" is what MATCH-lists the owner personally (C13).
- **Do not widen a screen's fail-open.** `card_screen` fails open only on proven
  infrastructure failure (`isInfraFailure`); a rejected credential is misconfiguration
  and must stay closed (A15, CLAUDE.md security rule 10).
- **Do not disable a moderation setting in an environment that serves real users.**
  There is no default; a deliberate `off` logs a `⚠` and a `moderation.screen-disabled`
  breadcrumb because an unscreened row is otherwise indistinguishable forever.

---

## 6. Verification log

**Method.** Four independent passes on 2026-09-20: Canada (48 tool calls), United
States (64), EU/UK/Germany and payments (89), code audit (33, read-only). Each legal
claim was fetched from the primary text where the site allowed it. The code audit read
every cited file.

**Confirmed against the primary page:** s.163.1 current text and not-in-force table;
C-16 Justice page and LEGISinfo; C-34 first-reading text; S-209 text and LEGISinfo; MRA
full text and SOR/2011-292; PIPEDA and SOR/2018-64; Pub. L. 119-12 (govinfo); 2258A,
1466A, 2256, 2257 (LII); Hamling (LII); Texas HB 1181 enrolled text; SB 243 text; NY GBL
§1700; §1708.86 current text; Reg. (EU) 2026/1744; DSA Art. 19; GDPR Arts. 9, 27; OSA
ss.79, 236; Ofcom Fapello press release; §§ 184, 184b StGB; Stripe restricted list;
Stripe MATCH page; AN 5196 PDF; Visa VIRP guide PDF; Segpay prohibited-content page;
NOWPayments ToS PDF; the Anderegg opinion (7th Cir. media site).

**Confirmed via secondary sources only [unverified against primary]:** *Weaver* and
*Pritchard* (CanLII returned 403; holdings from canadianmedialawyers.com and ABlawg);
Quebec Law 25 scope (BLG); Mastercard GLB 13267 and Security Rules 9.4.1 (Mastercard
PDFs returned 403; two processor summaries agree); Ofcom's Fapello Confirmation Decision
¶3.20 "remains in scope" (PDF 403; quoted by AVPA and Biometric Update); Ofcom's
"text-only out of scope" Part 5 guidance (onlinesafetyact.co.uk summary); CRS LSB11097
(congress.gov 403; everycrsreport.com mirror); BGH 2013 on fictional text (anwalt.de).

**Fetch notes.** The UK pass cited the Ofcom press release as its source for the
Fapello amounts and the 2026-07-09 date; a scripted re-fetch of `ofcom.org.uk` on
2026-09-20 returned 403, so **open that URL in a browser to confirm** before relying
on the date (the amounts are independently reported by AVPA and Biometric Update). `stripe.com/legal/restricted-businesses` 307-redirects to a localised
path; follow it. `canlii.org`, `congress.gov` and `mastercard.com` PDFs returned 403
throughout; mirrors are named above.

**Could not be verified:** CCBill's prohibited-content page (404; only the SAGE 2026
quotation); which four US states lack an AI-CSAM statute; whether any 2026 Stripe or
card-network termination of an AI character-chat platform occurred (none found — Chub
AI's mid-2026 move to crypto-only is self-described, no termination disclosed);
extraterritorial *enforcement* of 2258A against a foreign provider (untested).

**Negative findings (absence of evidence):** no Canadian prosecution of purely written
adult fiction under s.163 in fifteen years; no prosecution anywhere of AI text roleplay;
no DSA enforcement against a small non-EU host; no KJM proceeding against an AI chat
provider; no FTC enforcement (as opposed to warning letters) under TAKE IT DOWN; no FTC
order from the September 2025 6(b) companion-chatbot study.

**Dates to watch.** 2026-09-24 S-209 Commons debate · 2026-12-02 Art. 50(2) grace ends
for pre-August systems · Governor in Council order bringing C-16's MRA amendments into
force · *Anderegg* rehearing or certiorari · FTC 6(b) companion-chatbot report · C-34
committee referral.

**How to re-verify this document.** Re-run the four passes with the same prompts (the
claims are the rows of §1 and the items of §2); re-run the code audit with `grep` for
the identifiers in §2; diff the answers against this file and record the date.

---

## 7. Sources

Canada: [s.163.1](https://laws-lois.justice.gc.ca/eng/acts/c-46/section-163.1.html) · [s.162.1](https://laws-lois.justice.gc.ca/eng/acts/c-46/section-162.1.html) · [s.160](https://laws-lois.justice.gc.ca/eng/acts/c-46/section-160.html) · [Code not-in-force](https://laws-lois.justice.gc.ca/eng/acts/c-46/nifnev.html) · [C-16 Justice](https://www.justice.gc.ca/eng/csj-sjc/pl/c16/index.html) · [C-16 LEGISinfo](https://www.parl.ca/legisinfo/en/bill/45-1/c-16) · [MRA text](https://laws-lois.justice.gc.ca/eng/acts/i-20.7/FullText.html) · [MRA not-in-force](https://laws-lois.justice.gc.ca/eng/acts/i-20.7/nifnev.html) · [SOR/2011-292](https://laws-lois.justice.gc.ca/eng/regulations/SOR-2011-292/FullText.html) · [Cybertip.ca](https://cybertip.ca/en/about/mandatory-reporting/) · [C-34 text](https://www.parl.ca/DocumentViewer/en/45-1/bill/C-34/first-reading) · [C-34 LEGISinfo](https://www.parl.ca/legisinfo/en/bill/45-1/c-34) · [S-209 text](https://www.parl.ca/documentviewer/en/45-1/bill/S-209/first-reading) · [S-209 LEGISinfo](https://www.parl.ca/legisinfo/en/bill/45-1/s-209) · [SCC 39453](https://www.scc-csc.ca/cases-dossiers/search-recherche/39453/) · [Godbout summary](https://globalfreedomofexpression.columbia.edu/cases/godbout-v-attorney-general-of-quebec/) · [PIPEDA](https://laws-lois.justice.gc.ca/eng/acts/P-8.6/FullText.html) · [SOR/2018-64](https://laws-lois.justice.gc.ca/eng/regulations/SOR-2018-64/FullText.html) · [Weaver](https://canadianmedialawyers.com/weaver-v-corcoran-2017-bcca-160/) · [Pritchard](https://ablawg.ca/2016/05/18/pritchard-v-van-nes-imposing-liability-on-perpetrator-zero-of-defamatory-facebook-posts-gone-viral/) · [CBSA D9-1-1](https://www.cbsa-asfc.gc.ca/publications/dm-md/d9/d9-1-1-eng.html) · [Copyright Act s.41.26](https://laws-lois.justice.gc.ca/eng/acts/c-42/section-41.26.html) · [Osler on C-16 MRA](https://www.osler.com/en/insights/updates/bill-c-16-federal-child-sexual-abuse-exploitation-material-reporting-regime/) · [Torys on C-34](https://www.torys.com/our-latest-thinking/publications/2026/06/bill-c-34)

United States: [Pub. L. 119-12](https://www.govinfo.gov/content/pkg/PLAW-119publ12/html/PLAW-119publ12.htm) · [FTC TIDA guide](https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act) · [FTC warning letters](https://www.ftc.gov/news-events/news/press-releases/2026/05/ftc-sends-warning-letters-companies-about-compliance-take-it-down-act) · [2258A](https://www.law.cornell.edu/uscode/text/18/2258A) · [REPORT Act S.474](https://www.congress.gov/bill/118th-congress/senate-bill/474/text/rs) · [1466A](https://www.law.cornell.edu/uscode/text/18/1466A) · [2256](https://www.law.cornell.edu/uscode/text/18/2256) · [2257](https://www.law.cornell.edu/uscode/text/18/2257) · [28 CFR 75.1](https://www.law.cornell.edu/cfr/text/28/75.1) · [DOJ 2257 guide](https://www.justice.gov/file/491011/dl) · [Whorley](https://caselaw.findlaw.com/court/us-4th-circuit/1431669.html) · [Anderegg](https://media.ca7.uscourts.gov/cgi-bin/OpinionsWeb/processWebInputExternal.pl?Submit=Display&Path=Y2026%2FD08-25%2FC%3A25-1354%3AJ%3ALee%3Aautconi%3AT%3AfnOp%3AN%3A3597567%3AS%3A0) · [Enough Abuse](https://enoughabuse.org/wp-content/uploads/2026/07/State-Laws-Criminalizing-AI-or-Computer-Generated-CSAM-as-of-July-2026pdf.pdf) · [CRS LSB11097](https://www.everycrsreport.com/reports/LSB11097.html) · [Garcia v. Character Technologies](https://caselaw.findlaw.com/court/us-dis-crt-m-d-flo-orl-div/117299600.html) · [Hamling](https://www.law.cornell.edu/supremecourt/text/418/87) · [FSC v. Paxton](https://www.supremecourt.gov/opinions/24pdf/23-1122_3e04.pdf) · [Texas HB 1181](https://capitol.texas.gov/tlodocs/88R/billtext/html/HB01181F.htm) · [AVPA tracker](https://avpassociation.com/us-state-age-verification-laws-for-adult-content/) · [Cal. SB 243](https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520260SB243) · [NY GBL §1700](https://www.nysenate.gov/legislation/laws/GBS/1700) · [MultiState companion-chatbot laws](https://www.multistate.ai/updates/vol-105-state-ai-companion-chatbot-laws) · [Cal. Civ. 1708.86](https://california.public.law/codes/civil_code_section_1708.86) · [AB 621](https://leginfo.legislature.ca.gov/faces/billStatusClient.xhtml?bill_id=202520260AB621) · [FTC 6(b) companion inquiry](https://www.ftc.gov/news-events/news/press-releases/2025/09/ftc-launches-inquiry-ai-chatbots-acting-companions) · [Pennsylvania v. Character.AI](https://www.pa.gov/governor/newsroom/2026-press-releases/shapiro-administration-sues-character-ai-over-fake-medical-claim)

EU: [Reg. 2026/1744 Digital Omnibus](https://eur-lex.europa.eu/eli/reg/2026/1744/oj/eng) · [AI Act Art. 50](https://artificialintelligenceact.eu/article/50/) · [Code of Practice on AI-generated content](https://digital-strategy.ec.europa.eu/en/policies/code-practice-ai-generated-content) · [DSA text](https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32022R2065) · [DSA Art. 17](https://dsa-library.com/article/17/) · [DSA Art. 19](https://www.eu-digital-services-act.com/Digital_Services_Act_Article_19.html) · [GDPR Art. 9](https://gdpr-info.eu/art-9-gdpr/) · [GDPR Art. 27](https://gdpr-info.eu/art-27-gdpr/) · [Commission minors guidelines](https://digital-strategy.ec.europa.eu/en/library/commission-publishes-guidelines-protection-minors)

UK: [Ofcom Fapello fine](https://www.ofcom.org.uk/online-safety/protecting-children/ofcom-fines-porn-company-630000-for-age-check-failings) · [OSA s.4](https://www.legislation.gov.uk/ukpga/2023/50/section/4) · [OSA s.79](https://www.legislation.gov.uk/ukpga/2023/50/section/79) · [OSA s.236](https://www.legislation.gov.uk/ukpga/2023/50/section/236) · [Ofcom gen-AI letter](https://www.ofcom.org.uk/online-safety/illegal-and-harmful-content/open-letter-to-uk-online-service-providers-regarding-generative-ai-and-chatbots/) · [Biometric Update on geo-blocked fine](https://www.biometricupdate.com/202608/ofcom-fines-geoblocked-porn-site-signaling-tougher-age-assurance-enforcement)

Germany: [§ 184](https://www.gesetze-im-internet.de/stgb/__184.html) · [§ 184a](https://www.gesetze-im-internet.de/stgb/__184a.html) · [§ 184b](https://www.gesetze-im-internet.de/stgb/__184b.html) · [FSM closed user groups](https://www.fsm.de/wissen/a-bis-z/altersverifikationssysteme-geschlossene-benutzergruppen/)

Payments: [Stripe restricted businesses](https://stripe.com/legal/restricted-businesses) · [Stripe MATCH](https://docs.stripe.com/disputes/match) · [Mastercard AN 5196](https://segpay.com/MC_RevisedStandardsForNewSpecialtyMerchantRegistrationRequirementsForAdultContentMerchants.pdf) · [LegitScript VIRP 2026](https://www.legitscript.com/regulatory-and-card-brand-compliance/adult-escort-and-dating-merchants-are-your-practices-in-line-with-virp-updates/) · [Segpay prohibited content](https://gethelp.segpay.com/docs/Content/ComplianceDocs/ProhibitedContent.htm) · [NOWPayments ToS](https://sandbox.nowpayments.io/doc/tos.pdf?v=1.1) · [G2RS monitoring](https://g2risksolutions.com/persistent-merchant-monitoring/) · [Civitai termination](https://civitai.com/articles/14945/credit-card-payments-pausing-may-23-2025)
