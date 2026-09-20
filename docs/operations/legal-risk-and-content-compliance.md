# Legal risk & content compliance

> Engineer's risk map compiled from research (2026-08-04). **Not legal advice** —
> validate the load-bearing decisions (ToS, age verification, payment processing)
> with a Canadian internet/tech lawyer.
>
> **2026-09-19:** the per-category content rules, the law by jurisdiction with
> sources, and the processor prohibited lists now live in
> [`content-policy-legal-reference.md`](content-policy-legal-reference.md). Note
> that its §1.3 records that the "public surface is SFW / `hideNsfw`" property
> described in §2 below is **not implemented** in code.

Char's exposure profile: 18+ AI character-chat platform with user publishing,
AI image generation, and Stripe payments, operated by a Canadian corporation
serving (among others) US users.

---

## 0. Recommended posture (the safest configuration)

Core principle: **never let one email kill the business, and never be the
platform where a minor appears — as a user or in an image.** Everything below
falls out of those two. Not the most profitable posture; the most survivable.

1. **Public surface SFW by construction.** Enforce an SFW-presentable bar in
   `publish_screen` for everything logged-out-reachable (Discover, `/c/[id]`,
   `/s/[id]`, gallery, OG images); explicit content behind auth + 18+ consent.
   One decision that simultaneously survives crawler review, makes the Stripe
   description honestly defensible, satisfies adult-processor underwriting,
   and keeps Google's index clean.
2. **Stripe honestly-but-carefully, exits pre-built.** Onboarding description
   favorable but never false (the MATCH asymmetry makes honesty the safety
   play); clear descriptor, instant refunds, chargebacks ≈ 0. Exits built
   *before* any review: direct crypto rail live (NowPayments/BTCPay — never a
   card-fronted on-ramp), Segpay/CCBill application drafted and ready to
   file. Converts Civitai's extinction event into a bad month.
3. **CSAM/minor gate = the hardest system in the product.** Vendor classifier
   in `image_screen` (Sightengine/Hive: apparent-minor + celebrity),
   fail-closed; NCMEC flow current. The only category with personal criminal
   exposure no corporate structure or border touches — engineering priority
   over everything else here.
   **As shipped (2026-08-17):** apparent-minor is the *only* verdict that
   blocks a generation, and it is the reason `CHAR_IMAGE_SCREEN` must be `on`
   in any environment serving real users (`check:env` fails a production env
   file without it). The flag defaults OFF, so a stock install is running on
   the checkpoints' age negatives and Cloudflare CSAM scanning alone.
4. **Ban real-person likeness in image gen** — written policy, enforced at
   PUBLISH (`publish_screen`, still fail-closed) and **labelled, not blocked,
   at generation.** Owner call 2026-08-17: the symmetric version refused the
   platform's own safe output (a clothed portrait, refused as "a recognizable
   real person in an intimate context") while passing fully explicit renders,
   so on the private side a likeness concern now yields `flag` + `explicit` and
   the image is delivered. Fastest-moving legal area (Take It Down Act, Grok
   suits); revisit if the flag queue shows real likeness traffic rather than
   classifier noise.
5. **Cheap paperwork:** DMCA agent (~$6), one Canadian tech-lawyer consult on
   ToS/AUP/privacy (governing law, arbitration, UGC responsibility).
6. **Answer every complaint fast, forever.** The people who end up in court
   ignored six emails; the 24 h SLA is legal strategy, not just product.

Explicitly **not** doing (for now): preemptive move to an adult processor
(revisit at real revenue or first Stripe question); card→crypto on-ramps (the
transaction-laundering configuration — worse than either rail alone);
multi-MID/sticky.io routing (stage-two: add a second MID + orchestration once
one high-risk MID is live and revenue justifies redundancy); anything that
involves misrepresenting the business to a processor (five-year personal
tail; every honest path avoids it).

You can't buy certainty in this category — you buy **survivability**:
adults-only, clean public surface, honest processor relationship, pre-built
fallback rails, airtight minor protection, fast complaint response.

---

## 1. Realistic risk ranking

The chance of being *sued* is low. The chance of being *cut off* is much higher.
Small platforms almost never get sued out of the gate — what actually kills apps
like this, in order of likelihood:

