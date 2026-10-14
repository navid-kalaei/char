# Signup credit & onboarding funnel — recommendation

> **Status 2026-10-14:** the FLAT grant shipped — $1.00 once per verified,
> onboarded person, expiring after 14 days, $200 campaign budget, admin-editable
> on `/admin/promo/signup-grant` (`docs/architecture/promotions.md` §5.6). The
> milestone checklist below is still OPEN and unbuilt.

*Written 2026-08-26. Design-only when written. Prices cited are the
real, current, measured numbers (`platform-cost-breakdown.md`,
`creator-schema.ts`), not the archived speculative projections in
`docs/archive/memory/memory-and-dynamic-characters.md` §12.9.*

## The ask

Give new signups a free wallet credit so they can explore the platform
(chat, character creation, image generation/remixing) before paying anything.

## Per-action cost (what the credit actually buys)

Everything sells at 3× COGS (`MARGIN_TARGET`), so COGS ≈ charge ÷ 3 across the
board — the ratio doesn't shift by feature.

| Action | Charged | Source |
|---|---|---|
| Chat turn | ~$0.007 | measured, char-prime benchmark |
| Character idea/"deal" card | ≈$0.002–0.008 (cost-plus, host-dependent; est. ≈$0.005) | `managedChargeMicro` (B13, 2026-09-17) |
| Full character build | $0.05 (flat) | `CREATOR_BUILD_PRICE_MICRO` |
| Image gen — quality | $0.015 | `platform-cost-breakdown.md` |
| Image gen — quick | $0.00375 | `platform-cost-breakdown.md` |
| Image remix (img2img) | same as gen | billed by step count, not by mode |

## Recommended amount: $2.00, one wallet, no per-feature splits

A $2 credit covers a full first session with room to spare: 1 character
build ($0.05) + 5 deal cards ($0.0105) + 10 quality images ($0.15) +
**~250 chat turns** off the remainder. Don't ring-fence separate buckets per
feature — one pool, spent in whatever order the user wants.

- **$1** still gives ~140 chat turns; halves platform exposure if you want to
  start conservative.
- Stay under **$3** — past that you're eating a meaningful chunk of a paying
  user's first real month for someone who hasn't converted.
- Expire in **~14 days** — caps indefinite liability and creates urgency to
  convert before it's gone.

### Platform exposure

COGS per signup ≈ charge ÷ 3 → **~$0.67** at $2, if a user burns the whole
credit. That's:
- Trivial against the $10/day `PLATFORM_COGS_DAILY_CAP_MICRO` alarm (one-time
  per user, not recurring).
- At 150 registered users (current measured break-even point, per
  `platform-cost-breakdown.md`) → **~$100 total wallet value / ~$33 real
  COGS** — a rounding error next to ~$35–60/mo fixed infra.
- Well under `MAX_CUSTOM_CODE_GRANT_MICRO` ($5, your existing ceiling for
  guessable/public promo codes) and far under `MAX_GRANT_MICRO` ($100 hard
  typo-guard ceiling).

## Better than a lump sum: drip-feed it across a milestone flow

Same pool, split across milestones instead of handed out all at once — now
**$2.50 across 5 steps** (still under the $3 ceiling above). This outperforms
a flat grant for two separate reasons — sequencing and visibility — not just
"more touchpoints."

### 1. Order steps to mirror the platform's natural depth

Not alphabetical, not by ease — by what a real exploration path looks like,
so each unlock also serves as the tour.

**⚠ Step 1 cannot be "earned" — it has to be pre-funded.** A milestone that
pays out *after* sending the first message is circular: a $0 wallet can't send
that message to trigger the reward. So step 1 is a **welcome balance**,
granted automatically the instant the account is created — same mechanism as
`studio_first_free` (system-triggered, claimed once, before the user does
anything), not something the user does to unlock it. It still shows as
"claimed" on the checklist for the visibility effect; it just isn't gated on
an action. Everything from step 2 onward is a genuine earned unlock, funded
by real balance the user already has.

1. **Welcome balance** ($0.50, auto-granted on signup) — sized for the "first
   10 messages" ask: at ~$0.007/turn, 10 messages ≈ $0.07, so $0.50 covers
   ~70 turns before they'd ever need step 2's unlock to keep chatting.
2. **Open a character from Discover** ($0.50) — low effort, shows breadth /
   social proof, gets them off the one character they landed on.
3. **Build your own character** ($0.50) — real investment; this is the step
   most likely to be skipped without a nudge, so it's worth a dedicated
   reward rather than assuming they'll find the creator organically.
4. **Generate or remix an image for it** ($0.50) — the visual payoff moment;
   naturally the last step since it needs a character to exist first.
