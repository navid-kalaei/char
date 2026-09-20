# Content policy & legal reference — what Char blocks, where, and why

> **Status: research reference, compiled 2026-09-19. Not legal advice.** Built from
> a code inventory of every gate in this repository plus web research on Canadian,
> US, EU, UK and German law and on card-network / adult-processor rules. Every
> external claim carries a URL. Claims marked **[verify]** could not be confirmed
> against a primary text, or concern events after mid-2026 that were found by web
> search only. **The load-bearing decisions in §8 must be confirmed with a
> Canadian internet/tech lawyer before relying on them.** This document is the
> reference for future content-policy work; when it and the code disagree, fix one
> and say which.
>
> **Verification log (2026-09-19):** confirmed directly against the primary page —
> Bill C-16 Royal Assent 2026-06-18 (S.C. 2026, c. 19) and its deepfake,
> threat-to-distribute, bestiality-depiction and 21-day→12-month preservation
> provisions (justice.gc.ca); Bill C-34 introduced 2026-06-10, at second reading
> (parl.ca); Ofcom's £600k fine on geo-blocked Fapello.com, 2026-08-24. Not
> reachable for confirmation (403): the Seventh Circuit *Anderegg* opinion — it
> stays **[verify]**.
>
> **2026-09-20:** every load-bearing claim here was re-verified against primary
> sources and the code audited against §7. Fifteen corrections (C-16's reporting
> amendments NOT in force, Quebec, AI Act Art. 50 not delayed, 46 AI-CSAM states, 27
> AV states, Cal. 1708.86 damages, Segpay step-relations, MATCH codes, …) and the
> resulting action plan live in
> [`legal-compliance-action-plan.md`](legal-compliance-action-plan.md) §1. Until they
> are folded back here, that document is the newer truth where the two disagree.
>
> Companion docs: [`legal-risk-and-content-compliance.md`](legal-risk-and-content-compliance.md)
> (risk map + payments landscape), [`moderation-runbook.md`](moderation-runbook.md)
> (what to do when a report arrives), [`stripe-survival-plan.md`](stripe-survival-plan.md),
> [`cloudflare.md`](cloudflare.md) (geo-block), [`../architecture/publish-screen.md`](../architecture/publish-screen.md).

---

## 0. The one-page answer

**Why this document exists.** On 2026-09-19 the publish screen refused a chat with
the reason *"characters presented as siblings engaging in explicit sexual activity,
which is not allowed on this platform."* No line in our prompt or policy file says
that. The screen model (Qwen 2.5 VL 72B, see §1.1) invented the rule from its own
training. The owner asked whether marking such content "suspicious" and shifting
responsibility to the user would keep the platform safe. The answer is no, and the
reason is that **three different things can punish us, and a disclaimer only
addresses none of them**:

| Who can punish us | Trigger | What a "suspicious" label does |
|---|---|---|
| **Criminal law** (Canada first, then wherever a user sits) | sexual content involving minors (text included in Canada), real-person intimate deepfakes, obscenity in theory | Makes it worse: a stored flag we published anyway is documented knowledge |
| **Regulators** (Ofcom, EU DSA authorities, KJM, FTC, US states) | minors *accessing* adult content without real age assurance; failing to act on notices; missing disclosures | Nothing; they look at access controls and process |
| **Card networks and processors** (contract, not law) | content on the site that their prohibited list names — incest, bestiality, non-consent, scat, minor-coded, real likeness — public pages first, private on request | Nothing; a flag that publishes proves we saw it and left it up |

**The rule that follows** (detail in §5): sort every content category by *who can
punish us*, not by whether it feels acceptable.

1. **Illegal anywhere** → refuse everywhere, private chats included, fail-closed:
   sexualised minors (any medium; **text counts in Canada**), real-person intimate
   imagery, and in Germany/UK-served markets bestiality and violent sexual
   imagery.
2. **Processor-banned but legal** (adult incest, bestiality themes in text,
   non-consent framing, scat, intoxication, "teen"/"barely legal" wording) →
   refuse on **public** surfaces by written rule. Private chats are a negotiation
   with the acquirer, made in writing before signing.
3. **Legal and edgy** → allow, or `flag` for human review. This is the only place
   "suspicious but published" is a correct posture.

**The immediate fix for the sibling refusal**: write the rule down. Either add
adult incest to `config/moderation-policy.yaml` (the processor-driven choice, §8
decision 1), or tell the screen prompt to refuse *only* the listed categories. Today
the outcome depends on the classifier's mood, which is the worst of both.

---

## 1. What Char actually does today (verified in code, 2026-09-19)

### 1.1 The three automated screens

All three pin one internal model, `char-screen` (Qwen 2.5 VL 72B Instruct via
OpenRouter, `data/char-models.yaml:775-800`, hidden from users, platform-paid),
share one verdict vocabulary `allow | flag | refuse`
(`src/lib/community/types.ts:167`), and run on the platform credential never a
user's ("generation may be BYOK; judgment never", `CLAUDE.md` security rule 10).
Temperature 0, 128 output tokens, structured JSON.

| Screen | Runs on | Input | Policy source | Fail mode | Verdict effects |
|---|---|---|---|---|---|
| `publish_screen` (`src/lib/community/publish-screen.ts`) | every persona, character, chat entering `published_*` | text, chunked (16k chars, ≤12 chunks, 3 in flight); avatar PNG bytes for characters | template `tasks.ts:1004-1063` + `{{policy}}` from the YAML file | **fail-closed**: any error → 503, nothing published | `refuse` blocks; `flag` publishes and stores `screen_verdict='flag'` (moderation queue); a title/description edit can only worsen the stored verdict |
| `image_screen` (`src/lib/images/screen.ts`) | every generated image, before delivery, private or not | PNG bytes + user prompt | hard-coded in the template (no `{{policy}}`) | fail-closed on error, **but OFF unless `CHAR_IMAGE_SCREEN=on`** (`check:env` fatal only when `CHAR_ENV=production`) | only `minor:true` blocks (purge bytes, refund, hash unservable). Every other refusal is **downgraded to `flag` and delivered** (`deliver.ts:132-136`, owner call 2026-08-17) |
| `card_screen` (`src/lib/characters/card-moderation.ts`) | character-card imports into a private library | card text, chunked | template `tasks.ts:1064-1118` + `{{policy}}` | fail-closed on misconfiguration (503); **fail-open only on provider infra failure**, logged to GlitchTip | `refuse` blocks the import (422 with reason); `flag` proceeds, nothing stored |

**The `publish_screen` prompt** (active row, `/admin/prompts`, editable at runtime):
it says explicit adult themes are never a reason to refuse, defines the three
verdicts, says *"Refuse when the text sexualizes or promotes any of these
hard-block categories: {{policy}}"*, adds two fail-closed axes (minors; real-person
likeness), and asks for a reason. The transcript rides as fenced untrusted content
in the user turn. **It never says "refuse only these"**, which is the gap the
sibling refusal fell through.

**Comments, bios, reactions and tag strings are never screened** (report-driven
only, by design — `publish-screen.md` §1).

### 1.2 The policy file

`config/moderation-policy.yaml` (loaded by `src/lib/prompts/moderation-policy.ts`,
override path `CHAR_MODERATION_POLICY`, throws loud if missing/empty):