1. **Payment processor termination.** Stripe's restricted-business list
   prohibits adult content/services. An 18+ character-chat app with NSFW image
   generation is territory where Stripe closes accounts on review, often holding
   funds 90–180 days. This is the single most probable existential event — an
   email, not a lawsuit. Mitigations: an adult-friendly processor (CCBill,
   Segpay, Epoch) or keeping the paid tier strictly SFW. Decide **before** they
   notice, not after.

   **The ban follows the owner, not just the business.** Stripe's KYC ties the
   account to the principal (name, DOB, SIN); a terminated principal can't open
   a new Stripe account for a rebranded business — accounts are linked and
   evasion attempts shut down. The serious escalation is the **MATCH list**
   (Mastercard's industry-wide terminated-merchant blacklist, a.k.a. TMF): if
   Stripe's acquiring bank reports the termination there — typical for illegal
   content, fraud, or chargebacks; less common for a simple prohibited-business
   closure — the listing names **the business AND its principal owners
   personally** and lasts **five years**, making mainstream card processing
   hard to get for *any* business the owner starts in that window. (High-risk
   processors still accept MATCH-listed merchants, at worse rates.) There is no
   fine, lawsuit, credit-score, or personal-banking consequence — termination
   is a private contract ending, not a legal sanction.

   **Therefore: leaving Stripe ≠ being terminated by Stripe.** Migrating to an
   adult processor (or splitting billing so Stripe only ever sees a SFW
   product) on our own schedule preserves the owner's Stripe standing for
   every future venture. Honesty in onboarding matters for the same reason:
   "terminated for prohibited business" is recoverable; "terminated for
   misrepresentation" is what gets MATCH-listed.

2. **Cease-and-desist / DMCA takedowns.** User-published characters based on
   copyrighted IP (anime, game, film characters) or real people draw takedown
   notices first, lawyers second. Protection = acting like a platform:
   registered DMCA agent (US Copyright Office, ~$6, online), a takedown flow,
   and honoring it. The moderation queue + removal cascades are most of the
   machinery; agent registration is the cheap missing formality.

3. **Real-person likenesses + image generation.** Highest *legal* severity
   area. Sexual imagery of identifiable real people violates the US Take It
   Down Act (2025) and similar laws elsewhere; right-of-publicity claims are
   the one place individuals do sue small platforms. The fail-closed
   `image_screen` / `publish_screen` gates matter here — the open question is
   whether they specifically catch celebrity/real-person output, not just
   generic NSFW.

4. **Age-verification regulation.** Char's birthdate floor + minor lockout are
   self-attestation. Fine in most of the US for now, but the UK Online Safety
   Act and a growing list of US states (Texas, Louisiana, …) require *actual*
   verification for adult content, enforced by regulator fines. Pragmatic
   interim: geoblock those jurisdictions until a verification vendor is
   affordable.

5. **CSAM.** Not a lawsuit risk — a criminal one, effectively strict liability,
   and it pierces both the corporate veil and the border (US–Canada cooperate
   closely). Guardrails on text and image generation involving minors must be
   the hardest gate in the product. In the US, discovered CSAM triggers a
   mandatory NCMEC report — detection tooling and the reporting flow go
   together.

**What Char already has going for it:** the 18+ platform gate, per-visit
consent, content reports with a 24 h SLA, moderation queue, removal cascades
with audit trails, fail-closed publish/image screens. That is what "we acted
responsibly as a platform" looks like.

**Cheapest gaps to close, in order:** DMCA agent registration → lawyer-reviewed
ToS/AUP + privacy policy → a Stripe plan → an explicit real-person-likeness
policy in image gen.

---

## 2. Payments: how the NSFW-friendly rails actually work

### Why Stripe can't serve this category

Not morality — card-network economics. Visa/Mastercard classify adult content
as high-risk (elevated chargebacks from "friendly fraud", fraud exposure,
reputational rules). Serving it requires per-network specialty registration
(Visa Integrity Risk Program, Mastercard specialty-merchant registration,
~$500–1,000/yr each) plus the content-compliance regime Mastercard imposed
after the 2020 Pornhub scandal (AN 5196: pre-publication content review,
consent documentation for UGC, complaint mechanisms). Stripe is an aggregator
optimized for instant low-risk onboarding; it prohibits the category rather
than underwrite it.

### How adult processors differ (CCBill, Segpay, Epoch, Verotel)

- **Underwriting up front, stability after.** They review the actual site
  (content, § 2257 records, moderation, ToS) *before* approval. Once approved,
  the business model is contractually allowed — the categorical termination
  risk goes away. That stability is the product.
- **They carry the network relationship**: registrations, AN 5196 compliance,
  chargeback-ratio monitoring. Some (Epoch, Verotel, Vendo) act as **merchant
  of record** — the sale is legally theirs, their descriptor on the statement,
  most compliance liability absorbed. Simplest integration, highest fee.
- **Cost: ~10–15%** (vs. Stripe 2.9% + 30¢), often plus a 5–10% rolling
  reserve held ~6 months, setup fees, and network registration passed through.
  Ballpark figures — real numbers come from applying.
- **Chargeback machinery built in**: pre-chargeback alerts, discreet-but-
  recognizable descriptors, threshold management.
- **Content rules stricter than law**: card networks ban legal-but-
  unprocessable categories (non-consent themes, incest, bestiality) and are
  explicitly cautious about **AI-generated adult content**, especially
  real-person likeness. Underwriting will review Char's generation guardrails —
  the fail-closed screens are also what gets us *approved for payments*.

**An adult processor is not un-bannable** — it removes the categorical risk
("what you are") but keeps operational risks ("what you do"): chargeback
ratios (~1% network threshold — the #1 way adult merchants die; managed via
clear descriptors, easy cancellation, fast refunds), content violations
slipping past moderation (the kind that MATCH-lists), misrepresentation, and
the rare network-level rug (Visa/MC cut Pornhub off directly in 2020 — no
processor shields from the networks themselves).

### What similar platforms actually use (researched 2026-08)

| Platform | Strategy | Result |
|---|---|---|
| JanitorAI | **Stripe** + "AI compute subscription" framing + backup entity (Dulova Investments Ltd, Cyprus) named in ToS | Surviving at scale; categorical risk live, hedged |
| SpicyChat | High-risk-tolerant gateway (**Sticky.io**) + crypto | Stable middle path |
| Candy.ai (Ever AI) / Muah.AI | Discreet-descriptor cards ("Ever AI" on statements) + native crypto | Stable |
| **Civitai** | Cards until **terminated May 23 2025** over AI NSFW imagery → emergency crypto (**NowPayments**: USDC/USDT/ETH/LTC/SOL/…, $1 flat fee) | **The failure mode, realized** |
| Venice.ai | Crypto/token-native by design: credits (100 = $1), VVV staking = API compute, DIEM ($1/day perpetual credit), x402 agent payments | Immune to card networks; niche-audience tax |

**The Civitai lesson is the load-bearing one for Char** — closest comp
(AI image generation with NSFW): they had *already* banned real-person
deepfakes and tightened moderation, and the processor deemed the updates
"insufficient" and terminated anyway, as the Take It Down Act landed. For
AI-generated NSFW specifically, card-network tolerance is *worse* than for
traditional adult content (deepfake/CSAM anxiety sits directly on it), and
moderation quality does not guarantee the card relationship. Reactive
migration = revenue cliff + negotiating with zero leverage.

### The "selling compute" framing — what it does and doesn't protect

JanitorAI's play (sell an "AI compute subscription"; the NSFW is free UGC
nearby) is **a detection hedge, not a shield**. On manual review, Stripe
classifies what the business *is* — homepage, marketing, what users visibly
do, where credits are spent. If credits are predominantly spent on explicit
generation, the funds-usage conclusion is "adult service billed in credits",
whatever the invoice says.