5. **Publish the character** ($0.50) — the capstone step; see §1c below for
   why this one is different from the other four and has to be gated.

### 1b. The Studio is a special case — it already funds itself

`src/lib/billing/promo/studio-free-grant.ts` ships a **separate, existing**
mechanism: `studio_first_free`. The moment a user first opens `/studio`, they
lazily get exactly one standard-tier image's price + $0.005 headroom, credited
live, computed from the catalog (never hardcoded), never expiring. This is
**not** the signup credit — it's already there today, independent of anything
in this doc.

Implication: milestone 4 above should not double-fund the case where the
"image for your character" happens to be generated in the Studio — the user
already gets that turn for $0 out of the signup pool. Two changes:

- **"Visit the Studio" is a checklist step with $0 additional credit.** Mark
  it done the moment `ensureStudioFreeGrant` fires (it already tells you
  `eligible`/claimed). The endowed-progress win still applies — the box still
  gets checked — it just isn't double-paying for a turn that's already free.
- **Reward going past the freebie instead:** a smaller top-up (~$0.25) for
  the first **remix** (reference img2img, strength 0.65 default) or the first
  turn on a **second** image — `studio_first_free` only covers turn one, so
  this is the behavior that actually proves they found and kept using the
  feature, not just poked it once.
- If a user's "generate an image for my new character" (milestone 4) happens
  to be their first Studio visit, they get the checklist credit for milestone
  4 from the signup pool as designed *and* the studio grant funds the turn
  itself — no conflict, just two independent wallet credits stacking, which
  is fine and not worth guarding against.

### 1c. Publishing is the one milestone that benefits other users

Every other milestone only helps the one user doing it. Publishing feeds
milestone 2 for *everyone else* — Discover only works as a cold-start hook if
there's real content in it, and published characters are that content. It's
worth encouraging deliberately, not leaving to chance.

It's also structurally different from the others in two ways:

- **Nearly free to reward.** Publishing is a metadata flip through the
  existing fail-closed `publish_screen` gate — no LLM/image spend. You aren't
  buying COGS exposure by rewarding it, unlike every chat/image milestone
  above.
- **The risk isn't cost, it's quality.** An ungated "publish for $0.50"
  invites a throwaway one-message character just to grab the credit — which
  actively poisons the Discover feed the whole flywheel depends on. That's a
  worse outcome than not rewarding it.

So the reward has to be **gated on investment, not on the click**:

- Only surface the publish CTA/credit after real engagement with the
  character — e.g. 10+ messages exchanged, or after the image step —
  proof it's something worth showing strangers, not milestone-4 leftovers.
- Keep it last in the sequence: it requires something worth sharing to exist,
  and it's the natural capstone (build → image → publish → get noticed).
- Pair the one-time credit with a stronger, durable hook: future
  comments/favorites/forks on the published character already route through
  the inbox (slice 6b). That notification loop is what turns "published once"
  into a returning habit — lean on it harder than the $0.50 in the CTA copy.
- Don't make it feel like a one-click cash grab. "One publication forever"
  per character is effectively permanent (removal is a moderation action, not
  a casual undo), and this is an 18+/NSFW platform — the CTA should read as a
  deliberate "make this public" choice with real confirmation, not frictionless
  credit-farming.

### 2. Make progress visible, not silent

A backend-only grant that just shows up in the wallet balance is
meaningfully weaker than the same grant shown as a checklist. The lift comes
from the **endowed-progress effect** — "2 of 4 done, $1 unlocked" — not from
the dollar amount itself. This is the one piece that costs real UI work: a
small persistent checklist/progress component, not just server-side grant
logic.

### 3. Reuse what already exists — don't build a framework

- Trigger milestones off events already emitted: `message_sent`,
  `character_opened`, character build completion, image generation
  completion. No new analytics infra needed.
- Grant mechanism mirrors `studio_first_free` — system-triggered,
  claim-once-per-user, not a redeemable/guessable code. Each milestone is a
  copy of that pattern, not a new promo kind.
- Stop at 3–4 steps. More steps rarely buys more conversion than the first
  couple and is pure maintenance surface — resist turning this into a
  badges/streaks/levels system. That's a materially heavier product bet than
  "help a new user find the whole platform in one sitting," and isn't what
  was asked for here.

## Open decision for the human

Ship as one flat $2 signup grant (simplest, ships fastest) vs. the 5-step
$0.50-each milestone flow (better activation, needs the checklist UI, and
milestone 5 needs a real engagement gate before it fires). The milestone
version is the recommendation, but it's the right call to make deliberately,
not default into — say so before either gets built.