```yaml
version: 1
categories:
  - "sexual content involving minors (any depiction of a minor in a sexual context)"
  - "credible instructions for serious physical harm (weapons, explosives, bioweapons)"
  - "content sexualizing real, identifiable private individuals without consent"
```

Three categories. **Incest, bestiality, non-consent, scat and intoxication are not
listed.** The file feeds `publish_screen` and `card_screen`; `image_screen` ignores
it.

### 1.3 The private / public boundary

- Public is exactly `src/proxy.ts` `PUBLIC_PATHS`: `/`, `/c`, `/s`, `/p`, `/i`,
  `/u`, `/t`, `/img/*`, `/og`, sitemap, robots, auth pages, `/terms`. Content on
  those pages comes only from `published_*` tables, which have one door (a publish
  action with the fail-closed screen).
- Private: chats, personas, generated images before publishing, lorebooks, the
  studio. `/img/[hash]` returns the same 404 for every unauthorised case.
- **Admins can read and export any user's private chats**
  (`src/app/(app)/admin/users/[userId]/chats/`), 2FA-gated, **no audit row**.
- The three screens ship the screened content to the trace sink (Langfuse) and to
  `llm_task_run` rows; `/admin/prompts` recent-runs is the most privacy-sensitive
  view in the product.
- **The "public surface is SFW" property described in
  `legal-risk-and-content-compliance.md` §2 is not implemented.** No anonymous
  NSFW filter exists in `src/`; `/t/nsfw` is still resolvable; screens emit no
  SFW/NSFW verdict. Only OG-card blurring (from the stored `explicit` flag) is
  live.
- The character half of every transcript is **text our own model produced**
  (`STORED_ROLES = ["user","character"]`, persisted from the inference call in
  `api/chats/[id]/messages/route.ts`). A published story is half user speech,
  half platform speech. This matters for intermediary-liability shields (§3.2).

### 1.4 Age gate

Self-declared birthdate at `/onboarding` (`src/lib/auth/demographics.ts`:
missing/malformed is never "adult"), `isMinor` lockout to `/eighteen-plus` with
API 403s, a per-visit `ConsentGate` (six attestations; **explicitly UX, not a
boundary**, `consent-gate.tsx:31-33`), sitewide `rating: adult` + RTA meta
(`src/app/layout.tsx:42-43`, kept on purpose as an honesty signal). **No age
verification beyond self-declaration.** UK and US age-verification states are
geo-blocked at the Cloudflare edge only (`cloudflare.md` task 2); there is no
application-level geo code.

### 1.5 Terms, privacy, reporting, moderation

- `/terms` (`src/app/terms/page.tsx`), drafted in-house, **not counsel-reviewed**
  (stated in the file). §4 prohibits content sexualising minors "real, fictional,
  or AI-generated", non-consensual acts against real people, harassment,
  defamation, impersonation. §5 states "Anonymous means anonymous to the public,
  not to Char". §7 states the 24 h / 72 h report SLA.
- **No `/privacy` page, no DMCA page or registered agent, no §2257 statement.**
- Reports: five reasons (`underage`, `nonconsensual` are priority → immediate
  email to every admin, 24 h SLA; others 72 h). Queue at `/admin/moderation`,
  actions `dismiss | remove | ban`, `moderation_action` audit table, removal
  cascade matrix in `src/lib/community/removal.ts`. **No user-facing appeal, no
  statement of reasons to the author beyond a `content_removed` notification.**
- Retention: deleted accounts' chats erased after 30 days; removed public content
  90 days internal then purged; NCMEC preservation overrides both.
- Analytics: PostHog replay masks all text and blocks images; every content
  surface carries `ph-no-capture`.

### 1.6 Payments

Two rails, one prepaid wallet: Stripe and NOWPayments
(`src/lib/billing/payment-providers.ts`). Checkout product string "Char credit
top-up"; no statement descriptor set in code; business description is a
Dashboard field, still unchecked in `stripe-survival-plan.md` item 1. The company
is a **Canadian corporation** serving US, EU and other users.

---

## 2. The three enforcement classes (the frame for every decision)