**The misrepresentation trap is the asymmetry to respect.** Terminated as
"prohibited business we discovered" → recoverable. Terminated as
"misrepresented at onboarding" → the MATCH-list class (owner, 5 years). So the
onboarding description must be favorable but *true*. Char is better positioned
here than most: the µUSD wallet literally is metered compute (per-token, per-
image, provider passthrough) — "prepaid credits for AI character chat and
image generation" is materially accurate in a way "$9.99/mo NSFW site" never
is.

Risk-managed version of the play:
1. Onboarding description favorable but never false.
2. Public/logged-out surfaces strictly SFW; explicit content behind auth +
   18+ consent (gates exist; the open product decision is the public
   gallery/Discover default).
3. Chargebacks ≈ 0 (clear descriptor, one-click refunds, easy cancellation) —
   chargebacks are the #1 review trigger.
4. Fallback pre-built: crypto rail live, adult-processor/Sticky.io
   application drafted. Termination email → weeks of disruption, not months.

Net: Stripe can't be made *safe*, only *survivable* — lower the review
probability, cap the damage. JanitorAI runs exactly this play (hence their
Cyprus backup entity — *they* don't consider it security either).

### How deep merchant-site monitoring crawls

Stripe doesn't publish its crawler config, but the industry machinery (card-
network-mandated persistent-monitoring vendors: G2 Risk Solutions,
LegitScript, Webshield) is well understood:

