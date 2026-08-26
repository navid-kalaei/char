# Should we migrate existing users to a new default model?

I need your help thinking through a product + engineering decision. Please
**(1) explain the problem back to me** so I know you've understood it,
**(2) give me a set of recommendations**, and **(3) clearly highlight which
single option you think is best and why**. Push back if you think I've framed
something wrong, and tell me if a decision here needs information I haven't
given you.

Everything you need is below — you don't have access to the codebase, so treat
these facts as authoritative. They were verified by reading the source, not
recalled.

---

## The product

"Char" is a multi-user AI character-chat app (Next.js App Router, Postgres via
Drizzle). Users chat with AI characters. They can either bring their own API key
("BYOK") or use our **managed inference**: a curated catalog of branded models we
resolve to OpenRouter backends, billed from a **prepaid µUSD wallet** per token.
The app's defining constraint is strict per-user data isolation.

Pricing rule: **we sell at 3× our measured provider cost** (`MARGIN_TARGET` in
`src/lib/billing/margin-policy.ts`). Nothing reprices at runtime — the stated
policy is that *a quoted price must hold for the user who was quoted it*, so
repricing is always a deliberate operator action.

## What just changed

The managed catalog has 20 models (17 user-visible). We just added 12 and
switched the catalog's `defaultModelId`:

| | old default | new default |
|---|---|---|
| catalog id | `char-deep` | `char-deep-0813` |
| model | DeepSeek V4 Pro **0423** | DeepSeek V4 Pro **0813** |
| price (USD / 1M tokens) | $3.90 in / $7.80 out | **$2.00 in / $6.00 out** |
| context window | 1,048,576 | 1,000,000 |

0813 is the newer upstream build and costs us less, so at the same 3× margin it
sells for roughly **half**. Both models are still enabled and visible, listed
adjacent in the model picker (they share a display name and are told apart by a
small version chip: "0423" / "0813").

Quality has **not** been A/B tested between the two builds. We assume rough
parity because they're the same model family, but we have no evidence.

## The problem

**Changing `defaultModelId` does not move existing users.** Their chosen model is
persisted per-user, and the default is only consulted in two places
(`src/lib/settings/settings.ts`), both of which exclude an existing managed user:

1. `seedProfilesForRead()` — fires only for a **true first-run user**: no saved
   connection profiles, a factory-default connection (source+model untouched, no
   reverse-proxy / custom / Azure URL), and no saved API key anywhere. It steers
   them onto the catalog default.
2. `readEffectiveSettings()` — an instance-wide admin switch
   `managedInferenceEnabled` (currently **off**, defaults to `false`) force-routes
   connections onto the catalog default, but only when the user is **not already
   on managed inference**. Anyone already on Char is skipped.

Both are **read-time only and never persisted**. So a user who is already on
managed inference with a specific model matches neither path and keeps their old
model — in this case the 2× more expensive one — indefinitely.

This is deliberate, not a bug. The code comment says so explicitly, and the
pricing policy above is the reason: silently moving a user between models changes
their per-token rate without them asking. Here the move would be *cheaper*, but
the mechanism can't reason about direction — the same path pointed at a dearer
model would be a silent price hike.

## Constraints and facts that bound the solution space

- **A model ref is persisted in FIVE distinct places per user**, all inside a
  single JSONB settings doc (`user_settings`, keyed by userId), each shaped
  `{ source, model }`:
  1. `connection` — the active connection
  2. `connectionProfiles[].connection` — saved named connections the user
     switches between
  3. `taskBindings{}` — per-user task→model bindings (which model runs which
     internal task, e.g. character-creation helpers)
  4. `favoriteModels[]` — pinned favourites in the picker
  5. `recentModels[]` — recency list in the picker

  A migration that rewrites only #1 leaves stale pins that resurface the moment
  someone switches profiles or re-picks a favourite.

- **Writes must go through an advisory-locked read-modify-write** (`mutateDoc`),
  never a naive read-then-write, because the app runs multiple replicas.

- **You cannot force the move by disabling the old model.** There is no graceful
  reroute: a model with no catalog price hits the wallet reserve gate, which
  returns `{ ok: false, reason: "unpriced_model" }` *before any backend attempt*.
  Every user pinned to a disabled model would get a hard "can't send message",
  not a fallback to the default.

- **Revenue:** both models run at the same 3× margin, so unit margin *percentage*
  is unchanged — but absolute gross profit per token roughly halves for anyone
  who moves. Whether that's good depends on whether cheaper tokens drive enough
  extra usage/retention to compensate. I don't have elasticity data.

- **A caveat on the new default:** 0813's serving hosts are bimodal — the two
  preferred hosts are cheap, the other thirteen cost ~2× more. We keep provider
  fallbacks ON (a default model must stay up), so during an outage of both
  preferred hosts a turn earns ~1.38× margin instead of 3× — still profitable,
  but below our 2× warn band. This is documented and monitored by a daily
  realized-margin sweep.

- The catalog lives in Postgres as a singleton JSONB doc, seeded from a
  sops-encrypted YAML per environment, and is editable by an admin UI without a
  redeploy.

## Options I've considered so far

Evaluate these, and add any I've missed:

- **A. Do nothing.** 0813 sits directly above 0423 in the picker at half the
  price; let users move on their own.
- **B. One-off data migration** rewriting all five ref sites from `char-deep` to
  `char-deep-0813`, with a dry-run mode.
- **C. In-app nudge** — a banner or one-tap "switch to the newer, cheaper build"
  offer, so the change is user-consented rather than silent.
- **D. Disable the old model.** Believed bad — see the `unpriced_model`
  constraint above; include it only to confirm or refute my reasoning.
- **E. A "superseded model" redirect** — an alias in the catalog so a pin to a
  retired id transparently resolves to its successor, solving this class of
  problem permanently rather than one migration at a time.

## What I want from you

1. Explain the problem in your own words, including the trade-off you think is
   actually at stake (I may have framed it too narrowly as an engineering issue).
2. Give me recommendations across the options — what each costs, what it risks,
   and what would make me pick one over another.
3. **Name the single best option and defend it.** If your answer is "it depends",
   say what it depends on and what I'd need to measure to decide.
4. Flag anything about consent, pricing ethics, or user trust that I should be
   thinking about and haven't raised.