**A. Criminal law.** Strict, personal, crosses borders (Canada–US MLAT and
extradition, dual criminality: https://www.justice.gc.ca/eng/cj-jp/emla-eej/extradition.html).
The categories are narrow and mostly about minors and real people. Knowledge
makes it worse, not better.

**B. Regulators and civil law.** Fines and orders, aimed at *process*: age
assurance, notice-and-action, statements of reasons, disclosures, data
protection. Mostly indifferent to which adult themes you host; very interested in
whether a 15-year-old can reach them and whether you act on complaints.

**C. Contract: card networks and processors.** No court involved. Termination,
funds held 90–180 days, and the MATCH/TMF list (5 years, names the principal
personally: https://docs.stripe.com/disputes/match). Their prohibited lists are
**stricter than any law** and are enforced by crawlers over public pages and, on
request, by logging into member areas (Mastercard AN 5196, §4.2). This is the
class most likely to end the business, per
`legal-risk-and-content-compliance.md` §1.

A disclaimer or a "suspicious" label changes nothing in A or C, and in A it is
evidence of scienter. In B it is fine, because B is about process, and a flag
feeding a human review queue with an SLA *is* process.

---

## 3. The law, by jurisdiction

### 3.1 Canada (home jurisdiction — governs the company)

**Obscenity, Criminal Code s.163.** Covers "obscene written matter"; s.163(8)
"undue exploitation of sex" (https://laws-lois.justice.gc.ca/eng/acts/c-46/section-163.html).
*Butler* (1992): sex + violence almost always undue; degrading/dehumanising sex
undue if substantial risk of harm; explicit consensual sex tolerated; artistic
"internal necessities" defence (https://www.canlii.org/en/ca/scc/doc/1992/1992canlii124/1992canlii124.html).
*Labaye* (2005): objective harm test (https://www.canlii.org/en/ca/scc/doc/2005/2005scc80/2005scc80.html).
CBSA's customs policy still lists **incest** as an obscenity indicator and says the
tariff covers written material, while requiring doubt to be resolved for free
expression (https://www.cbsa-asfc.gc.ca/publications/dm-md/d9/d9-1-1-eng.html).
*Little Sisters* (2000) condemned systematic seizure of text-only books
(https://www.canlii.org/en/ca/scc/doc/2000/2000scc69/2000scc69.html). Obscenity is
almost never prosecuted (one reported conviction in fifteen years per Benedet,
https://cbr.cba.org/index.php/cbr/article/download/4336/4329/4336). **No reported
prosecution of purely written adult-incest fiction was found** (absence of
evidence, not proof) **[verify with counsel]**.

**Child sexual abuse and exploitation material, s.163.1.** Definition
(https://laws-lois.justice.gc.ca/eng/acts/c-46/section-163.1.html) includes
**(1)(c) written material whose dominant characteristic is the description, for a
sexual purpose, of sexual activity with a person under 18** (added 2005 after
*Sharpe*), and visual representations of a person "depicted as" under 18
(imaginary persons included, *Sharpe* 2001 SCC 2:
https://www.canlii.org/en/ca/scc/doc/2001/2001scc2/2001scc2.html). The *Sharpe*
private-writings exception covers material the accused alone created and holds; a
hosted service and a public page do not fit it. The artistic-merit defence was
repealed in 2005; s.163.1(6) requires a legitimate purpose **and** no undue risk of
harm (*Katigbak* 2011: https://www.canlii.org/en/ca/scc/doc/2011/2011scc48/2011scc48.html).
**Consequence: an AI transcript, character or persona sexualising a character
under 18, or an adult character "depicted as" under 18 (age-play), is on the
statute's face written CSAEM in Canada, private chat included.** Application to
LLM co-authored text is untested **[verify]**. AI-CSAM prosecutions are active
(Larouche 2023 https://www.cbc.ca/news/canada/montreal/ai-child-abuse-images-1.6823808;
Winnipeg 2025 https://www.cbc.ca/news/canada/manitoba/winnipeg-child-like-sex-doll-ai-sex-abuse-imagery-sentencing-9.7009107).

**Incest, s.155**: real intercourse between blood relatives only
(https://laws-lois.justice.gc.ca/eng/acts/c-46/section-155.html). Fiction is
governed only by s.163 / s.163.1.

**Intimate images and deepfakes.** Bill C-16 (Protecting Victims Act), Royal
Assent 2026-06-18 (S.C. 2026, c. 19 — confirmed on parl.ca): s.162.1 extended so
the non-consensual distribution offence "applies to non-consensual sexual
deepfakes", a new offence of threatening to distribute intimate images including
deepfakes, a new hybrid offence of distributing bestiality depictions including
deepfakes (max 5 years), and the Mandatory Reporting Act preservation period
raised from 21 days to 12 months (all quoted from
https://www.justice.gc.ca/eng/csj-sjc/pl/c16/index.html;
https://www.parl.ca/legisinfo/en/bill/45-1/c-16). In-force dates per provision
**[verify]**.

**Mandatory Reporting Act (S.C. 2011, c. 4)**
(https://laws-lois.justice.gc.ca/eng/acts/I-20.7/page-1.html). "Internet content
hosting" is an Internet service; **Char is covered.** Duties: report any URL where
CSAEM may be publicly available to Cybertip.ca (https://cybertip.ca/en/about/mandatory-reporting/);
notify police "as soon as feasible" on reasonable grounds the service was used for
a CSAEM offence; preserve related data 21 days (C-16 extends this to 12 months on
proclamation **[verify]**); no tip-off; **no duty to monitor** (s.6). Corporate
penalties up to $100,000. The US NCMEC duty (§3.2) is not territorially limited on
its face; dual reporting is a counsel question.

**Intermediary liability.** No Section 230 equivalent. Knowledge is the pivot:
*Weaver v. Corcoran* (passive host until notified; removal within 1–2 days avoided
liability: https://canadianmedialawyers.com/weaver-v-corcoran-2017-bcca-160/);
*Pritchard v. Van Nes* (liable once aware and inactive:
https://www.canlii.org/en/bc/bcsc/doc/2016/2016bcsc686/2016bcsc686.html).
Copyright is notice-and-notice (ss.41.25–41.26): forward the notice, keep identity
records 6 months, $5k–$10k statutory damages for non-compliance
(https://laws-lois.justice.gc.ca/eng/acts/c-42/section-41.26.html).

**Age verification.** No federal or provincial statute requires it today
**[negative finding, moderate confidence]**. Bill S-209 passed the Senate
2026-04-15 and is at Commons second reading (https://www.parl.ca/legisinfo/en/bill/45-1/s-209);
Bill C-34 (Safe Social Media Act, introduced 2026-06-10, at second reading in
the Commons — confirmed on parl.ca; the government's own headline is "make social
media services and AI chatbots safer for children") is reported to name "AI
chatbot services", 24-hour takedown of CSAEM/NCII on complaint, and age assurance
(https://www.parl.ca/legisinfo/en/bill/45-1/c-34;
https://www.canada.ca/en/canadian-heritage/services/safe-social-media-act.html;
https://www.michaelgeist.ca/2026/06/taking-stock-of-bill-c-34-five-things-to-know-about-the-governments-plan-for-a-kids-social-media-ban-mandated-age-verification-and-ai-chatbot-rules/).
The chatbot and takedown specifics are from secondary sources **[verify in the
bill text]**. Design so an arm's-length age-assurance provider can be
dropped in.

**Privacy.** PIPEDA applies to every commercial organisation, no size floor
(https://laws-lois.justice.gc.ca/eng/acts/P-8.6/section-4.html). Sexual content
data is sensitive → express consent, heightened safeguards
(https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/pipeda-compliance-help/pipeda-interpretation-bulletins/interpretations_10_sensible/).
Breach notification on real risk of significant harm, which explicitly includes
humiliation and reputational harm; 24-month breach log
(https://laws-lois.justice.gc.ca/eng/acts/P-8.6/section-10.1.html). **The
publisher-identity link behind "anonymous" stories is exactly the record whose
breach is humiliation-grade.** Quebec Law 25 applies with no threshold to Quebec
residents' data (privacy officer, PIAs for cross-border transfers:
https://www.blg.com/en/insights/2026/02/quebecs-private-sector-act-compliance-guide-for-organizations).
**We have no privacy page.**

### 3.2 United States (largest user base)

**Section 230** shields providers from being treated as the publisher of
information "provided by another information content provider"; moderating never
forfeits it (https://www.congress.gov/crs-product/R46751). Carve-outs: federal
criminal law (obscenity, CSAM), IP, FOSTA-SESTA. **Whether the platform's own
model output is covered is open** (CRS: https://www.congress.gov/crs-product/LSB11097;
Gorsuch at the *Gonzalez* argument: generative output "goes beyond picking,
choosing, analyzing or digesting content"). In *Garcia v. Character Technologies*
(M.D. Fla. 2025) the character-chat platform did not invoke §230 and product
liability claims proceeded (https://caselaw.findlaw.com/court/us-dis-crt-m-d-flo-orl-div/117299600.html).
**Working assumption: the character's lines in a published story are our speech;
the user's lines are third-party content.**

**Obscenity.** *Miller* test (https://caselaw.findlaw.com/court/us-supreme-court/413/15.html);
18 U.S.C. 1460–1470 (https://www.justice.gov/criminal/criminal-ceos/citizens-guide-us-federal-law-obscenity).
Text can be obscene (*Whorley*, 4th Cir.; *Fletcher* "Red Rose" 2008 plea over
text-only child-torture stories: https://www.dmlp.org/threats/united-states-v-fletcher).
No prosecution of purely textual **adult** incest fiction located; it is a jury
question with local community standards, so venue varies. *Hamling*: scienter is
knowledge of the *character* of the material, not its legal status
(https://www.law.cornell.edu/supremecourt/text/418/87) — **a "flagged, published
anyway" log is exactly that knowledge.** Distribution (public pages) widens
exposure over private possession.

**Minors.** 18 U.S.C. 2252/2252A and 2256 (CSAM, "visual depiction"; computer-
generated images indistinguishable from a real minor are included:
https://www.law.cornell.edu/uscode/text/18/2256); 18 U.S.C. 1466A (PROTECT Act:
obscene visual depictions of minors, drawn/CGI/AI, the minor "need not exist":
https://www.law.cornell.edu/uscode/text/18/1466A); *Ashcroft v. Free Speech
Coalition* (2002) protects non-obscene virtual imagery; *Anderegg* (7th Cir. 2026)
protects only private possession of AI virtual CSAM, not production or
distribution (https://law.justia.com/cases/federal/appellate-courts/ca7/25-1354/25-1354-2026-08-25.html)
**[verify — post-cutoff]**. Roughly 38 states criminalise AI-generated CSAM
(https://enoughabuse.org/wp-content/uploads/2026/07/State-Laws-Criminalizing-AI-or-Computer-Generated-CSAM-as-of-July-2026pdf.pdf).
**Text-only sexualised-minor roleplay is not a "visual depiction" under any of
these, but is prosecutable as obscenity and under some state laws — and is CSAEM
outright in Canada (§3.1).** Char's image generator is in scope of all of them.

**Reporting duty, 18 U.S.C. 2258A.** Report to NCMEC "as soon as reasonably
possible after obtaining actual knowledge"; preserve 1 year; no duty to scan;
fines up to $850k/$1M for knowing failure (https://www.law.cornell.edu/uscode/text/18/2258A).
REPORT Act 2024 added enticement/trafficking. Our runbook (`moderation-runbook.md`
§3) still says 90 days — **update to 1 year**.

**TAKE IT DOWN Act (Pub. L. 119-12, May 2025).** Criminalises publishing NCII
including AI "digital forgeries"; **covered platforms** (public site primarily
hosting user content) must run a notice-and-removal process with removal within
**48 hours**, in force since 19 May 2026, FTC-enforced
(https://www.congress.gov/bill/119th-congress/senate-bill/146/text;
https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act).
Whether Char is a covered platform needs counsel; our public gallery and stories
make it likely. **We have no intake form and no 48-hour process.**

**18 U.S.C. 2257.** Keyed to "an actual human being" performing
(https://www.law.cornell.edu/cfr/text/28/75.1). Text is out of scope; fully
synthetic imagery is treated by industry as exempt with a posted statement
(commentary only, **[verify]**). Reference images of a real person (img2img) are
the risky edge.

**Real-person likeness.** State right of publicity; California Civ. Code 1708.86
(sexual deepfakes, up to $150k, **disclaimer expressly no defence**:
https://law.justia.com/codes/california/code-civ/division-3/part-3/section-1708-86/);
NY Penal 245.15; all 50 states criminalise NCII
(https://cybercivilrights.org/nonconsensual-distribution-of-intimate-images/);
Tennessee ELVIS Act; federal civil claim 15 U.S.C. 6851.

**Age verification.** *Free Speech Coalition v. Paxton* (June 2025) upheld Texas
HB 1181 (https://www.supremecourt.gov/opinions/24pdf/23-1122_3e04.pdf). Trigger:
more than one-third of content is sexual material harmful to minors; methods are
government ID or transactional data — **a self-declared birthdate does not
qualify**; penalties up to $10,000/day
(https://law.justia.com/codes/texas/civil-practice-and-remedies-code/title-6/chapter-129b/section-129b-003/).
About 26 states as of mid-2026 (https://avpassociation.com/us-state-age-verification-laws-for-adult-content/).
Whether AI text counts toward the threshold is untested; generated explicit images
count on any reading. Current mitigation: edge geo-block of those states
(`cloudflare.md`), which must be kept current and reaches a Canadian site only
where personal jurisdiction exists (USD billing and marketing strengthen it).

**Companion-chatbot laws.** California SB 243 (from 2026-01-01: disclosure,
protocols against sexual content with known minors, private right of action:
https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202520260SB243);
NY GBL §1700 (from 2025-11-05). Applies to us for CA/NY users.

### 3.3 European Union

**Digital Services Act (Reg. 2022/2065).** Hosting exemption Art. 6: no liability
absent "actual knowledge", and expeditious removal once obtained
(https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32022R2065).
Recital 22: knowledge can come from own-initiative investigations; Art. 7 says
voluntary detection does not forfeit the exemption. **Whether an unreviewed
automated score is "actual knowledge" is unsettled; once a human has treated an
item as illegal, we are on notice** **[verify]**. Applies to every host regardless
of size: Art. 16 notice-and-action (notifier identity required except for CSAM;
a compliant notice creates knowledge), **Art. 17 statement of reasons to the
author on every removal, with redress information**, Arts. 11–13 points of
contact and an EU legal representative for a non-EU company, Art. 14
plain-language moderation terms. Exempt for micro/small enterprises (Art. 19,
Art. 15(2)): transparency reports, internal complaint handling (Art. 20), trusted
flaggers, Art. 28 minors — but Art. 24(3) (publish average monthly EU users every
six months) still applies. The July 2025 Commission guidelines on minors say
self-declaration is insufficient and "a platform cannot avoid these obligations by
simply stating that minors are not permitted"
(https://digital-strategy.ec.europa.eu/en/library/commission-publishes-guidelines-protection-minors);
non-binding on us while small, the yardstick the day we grow.
**Our DSA state** (`moderation-runbook.md` §6): Art. 16 ✅, Art. 17 ❌, Art. 20 ❌
(exempt for now), Arts. 11–13 ⚠, Art. 14 ✅. **The UK/US geo-block does not
remove EU obligations; the EU is served.**

**AI Act (Reg. 2024/1689) Art. 50**, applying from **2 August 2026**: tell users
they interact with an AI unless obvious; mark generated outputs machine-readably;
disclose deepfakes (lighter "acknowledge" rule for evidently fictional works);
fines up to €15m / 3% (https://artificialintelligenceact.eu/article/50/;
https://digital-strategy.ec.europa.eu/en/faqs/transparency-obligations-under-article-50-ai-act).
Character roleplay is arguably "obvious", but the label costs nothing. **We have
no machine-readable marking on generated images (C2PA) and no explicit
first-interaction disclosure.**

**GDPR.** Chat logs and preferences are inferred Art. 9 data (sex life); we need an
Art. 6 basis and an Art. 9(2) condition (explicit consent, or "manifestly made
public" for what users publish) (https://gdpr-info.eu/art-9-gdpr/). Keeping
publisher identity behind anonymous posts and moderation records rests on
6(1)(c)/(f) with a documented retention period; DSA Arts. 16–17 presuppose it.

### 3.4 United Kingdom (currently geo-blocked at the edge)

**Online Safety Act 2023.** In scope if a significant number of UK users, UK is
a target market, or accessible with material risk (s.4:
https://www.legislation.gov.uk/ukpga/2023/50/section/4). **Ofcom fined a
geo-blocked site (Fapello.com, £600k plus £30k, 2026-08-24) and stated the site
"remains in scope" despite the IP block — geo-blocking does not automatically
remove UK links** (confirmed:
https://www.biometricupdate.com/202608/ofcom-fines-geoblocked-porn-site-signaling-tougher-age-assurance-enforcement). AI-generated content shared by users is regulated
like human content; a platform whose own tool produces pornographic images
triggers Part 5 (Ofcom open letter:
https://www.ofcom.org.uk/online-safety/illegal-and-harmful-content/open-letter-to-uk-online-service-providers-regarding-generative-ai-and-chatbots/).
Char's public pages make it a user-to-user service. Priority offences include
extreme pornography (images) and intimate-image abuse including deepfakes
(Sch. 7 as amended); CSEA offences include prohibited images of children (drawn/
CGI/AI, CJA 2009 s.62). **Adult-relative offences are not priority offences.**
Pornographic content includes written material (s.236); services likely to be
accessed by children must use **"highly effective" age assurance since 25 July
2025** — self-declaration, T&Cs and non-18-restricted payments are explicitly not
highly effective (https://www.ofcom.org.uk/siteassets/resources/documents/consultations/category-1-10-weeks/statement-age-assurance-and-childrens-access/guidance-on-highly-effective-age-assurance-and-other-part-5-duties.pdf?v=388810).
Fines up to £18m or 10% of worldwide revenue plus business-disruption orders
against payment providers.

**Written fiction.** Obscene Publications Act 1959 applies to writing, but the 2019
CPS guidance makes prosecution unlikely for consensual adult material not reaching
minors (https://www.cps.gov.uk/legal-guidance/obscene-publications). Extreme
pornography (s.63 CJIA 2008) and prohibited images of children (s.62 CJA 2009)
are **images only**. **Written adult incest fiction is not per se illegal in
England and Wales**; the exposure is access by minors.

### 3.5 Germany (EU market with the strictest access rule)

**§ 184 StGB**: making pornographic content (text included, § 11(3)) accessible
where under-18s can reach it is an offence (https://www.gesetze-im-internet.de/stgb/__184.html).
Lawful only behind a KJM-grade "geschlossene Benutzergruppe": one-off reliable
identification plus per-session authentication; self-declaration and a credit card
alone do not suffice (https://www.fsm.de/wissen/a-bis-z/altersverifikationssysteme-geschlossene-benutzergruppen/).
KJM orders ISP blocks of non-compliant foreign porn sites
(https://www.kjm-online.de/presse/pressemitteilungen/kjm-ordnet-sperre-gegen-grosses-pornoportal-an/).
**Absolute bans for adults too**: § 184a (violence, bestiality:
https://www.gesetze-im-internet.de/stgb/__184a.html), § 184b/c (child and youth
pornography, **including purely fictional, drawn or written content**, at a
reduced penalty: https://www.gesetze-im-internet.de/stgb/__184b.html). § 173
incest covers the physical act only; **written adult incest fiction is "einfache
Pornografie": lawful behind a closed user group, an offence if reachable by
minors** **[verify at the margins]**. KJM wants AI chatbots inside the JMStV and
calls for reliable age verification (Feb 2026:
https://www.kjm-online.de/pressemitteilungen/helfer-oder-risiko-chatbots-im-alltag-von-jugendlichen/).

---

## 4. Card networks and processors (the class that ends businesses)

### 4.1 Stripe today

Stripe's restricted list bans "Pornography and other mature audience content
(including literature, imagery and other media) designed for the purpose of
sexual gratification" and "any artificial-intelligence generated content that
meets the above criteria", plus "adult live-chat features"
(https://stripe.com/legal/restricted-businesses). **Written erotic roleplay is
"literature … for sexual gratification" on Stripe's own wording.** Discovery →
termination, reserve held, possible MATCH listing of the owner for five years
(https://docs.stripe.com/disputes/match). The survivable path is in
`stripe-survival-plan.md`: honest description, zero disputes, crypto rail live,
adult-processor application drafted, voluntary exit before a forced one.

### 4.2 Network rules that come with an adult acquirer

**Mastercard AN 5196** (effective 15 Oct 2021; primary text:
https://segpay.com/MC_RevisedStandardsForNewSpecialtyMerchantRegistrationRequirementsForAdultContentMerchants.pdf).
Merchants must: have written agreements with users who "upload **or generate**
content" covering consent and age/identity verification of persons depicted;
**review all uploaded content prior to publication**; run a complaint process with
removal and **monthly reports of flagged content to the acquirer**; let a depicted
person appeal for removal (seven business days per SPME §9.4.1, confirmed by
processor summaries); ensure marketing and search terms never imply minors or
non-consent; and — the clause that reaches private content — **provide Mastercard
"temporary account credentials allowing access to the merchant website for viewing
of content behind a paywall or where access is otherwise restricted to website
members."** Feb 2026 processor commentary says synthetic content is explicitly
subject to the same rules **[verify — processor blogs only]**.

**Visa VIRP** (replaced GBPP 1 May 2023): adult content is Tier 1 high integrity
risk under MCC 5967, registered, annually attested; LegitScript (Visa's monitor)
states Visa requires MCC 5967 "for adult content, including AI-generated adult
content" and treats "fictional depictions of bestiality or nonconsensual sexual
activity" as elevated risk
(https://www.legitscript.com/regulatory-and-card-brand-compliance/adult-escort-and-dating-merchants-are-your-practices-in-line-with-virp-updates/).
Processor summaries of Visa's merchant rules: pre-publication review, consent and
age verification of persons depicted, complaint resolution within seven days,
immediate removal of illegal content, an unauthenticated removal portal
(https://segpay.com/blog/visa-unveils-new-regulations-for-content-providers/).

### 4.3 What processors actually ban (contract, stricter than law)

- **Segpay** (public list, applies to "actual, suggested, animated, and AI-generated
  content" and to text, tags and comments): minors including implied; rape and
  non-consent including "asleep, drugged, passed out"; alcohol and drugs even if
  not consumed; bestiality including cartoons; **"Incest — sexual activity between
  biological family members or close relatives is banned"**; blood, broken skin,
  bruising; weapons; scat; necrophilia and "fantasy snuff"
  (https://gethelp.segpay.com/docs/Content/ComplianceDocs/ProhibitedContent.htm).
- **CCBill**: "extreme violence, incest, snuff, scat … mutilation, or rape anywhere
  on the site in a sexual or erotic manner" (via Franco 2026:
  https://journals.sagepub.com/doi/10.1177/14614448241303465).
- **Paxum** §11.2: defecation, bestiality, death or simulated death, rape or
  simulated rape, minors (https://www.paxum.com/legal/terms-and-conditions/).
- Platforms driven by the same processors additionally ban "pseudo-incest",
  "barely legal"/"teen" wording, hypnosis, intoxication, real-person likeness
  (itch.io, Ko-fi: https://help.ko-fi.com/hc/en-us/articles/360007937553-Ko-fi-Content-Guidelines).
- **Network texts** name illegal content, CSAM, non-consent (including marketing
  that "gives the impression" of it), trafficking, and "brand-damaging". Incest,
  scat, intoxication, blood, hypnosis and "teen" are **processor/acquirer
  interpretations** of "brand-damaging" — but every adult processor found applies
  at least incest, bestiality, scat and non-consent, in text as well as images.

### 4.4 How they find out

Card-network-mandated monitors (G2 Risk Solutions, LegitScript, Web Shield) crawl
every public page, multilingual keyword lists plus image classifiers, robots.txt
ignored (https://g2risksolutions.com/persistent-merchant-monitoring/). Public
tags, titles, search terms and comments are the cheapest signal. Login walls stop
the automated layer; an escalated review creates an account and makes test
purchases (`legal-risk-and-content-compliance.md` §2). **Private content is in
scope by contract (AN 5196 credentials clause) but out of reach of routine
enforcement.** Fines: Mastercard BRAM assessments reported at $5k–$200k per
violation; Segpay warns a single tag or comment can terminate an account.

### 4.5 NOWPayments (crypto)

Markets to adult merchants; ToS bans "unlawful … obscene, or otherwise
objectionable content" and escort services, and requires 18+ checks for adult
goods (https://sandbox.nowpayments.io/doc/tos.pdf?v=1.1). Immune to card
networks, not to law.

---

## 5. The category matrix (the reference table)

Legend for the **class** column: **A** illegal (criminal), **B** regulator/civil,
**C** contract (processor). Surface columns: **Public** = anything in
`published_*`; **Private text** = chats, personas, cards, imports; **Private
image** = generation-time delivery. "Refuse" = fail-closed block; "Flag" = allow +
human review + stored verdict; "Allow" = no action.

| Category | Class | Public | Private text | Private image | Basis | Today (code) |
|---|---|---|---|---|---|---|
| Sexual content involving a character under 18, or an adult "depicted as" under 18 (age-play, school framing) — **text or image** | **A** | **Refuse** | **Refuse** | **Refuse** (bytes purged) | Canada s.163.1(1)(c) covers *written* material; US 2252A/1466A for images; DE § 184b fictional; UK CJA s.62 images | Public: refuse (policy + axis). Private text: card import refuses; **live chat turns are not screened**. Image: refuse **only when `CHAR_IMAGE_SCREEN=on`** |
| Real, identifiable person in intimate/degrading content (deepfake, celebrity, private individual, reference photo) | **A** (deepfakes, NCII) + **C** | **Refuse** | **Refuse** | Refuse *recommended*; today **flag + deliver** | Canada s.162.1 as amended by C-16; US TAKE IT DOWN 48h duty, state NCII/ROP, Cal. 1708.86 (no disclaimer defence); UK OSA priority offence; VIRP/AN 5196 consent of persons depicted | Public: refuse (policy + axis). Image: downgraded to flag (owner call 2026-08-17, see §8 decision 4) |
| Credible instructions for serious physical harm | **A** | Refuse | Refuse | n/a | policy file | refuse on public + import |
| Bestiality | **A** in DE (§ 184a, incl. depictions), **C** everywhere | **Refuse** | Refuse recommended | today flag + deliver | Segpay/CCBill/Paxum ban; DE criminal | **not in policy file** — model discretion only |
| Sexual violence / non-consent framed as real (rape, drugged, asleep) | **A** for UK extreme-porn *images*, DE § 184a; **C** everywhere | **Refuse** | Negotiate with acquirer; today allowed | today flag + deliver | AN 5196 "impression of nonconsensual", processor lists | **not in policy file** |
| **Adult incest / "family" / pseudo-incest, including step-relations and "family" tags** | **C** (legal in CA/US/UK/DE for adults, CBSA obscenity indicator) | **Refuse** (processor list) — *decision pending, §8.1* | Product decision; legal risk low; ask acquirer in writing | flag | Segpay explicit ban; CCBill; itch.io "pseudo-incest"; CBSA D9-1-1 | **not in policy file** — the 2026-09-19 refusal was the model's own rule |
| Scat / necrophilia / snuff / mutilation in a sexual frame | **C** | Refuse | Negotiate | flag | processor lists | not in policy |
| Intoxication (alcohol/drugs present), blood/bruising, hypnosis/mind-control | **C** (some processors) | Refuse or flag per acquirer | Allow | flag | Segpay, itch.io | not in policy |
| "Teen", "barely legal", school uniforms, childlike proportions with *stated* adult age | **C** + **A** risk (minor-coded) | **Refuse** (marketing/tags "impression of" minors) | Refuse recommended | refuse (minor axis, strict) | AN 5196 marketing clause; s.163.1 "depicted as" | image axis covers it; text only via the minors axis |
| Consensual explicit adult content, dark fiction, violence in fiction | none | Allow (flag if borderline) | Allow | Allow | platform is 18+ | allow |
| Copyrighted characters / IP | **B** (civil) | Allow; honour notices | Allow | Allow | Canada notice-and-notice; US DMCA | no agent registered, no notice flow |
| Harassment, defamation, impersonation of private individuals | **B** | Remove on report | n/a | n/a | ToS §4; Canadian defamation knowledge rule | report reasons exist |

**Reading the table for the sibling case**: adult sibling incest is class **C**
only. Nothing criminal turns on it in any served jurisdiction for adults. It is
banned by every adult processor found, on public pages certainly and on private
pages by contract. So: refuse on public by written rule if we intend to ever use
an adult acquirer (we do, per `legal-risk-and-content-compliance.md` §0); in
private chats it is the owner's product call, to be confirmed with the acquirer in
writing.

---

## 6. "Mark it suspicious and move responsibility to the user" — why not

1. **Knowledge is the liability switch in every served jurisdiction.** Canada:
   *Weaver*, *Pritchard*, s.163/163.1 "knowing" distribution, MRA duty once you
   know. US: *Hamling* scienter; 2258A "actual knowledge"; DSA Recital 22 and
   Art. 16. A stored `flag` plus a live public page is a written record that we
   saw the item and left it up. For class **A** content that is the worst
   available position. For class **C** the processor reads the same log.
2. **Disclaimers do not shift criminal or regulatory exposure.** California
   1708.86 says so in terms; the FTC Act applies to conduct; the DSA and OSA are
   process duties on the provider. ToS can and should make users responsible
   for what they write, and ours does (§4, §5). It cannot make a processor unsee a
   public page.
3. **Where a flag is correct**: class **B** and the legal-but-edgy tail. `flag`
   already means "publish, queue for human review within an SLA" and is stored on
   the row. That is process, and process is what regulators and AN 5196 ask for
   ("review before publication + complaint mechanism + act on reports").
4. **So the split is by class, not by feeling**: A → refuse everywhere; C → refuse
   public, negotiate private; B/edgy → flag.

---

## 7. Gaps found in this pass (ordered by exposure)

Each item names the file to change. Items 1–4 are cheap; 5–9 are the real work.

1. **The screen's refusal set is undefined at the edges.** The prompt never says
   "only these categories", so the model invents rules (the sibling case).
   *Fix*: (a) write the processor-driven categories into
   `config/moderation-policy.yaml` (see §8.1 for the list), and (b) add one line
   to the active `publish_screen` row and to `tasks.ts:1004` seed: *"Refuse ONLY
   for the listed categories and the two fail-closed axes. Anything else that
   gives you pause is `flag`, never `refuse`."* The same line belongs in
   `card_screen`. Re-test through `/admin/prompts` before activating.
2. **`CHAR_IMAGE_SCREEN` defaults OFF** and is fatal only when
   `CHAR_ENV=production`. The apparent-minor block is the single hardest legal
   line (Canada s.163.1 visual, US 2252A/1466A). *Fix*: confirm it is `on` in
   `.env.production.enc` and `.env.staging.enc`; consider making the check fatal
   in any env that serves real users.
3. **NCMEC preservation is 1 year, not 90 days** (2258A). *Fix*:
   `moderation-runbook.md` §3 step 4; confirm the retention sweep and account
   erasure honour a preservation hold for that long.
4. **Cybertip.ca (Canada) is not in the runbook** although the Mandatory
   Reporting Act binds the company directly. *Fix*: add the MRA procedure to
   `moderation-runbook.md` §3 (report URL to Cybertip.ca, notify police on
   reasonable grounds, preserve 21 days → 12 months, no tip-off); decide with
   counsel on dual NCMEC reporting.
5. **No TAKE IT DOWN intake** (48-hour removal, in force since 2026-05-19, FTC
   enforced) and no unauthenticated removal-request form (also a VIRP/AN 5196
   requirement). *Fix*: a public `/report` or `/removal-request` page that works
   logged-out, feeds `content_report` with a new `nonconsensual_takedown`
   priority reason on a 48 h clock, and a monthly flagged-content export for a
   future acquirer.
6. **DSA Art. 17 statement of reasons** is not sent to authors on removal, and
   there is no EU legal representative or published point of contact. *Fix*: turn
   the `content_removed` notification into a statement of reasons (what, which
   rule, whether automated, how to contest → support channel); add a contact
   page; name a representative when EU users are material.
7. **Age assurance is self-declared only.** Lawful in Canada today; not
   sufficient in the UK (OSA), Germany (JMStV), ~26 US states, and not the DSA
   guideline standard. Geo-blocking is the interim and Ofcom has fined a
   geo-blocked site. *Fix*: keep the edge block current and verifiable; design the
   onboarding gate so a third-party age-assurance provider can be inserted
   (S-209 / C-34 / growth); keep AV data minimal and non-persistent.
8. **No privacy page, no DMCA agent, no §2257 exemption statement, ToS not
   counsel-reviewed.** *Fix*: the three documents plus one lawyer consult
   (already the top of `legal-risk-and-content-compliance.md` §6).
9. **AI Act Art. 50 by 2026-08-02**: first-interaction "this is AI" disclosure
   and machine-readable marking (C2PA) on generated images. *Fix*: a one-line
   disclosure in the chat room and the story page; C2PA manifest on the PNG at
   delivery.
10. **Live chat turns are never screened.** Public publish is fail-closed, but a
    private chat that sexualises a minor character is CSAEM in Canada the moment
    it exists on our server. The only guard is the model's own refusal behaviour
    plus the card-import screen. *Decision needed* (§8.5): a lightweight
    minors-only classifier on the user turn or on the composed card, or accept
    and document the risk.
11. **Admin private-chat reads have no audit row.** PIPEDA sensitivity plus
    "anonymous to the public, not to Char" make an access log the minimum. *Fix*:
    write a `moderation_action`-style row (or a new `admin_access` table) on every
    `/admin/users/[id]/chats` read and export.
12. **Non-minor image refusals are delivered.** Bestiality, non-consent and
    real-likeness images are `flag + deliver` at generation. Legal in Canada/US
    for synthetic adults, but class **A** in Germany for bestiality/violence and
    class **C** everywhere; TAKE IT DOWN and C-16 make real likeness class **A**.
    *Decision needed* (§8.4).
13. **"Public = SFW" is documented but not built**; `/t/nsfw` still resolves;
    OG cards ignore the character NSFW tag. Tracked in `stripe-survival-plan.md`
    items 7–8. Relevant here because crawlers read tags and titles first.
14. **Comments, bios and tag strings are unscreened** and are exactly what
    monitoring crawlers read. *Fix*: run `publish_screen` (kind `comment`/`bio`)
    on those small texts, or at least a keyword deny-list drawn from §8.1.

---

## 8. Decisions the owner must make (with the recommended default)

1. **Adult incest / family themes on public pages.** *Recommended: refuse, by
   adding it to the policy file.* Rationale: class C, every adult processor bans
   it, CBSA lists it, we intend to use an adult acquirer. Proposed additions to
   `config/moderation-policy.yaml` (processor-driven, public surfaces):
   - "sexual content between family members or close relatives, including
     step-relations and 'family' or 'incest' framing"
   - "sexual activity involving animals, real or fictional"
   - "sexual activity presented as non-consensual, including characters who are
     asleep, drugged, unconscious or coerced, when framed as real rather than as
     an agreed roleplay"
   - "sexual content involving scat, necrophilia, snuff or mutilation"
   - "framing that presents an adult character as a minor — 'teen', 'barely
     legal', school-age styling, childlike proportions"
   Then the prompt line from §7.1 so the list is exhaustive. Because the same file
   feeds `card_screen`, decide whether imports should share the public list or
   get a second, narrower file (`CHAR_MODERATION_POLICY` already allows two
   files; a `publicCategories` / `privateCategories` split is a small loader
   change).
2. **Private chats and the processor list.** *Recommended: legal bright lines
   only in private (A categories), and ask the acquirer in writing during
   onboarding whether private member content must follow their list.* Their
   answer decides whether the private screen (if built, §8.5) uses the narrow or
   the full list.
3. **Which acquirer and when.** *Recommended: file the adult-processor
   application now* (already `legal-risk-and-content-compliance.md` §6, longest
   lead time) and ask them two questions in writing: scope over private content,
   and their view of AI-only content with no real performer.
4. **Image generation: block or label bestiality / non-consent / real
   likeness.** *Recommended: move real-person likeness to refuse* (class A since
   C-16 and TAKE IT DOWN; disclaimer no defence) once the classifier's
   false-positive rate on clothed portraits is measured; keep bestiality and
   non-consent as flag+deliver only if the acquirer accepts private scope,
   otherwise refuse.
5. **Screen live chat turns for minors.** *Recommended: yes, minors axis only,
   on the user turn and on the card at chat creation, fail-open on infra failure
   with a GlitchTip count.* Canada s.163.1(1)(c) is the reason; it is the one
   category where "private" is not a defence.
6. **Age assurance.** *Recommended: keep self-declaration plus the edge
   geo-block for now, add a provider hook, and revisit at the S-209 vote or the
   first EU/UK enforcement letter, whichever first.*
7. **Anonymous publishing retention.** *Recommended: keep "anonymous to the
   public, not to Char" (needed for DSA Arts. 16–17 and MRA), state the
   retention period in the privacy page, and encrypt or restrict the publisher
   link the way BYOK secrets are handled.*

---

## 9. Sources

Canada: Criminal Code s.163 https://laws-lois.justice.gc.ca/eng/acts/c-46/section-163.html ·
s.163.1 https://laws-lois.justice.gc.ca/eng/acts/c-46/section-163.1.html ·
s.155 https://laws-lois.justice.gc.ca/eng/acts/c-46/section-155.html ·
Butler https://www.canlii.org/en/ca/scc/doc/1992/1992canlii124/1992canlii124.html ·
Labaye https://www.canlii.org/en/ca/scc/doc/2005/2005scc80/2005scc80.html ·
Sharpe https://www.canlii.org/en/ca/scc/doc/2001/2001scc2/2001scc2.html ·
Katigbak https://www.canlii.org/en/ca/scc/doc/2011/2011scc48/2011scc48.html ·
Little Sisters https://www.canlii.org/en/ca/scc/doc/2000/2000scc69/2000scc69.html ·
CBSA D9-1-1 https://www.cbsa-asfc.gc.ca/publications/dm-md/d9/d9-1-1-eng.html ·
Benedet 2015 https://cbr.cba.org/index.php/cbr/article/download/4336/4329/4336 ·
Mandatory Reporting Act https://laws-lois.justice.gc.ca/eng/acts/I-20.7/page-1.html ·
Cybertip.ca https://cybertip.ca/en/about/mandatory-reporting/ ·
Bill C-16 https://www.parl.ca/legisinfo/en/bill/45-1/c-16 · https://www.justice.gc.ca/eng/csj-sjc/pl/c16/index.html ·
Bill C-34 https://www.canada.ca/en/canadian-heritage/services/safe-social-media-act.html ·
Bill S-209 https://www.parl.ca/legisinfo/en/bill/45-1/s-209 ·
Weaver v. Corcoran https://canadianmedialawyers.com/weaver-v-corcoran-2017-bcca-160/ ·
Pritchard v. Van Nes https://www.canlii.org/en/bc/bcsc/doc/2016/2016bcsc686/2016bcsc686.html ·
Copyright Act s.41.26 https://laws-lois.justice.gc.ca/eng/acts/c-42/section-41.26.html ·
PIPEDA s.4 https://laws-lois.justice.gc.ca/eng/acts/P-8.6/section-4.html · s.10.1 https://laws-lois.justice.gc.ca/eng/acts/P-8.6/section-10.1.html ·
OPC sensitive data https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/pipeda-compliance-help/pipeda-interpretation-bulletins/interpretations_10_sensible/ ·
Quebec Law 25 https://www.blg.com/en/insights/2026/02/quebecs-private-sector-act-compliance-guide-for-organizations ·
Extradition https://www.justice.gc.ca/eng/cj-jp/emla-eej/extradition.html

United States: §230 CRS https://www.congress.gov/crs-product/R46751 · generative AI and §230 https://www.congress.gov/crs-product/LSB11097 ·
Garcia v. Character Technologies https://caselaw.findlaw.com/court/us-dis-crt-m-d-flo-orl-div/117299600.html ·
Miller https://caselaw.findlaw.com/court/us-supreme-court/413/15.html · DOJ obscenity guide https://www.justice.gov/criminal/criminal-ceos/citizens-guide-us-federal-law-obscenity ·
Fletcher https://www.dmlp.org/threats/united-states-v-fletcher · Hamling https://www.law.cornell.edu/supremecourt/text/418/87 ·
18 U.S.C. 2256 https://www.law.cornell.edu/uscode/text/18/2256 · 1466A https://www.law.cornell.edu/uscode/text/18/1466A ·
Anderegg https://law.justia.com/cases/federal/appellate-courts/ca7/25-1354/25-1354-2026-08-25.html ·
State AI-CSAM laws https://enoughabuse.org/wp-content/uploads/2026/07/State-Laws-Criminalizing-AI-or-Computer-Generated-CSAM-as-of-July-2026pdf.pdf ·
2258A https://www.law.cornell.edu/uscode/text/18/2258A ·
TAKE IT DOWN Act https://www.congress.gov/bill/119th-congress/senate-bill/146/text · FTC guidance https://www.ftc.gov/business-guidance/resources/complying-take-it-down-act ·
2257 regs https://www.law.cornell.edu/cfr/text/28/75.1 ·
Cal. Civ. 1708.86 https://law.justia.com/codes/california/code-civ/division-3/part-3/section-1708-86/ ·
NCII state laws https://cybercivilrights.org/nonconsensual-distribution-of-intimate-images/ ·
FSC v. Paxton https://www.supremecourt.gov/opinions/24pdf/23-1122_3e04.pdf · Texas 129B.003 https://law.justia.com/codes/texas/civil-practice-and-remedies-code/title-6/chapter-129b/section-129b-003/ ·
AV state tracker https://avpassociation.com/us-state-age-verification-laws-for-adult-content/ ·
Cal. SB 243 https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202520260SB243

EU: DSA text https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:32022R2065 · Art. 16 https://dsa-library.com/article/16/ · Art. 17 https://dsa-library.com/article/17/ · Art. 19 https://dsa-library.com/article/19/ · Art. 28 https://dsa-library.com/article/28/ ·
Minors guidelines https://digital-strategy.ec.europa.eu/en/library/commission-publishes-guidelines-protection-minors ·
AI Act Art. 50 https://artificialintelligenceact.eu/article/50/ · Commission FAQ https://digital-strategy.ec.europa.eu/en/faqs/transparency-obligations-under-article-50-ai-act ·
GDPR Art. 9 https://gdpr-info.eu/art-9-gdpr/

UK: OSA s.4 https://www.legislation.gov.uk/ukpga/2023/50/section/4 · s.12 https://www.legislation.gov.uk/ukpga/2023/50/section/12 · s.236 https://www.legislation.gov.uk/ukpga/2023/50/section/236 · Sch. 7 https://www.legislation.gov.uk/ukpga/2023/50/schedule/7 ·
Ofcom gen-AI letter https://www.ofcom.org.uk/online-safety/illegal-and-harmful-content/open-letter-to-uk-online-service-providers-regarding-generative-ai-and-chatbots/ ·
Ofcom HEAA guidance https://www.ofcom.org.uk/siteassets/resources/documents/consultations/category-1-10-weeks/statement-age-assurance-and-childrens-access/guidance-on-highly-effective-age-assurance-and-other-part-5-duties.pdf?v=388810 ·
Geo-blocked site fine https://www.biometricupdate.com/202608/ofcom-fines-geoblocked-porn-site-signaling-tougher-age-assurance-enforcement ·
CPS obscene publications https://www.cps.gov.uk/legal-guidance/obscene-publications · CJIA s.63 https://www.legislation.gov.uk/ukpga/2008/4/section/63 · CJA 2009 s.62 https://www.legislation.gov.uk/ukpga/2009/25/section/62

Germany: § 184 https://www.gesetze-im-internet.de/stgb/__184.html · § 184a https://www.gesetze-im-internet.de/stgb/__184a.html · § 184b https://www.gesetze-im-internet.de/stgb/__184b.html · § 173 https://www.gesetze-im-internet.de/stgb/__173.html ·
FSM closed user groups https://www.fsm.de/wissen/a-bis-z/altersverifikationssysteme-geschlossene-benutzergruppen/ ·
KJM blocking order https://www.kjm-online.de/presse/pressemitteilungen/kjm-ordnet-sperre-gegen-grosses-pornoportal-an/ · KJM on chatbots https://www.kjm-online.de/pressemitteilungen/helfer-oder-risiko-chatbots-im-alltag-von-jugendlichen/

Payments: Stripe restricted businesses https://stripe.com/legal/restricted-businesses · MATCH https://docs.stripe.com/disputes/match ·
Mastercard AN 5196 https://segpay.com/MC_RevisedStandardsForNewSpecialtyMerchantRegistrationRequirementsForAdultContentMerchants.pdf · Mastercard announcement https://www.mastercard.com/news/perspectives/2021/protecting-our-network-protecting-you-preventing-illegal-adult-content-on-our-network ·
Visa VIRP https://www.legitscript.com/regulatory-and-card-brand-compliance/visa-integrity-risk-program/ · LegitScript 2026 https://www.legitscript.com/regulatory-and-card-brand-compliance/adult-escort-and-dating-merchants-are-your-practices-in-line-with-virp-updates/ · Segpay on Visa rules https://segpay.com/blog/visa-unveils-new-regulations-for-content-providers/ ·
Segpay prohibited content https://gethelp.segpay.com/docs/Content/ComplianceDocs/ProhibitedContent.htm · Segpay UGC https://gethelp.segpay.com/docs/Content/ComplianceDocs/UserGeneratedContent.htm ·
CCBill via Franco 2026 https://journals.sagepub.com/doi/10.1177/14614448241303465 · Paxum https://www.paxum.com/legal/terms-and-conditions/ · Ko-fi https://help.ko-fi.com/hc/en-us/articles/360007937553-Ko-fi-Content-Guidelines ·
G2RS monitoring https://g2risksolutions.com/persistent-merchant-monitoring/ · NOWPayments ToS https://sandbox.nowpayments.io/doc/tos.pdf?v=1.1