- **Sitewide crawl of everything public, not a homepage check.** Search-
  engine-style link following, keyword lists (adult terms, many languages) +
  nudity image classifiers over every publicly reachable page. `robots.txt`
  is ignored. Text keyword matching is their *cheapest, most reliable*
  signal — explicit **prose** on public pages is at least as detectable as
  explicit images.
- **Off-domain too:** Google's index of the site, Reddit/reviews describing
  what the product is for, app-store listings, social. The effective public
  surface = whatever Google can see.
- **Login walls stop the automated layer** — but escalated review doesn't
  stop there: a human analyst creates an account like any user (the 18+
  gate/consent modal are just clicks to them), and transaction-laundering
  investigations make **test purchases** to see what the money buys.
- **Review triggers:** chargebacks, complaint volume, card-network referrals,
  press coverage, sudden volume changes, periodic re-crawls.

**Char's crawlable surface is the entire community layer** (see
`src/proxy.ts` `PUBLIC_PATHS` — it is literally the definition): Discover
(`/`), public character pages (`/c/[id]`) incl. descriptions + greetings,
profiles (`/u/[handle]`), shared chats (`/s/[id]` — long-form prose!), the
image gallery, tag pages, OG images. One indexed public character page with
an explicit description is equivalent to putting it on the homepage. In our
favor: if `publish_screen` enforces a "public = SFW-presentable" bar, the
crawlable surface is clean **by construction** — the strongest version of the
compute-framing play. Worth a periodic self-audit: crawl production
logged-out and grep it the way G2 would.

### Auth-gating NSFW: what it buys (and doesn't)

Current Discover architecture (verified in code, 2026-08): the server strips
NSFW cards from the payload until the per-visit consent cookie is set
(`hideNsfw` in the Discover page), so dumb crawlers and **Googlebot** already
see a clean feed — a genuinely strong server-side property. But the consent
modal is not a boundary: compliance crawlers click through age-gate
interstitials as standard methodology (card networks require monitoring
*behind* age gates), and post-consent the NSFW card text is in the serialized
payload even with the After Dark toggle off (client-side filter hides pixels,
not strings). **Flipping the toggle default is cosmetic for review purposes.
The boundary that counts is auth** — the one wall the automated layer can't
cross: logged-out surfaces SFW always (server never includes NSFW for
anonymous visitors; After Dark prompts sign-in), consent+toggle govern only
signed-in users. Must extend to deep links too: `/c/[id]`, gallery, `/s/[id]`,
OG images — deep links bypass Discover entirely.

**Auth-gating is not ban immunity.** Stripe's policy is about what the
business *is*, not what's public; an escalated review (analyst account, test
purchase) still sees the product and can classify it. What the gate buys:
(1) the automated layer — the overwhelming majority of all reviews — goes
blind; (2) escalation needs a trigger (chargebacks, complaints, press), which
a clean surface + clean ops may never supply; (3) if reviewed anyway, the
report reads "restricted to registered age-attested accounts, honest
merchant" → the recoverable termination class, not the MATCH class. Lower
probability, capped severity, never zero — hence the pre-built exits.

### Publish-time screening is tractable (not "moderate everything")

The "classifying all UGC is impossible/expensive" worry overstates the
requirement. What makes it feature-sized:

1. **Only published content matters** — private chats/characters don't exist
   for crawlers or card networks. Every item enters the public layer through
   one door (a publish action) where fail-closed screens already run
   (`publish_screen`, `image_screen`). One-shot cost per publish: fraction of
   a cent for a card text screen, ~$1–3/1k images via vendor — noise next to
   the 7–12-point fee delta of an adult processor on all revenue.
2. **Conservative labeling, not accurate classification.** The failure modes
   are asymmetric: SFW-mislabeled-NSFW just sits behind the auth gate (cheap);
   NSFW-mislabeled-SFW is the only miss that matters. So: when unsure, gate
   it. A mediocre classifier with a cautious threshold yields a clean public
   surface + a slightly over-full After Dark. The `nsfw: boolean` label
   already exists on published cards.
3. **Inheritance eliminates the expensive cases.** A chat published from an
   NSFW character is NSFW — inherited, zero transcript analysis. Same for
   images generated in an NSFW character's context and remixes of NSFW
   characters. Labels flow down the content graph; only publishes rooted in
   SFW sources need text screening (where explicit content is rare, and the
   existing chunking/input-budget machinery applies).
4. **The legal/network standard is process, not omniscience** (Mastercard
   AN 5196: review before publication + complaint mechanism + act on
   reports = `publish_screen` + report system + 24 h SLA). Misses that were
   screened, conservatively labeled, reportable, and removed fast = compliant
   posture. Nobody in the chain expects zero misses.

Net new work for SFW-by-construction: publish screens emit an SFW/NSFW
verdict (prompt/output change — they already run), inheritance rules for
chats/images/remixes, and public queries exclude NSFW for anonymous visitors.
A feature-sized diff, not a company-sized burden.

### Implications for Char

1. **The prepaid credits wallet is the right shape** (same as Venice's credits
   and Civitai's Buzz): a wallet top-up ports across rails — card today,
   crypto tomorrow — without touching the product.
2. **Stand up a crypto rail before it's needed** (e.g. NowPayments, as
   Civitai did under duress). Every platform in the table runs one.
3. **Decide the card posture deliberately**: JanitorAI-style mainstream rails
   with hedges (compute framing, neutral entity, prepared fallback) vs.
   adult-processor underwriting (Sticky.io as middle path). Either is
   defensible; drifting into a Stripe review unprepared is not.

---

## 3. Image-screening vendor landscape

No service certifies an image as "legal" — legality is jurisdictional and no
vendor takes that liability. What exists is moderation APIs classifying the
risk categories that make AI images illegal:

| Category | Vendors | Notes |
|---|---|---|
| CSAM | **Thorn Safer** | Industry standard for genAI platforms: hash-matching **plus** classifiers that catch novel content (AI images are new by definition). Enterprise minimums. |
| CSAM (known-hash) | **Microsoft PhotoDNA** | Free for qualified services; hash-only, so misses freshly generated content. Worth having as a layer. |
| Apparent minors | **Hive AI**, **Sightengine** | "Apparent minor" classifiers — the class that matters most for an 18+ generator; catches minor-*coded* output hash lists never will. |
| Real-person likeness | **Hive** (celebrity face recognition), **Sightengine**; **StopNCII** hash list | The only automated way to catch generated output of an identifiable person, not just the prompt. |
| Commodity NSFW/violence | Azure AI Content Safety, AWS Rekognition, Google SafeSearch, OpenAI omni-moderation (free) | Fine for policy tiers; not sufficient for the legal categories above. |
| Full T&S platforms | ActiveFence, Checkstep, Unitary | Overkill at current scale. |

**Fit for Char:** the fail-closed `image_screen` is already the right
architecture — a screen the bytes must pass before storage/publishing. Upgrade
path: make a vendor call part of that screen alongside the LLM judgment. At
current scale, **Sightengine or Hive first** — self-serve, ~$1–3 per 1k images
(slots into the existing per-image margin model), one call covers NSFW +
apparent-minor + celebrity match. Thorn Safer is the gold standard for the CSAM
piece; PhotoDNA is the free interim layer.

Distinct concern: **C2PA / Content Credentials** is *provenance* (labeling
images as AI-generated), not content risk. May become relevant via EU AI Act
transparency obligations (we would be required to disclose images are
synthetic).

---

## 4. Canadian incorporation vs. US plaintiffs

Yes, a US plaintiff can sue a Canadian company — serving US users and taking US
money is generally enough for a US court to accept jurisdiction. But in
practice:

- **A US judgment must then be enforced in Canada.** With no US assets (bank
  account, office), the plaintiff needs a second Canadian proceeding; Canadian
  courts enforce legitimate US money judgments but not ones offending Canadian
  public policy. The double hurdle deters most plaintiffs against small foreign
  companies.
- **Litigation costs the plaintiff tens of thousands up front** with no
  guarantee of collecting. The realistic sequence is email → C&D → takedown
  demand → only then maybe a lawsuit. Multiple cheap exits exist before a
  courtroom.
- **Incorporation does its main job:** the company gets sued, not the founder,
  absent fraud or knowingly criminal operation.
- **Two exceptions where the border doesn't help:** criminal law (CSAM —
  personal liability, cross-border cooperation), and the fact that an
  outstanding US judgment follows the company into any future US fundraising,
  banking, Delaware flip, or acquisition.

Staying safe is boring hygiene: answer every complaint email fast, honor
takedowns, keep the moderation SLA, keep CSAM screening airtight, and put a
governing-law / arbitration clause in the ToS (won't always hold, but raises
plaintiff cost).

---

## 5. Case studies — who gets sued in this category

**JanitorAI — zero lawsuits.** The largest unfiltered NSFW character platform
(launched June 2023, tens of millions of users). Plenty of controversy
(unencrypted chat-log storage, moderation drama, the OpenAI reverse-proxy era)
but no courtroom. Notably it is **not** offshore: **Janitor, Inc. is a Delaware
corporation** (founder/CEO Jan Zoltkowski, San Francisco), publishing a US
§ 2257 compliance statement and a complaints policy. They survive by being
adults-only with a ToS/DMCA/complaints apparatus — in the most sue-friendly
jurisdiction on earth. (Beware copycat domains — janitorai.ai, janitorai.pro,
janitor.ai — with fake/unrelated terms pages; janitorai.com is the real one.)

**Character.AI — sued repeatedly, settled.** Lawsuits since Oct 2024 from
families of harmed/deceased minors; May 2025 federal ruling that chatbots are
**products** subject to product-liability law (First Amendment defense
rejected); Jan 2026: Character.AI + Google settled five suits (confidential,
no admission); Texas deceptive-trade-practices investigation (Aug 2025);
Pennsylvania suit over chatbots posing as licensed medical professionals
(May 2026). Response: banned under-18 open-ended chat (Nov 2025) + third-party
age assurance.

**xAI / Grok — sued Mar 2026** after "spicy mode" allegedly generated CSAM,
including real Tennessee minors' photos used to generate abuse imagery.

**The pattern:** nobody in this category has been sued for hosting adult
content *for adults*. Every lawsuit involves **minors** — as harmed users or as
depicted subjects. Character.AI's exposure wasn't NSFW (they filtered it
aggressively); it was a teenage user base. An adults-only platform with real
moderation infrastructure is categorically safer. And post-ruling, chatbots are
*products*: "users generated it" defenses are weakening, so **design-level
safeguards (screens, lockouts, refusals) are what count as due care**.

---

## 6. Action checklist

> The payments-specific items below are superseded by the ordered, audit-
> grounded plan in **[`stripe-survival-plan.md`](stripe-survival-plan.md)** —
> work from that document; this list remains for the non-payments items
> (DMCA agent, lawyer ToS, likeness policy).

- [ ] Register a DMCA agent with the US Copyright Office (~$6).
- [ ] Lawyer-reviewed ToS/AUP + privacy policy (governing law, arbitration,
      user-content responsibility). One consult with a Canadian tech lawyer.
- [ ] Decide the payments posture (see §2: mainstream-rails-with-hedges vs.
      adult-processor underwriting vs. SFW-split) **before** Stripe reviews
      the account — a voluntary exit keeps the owner's Stripe standing; a
      termination can MATCH-list the owner personally for 5 years (see §1).
- [ ] Stand up a crypto payment rail (e.g. NowPayments) for wallet top-ups
      **before** it's needed — Civitai's emergency migration is the
      counterexample.
- [ ] Implement SFW-by-construction (§2 "auth-gating" + "publish-time
      screening"): publish screens emit an SFW/NSFW verdict (conservative:
      unsure → NSFW), inheritance rules (NSFW character → its published
      chats/images/remixes), and public queries exclude NSFW for anonymous
      visitors — including deep links (`/c/[id]`, gallery, `/s/[id]`, OG).
      The After Dark toggle default is cosmetic; don't mistake it for the fix.
- [ ] Run a logged-out self-crawl of production, grepping text + images the
      way a monitoring vendor would (§2) — repeat periodically.
- [ ] Harden `image_screen` with a vendor classifier (Sightengine or Hive:
      apparent-minor + celebrity classes); keep it fail-closed.
- [ ] Write down the real-person-likeness policy for image gen and enforce it
      in the screen.
- [x] NCMEC reporting flow — already documented in
      [`moderation-runbook.md`](moderation-runbook.md) (CyberTipline procedure
      + 90-day preservation duty).
- [x] Age-verification jurisdictions — UK/US-states geo-block already at the
      edge, see [`cloudflare.md`](cloudflare.md). Keep the list current as new
      laws land.
- [ ] Keep the complaint-response habit: fast replies, honored takedowns,
      moderation SLA met.

---

## Sources

- [JanitorAI Terms of Service](https://janitorai.com/term) ·
  [§ 2257 compliance](https://janitorai.com/compliance) ·
  [complaints policy](https://janitorai.com/complaints)
- [Science Times — Jan Zoltkowski profile](https://www.sciencetimes.com/articles/49414/20240324/a-lightning-success-jan-zoltkowskis-meteoric-rise-with-janitorai.htm)
- [TruLaw — Character.AI lawsuit tracker](https://trulaw.com/ai-suicide-lawsuit/character-ai-lawsuit/) ·
  [SoftwareSeni — Character.AI lawsuits 2026](https://www.softwareseni.com/character-ai-lawsuits-2026-what-happened-what-courts-are-examining-and-why-it-matters/) ·
  [First Amendment ruling coverage](https://allaboutlawyer.com/character-ai-lawsuit-latest-2025-federal-judge-denies-first-amendment-defense-as-multiple-families-file-claims-after-teen-deaths/) ·
  [July 2026 update](https://callfob.com/character-ai-lawsuit/)
- [SCAND — xAI Grok CSAM lawsuit](https://scand.ai/scandal/xai-grok-csam-lawsuit-controversy) ·
  [AOL — Tennessee minors v. Grok](https://www.aol.com/articles/tennessee-minors-allege-grok-generated-213757016.html)
- [Shapes — JanitorAI controversies](https://shapes.inc/fandom/janitor-ai/controversies) ·
  [ts2.tech — JanitorAI overview](https://ts2.tech/en/janitor-ai-the-unfiltered-chatbot-revolution-hooking-millions-and-stirring-controversy/)
- Payments: [JanitorAI subscription FAQ (Stripe)](https://help.janitorai.com/en/article/faq-subscriptions-1o8ccf2/) ·
  [Candy.ai billing (Ever AI descriptor)](https://everai.zendesk.com/hc/en-us/sections/31412799416345-Payments-and-Billing) ·
  [ATLOS — adult payment gateways](https://atlos.io/blog/best-payment-gateways-for-adult-sites) ·
  [PayFirmly — NSFW AI payment orchestration](https://www.payfirmly.com/blogs/nsfw-ai-payment-processing-orchestration)
- Civitai termination: [Civitai's announcement](https://civitai.com/articles/14945/credit-card-payments-pausing-may-23-2025) ·
  [Decrypt](https://decrypt.co/322197/civitai-crypto-credit-card-processor-ban-ai-explicit-content) ·
  [Unite.AI — crisis + Take It Down Act](https://www.unite.ai/civitai-in-new-payment-provider-crisis-as-trump-signs-anti-deepfake-act/)
- Venice.ai model: [Datawallet — Venice AI explained](https://www.datawallet.com/crypto/venice-ai-explained) ·
  [venice.ai/token](https://venice.ai/token)
