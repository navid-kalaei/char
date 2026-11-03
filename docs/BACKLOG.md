# Backlog — the ONE entry point for open work

Status: **verified against the code 2026-08-22** (every item below was checked
against `src/`, `scripts/`, `package.json`, and git history — not just the docs).
This is an **index**: each line links to the doc that owns the detail; the detail
lives THERE. When an item ships, tick it here and update the owning doc; when a
whole owning doc empties, archive it (`docs/archive/`).

Companion lists that stay separate on purpose:
- [`operations/operator-backlog.md`](operations/operator-backlog.md) — **manual owner
  tasks outside the repo** (dashboard clicks, registrations, habits). Nothing there
  ships by deploying code.
- [`roadmap/roadmap.md`](roadmap/roadmap.md) — product **prioritization** (what to
  build next and why). This file only mirrors its still-open items.

---

## The matrix — priority × effort × side

Priority: **P0** = launch blocker · **P1** = money/security before real traffic ·
**P2** = hardening, do opportunistically · **P3** = growth/polish, sequence freely.
Effort: **S** ≤ 1 day · **M** = days · **L** = 1–2 weeks · **XL** = multi-week program.
Detail for every row is in the sections below (same order).

| # | Item | Priority | Effort | Side |
| --- | --- | --- | --- | --- |
| 1 | ~~CSAM screening on upload paths~~ ✅ eng 2026-10-08 — owner half open | P0 | L | Engineering → Owner |
| 2 | Card-import moderation skips managed users | P0 | S | Engineering |
| 3 | Production bring-up gates | P0 | M | Ops |
| 4 | Stripe webhook event subscriptions | P0 | S | Ops |
| 5 | Persona-avatar upload hardening (re-encode, rate-limit, auth posture) | P1 | S | Engineering |
| 6 | SSRF migration to `request-filtering-agent` | P1 | S | Engineering |
| 7 | Image-COGS price feed | P1 | M | Engineering |
| 8 | Real-provider billing ship gate re-run + Tier-2/3 test stragglers | P1 | M | Engineering |
| 9 | ~~Staging redeploy~~ — done 2026-08-24 | P1 | S | Ops |
| 10 | Testing gaps: Playwright, heavy components, USER-FLOWS, nightly seeds, k6 | P2 | L | Engineering |
| 11 | Prompt-management residue (R17 boot check, 5 unbuilt tasks, E1–E8) | P2 | M | Engineering |
| 12 | Provider-pin defects + host-selection guard gaps (2026-09-06 audit) | P2 | S–M | Engineering |
| 13 | Billing observability polish (O4 labels, C6, C9, C11, O3, C8) | P2 | M | Engineering |
| 14 | Image pipeline §3.4 job table (act on §4 triggers only) | P2 | M | Engineering |
| 15 | Small stragglers (`replyTo`, `pruneEntityViews`, version-avatar stream, `.json() as`, URL items 6+8) | P2 | S | Engineering |
| 16 | Dependency upgrades phase 2 (transformers, sharp, lucide, js-yaml, TS 6) | P2 | M | Engineering |
| 17 | Subscription tiers (P6) | P3 | XL | Product |
| 18 | In-chat scene images + per-message illustration (GEN-1 surfaces 2–3) | P3 | L | Product |
| 19 | Group chats / narrator mode (P8) | P3 | XL | Product |
| 20 | Privacy Pack / incognito (P7) | P3 | L | Product |
| 21 | Owner decisions: publish-anonymously, "replied" notification | P3 | S | Product |
| 22 | Character UX finishers: library search, PNG card export, named revisions | P3 | M | Product |
| 23 | SillyTavern parity tail (impersonate, WI recursion, macros, …) | P3 | XL | Product |
| 24 | Small-wins menu (blurbs, reaper, prompt caching, directory, blog, …) | P3 | S–M each | Product |
| 25 | Operator habits + legal (refund rule, self-crawl, DMCA agent, ToS) | ongoing | — | Ops |
| 26 | ~~Discover character overlay: dialogs hidden under it, Escape/links leak, ✕ collision (2026-09-14 audit)~~ — done 2026-09-15 | P2 | S–M | Engineering |
| 27 | ~~Public pages open at the previous page's scroll position after a soft navigation~~ — done 2026-09-15 | P2 | S | Engineering |
| 28 | Search boxes with no match: memory drawer shows nothing, list pages lack a create action (2026-10-11 audit) | P2 | S–M | Engineering → Product |

---

## 1. Launch blockers

- [x] **CSAM screening on the UPLOAD paths** — ✅ engineering half shipped
      2026-10-08 (`e49eef327`, series `48c1e4a36`…`e5e318916`): every upload is
      hash-checked after the re-encode (`src/lib/images/csam-screen.ts`), a match
      is sealed in `upload_quarantine` + reported, fail-closed on outage and
      misconfig. **Tested against the fake provider only — not live-fired.** The
      owner half (PhotoDNA key, Cloudflare tool, NCMEC ESP) is open in
      [`operations/operator-backlog.md`](operations/operator-backlog.md) → CSAM
      upload screen. Original item: the LLM `image_screen` covers
      *generated* bytes only; persona-avatar uploads and imported cards get size
      + magic-byte checks, no content screen. Hash-match/classifier + quarantine
      flow: [`roadmap/image-storage-and-moderation.md`](roadmap/image-storage-and-moderation.md) §P0.
      The Cloudflare CSAM-scanning zone toggle is an operator item
      ([`operations/deployment.md`](operations/deployment.md) §CSAM).
- [ ] **Card-import moderation runs on the user's own connection, skipping
      managed users** (`src/lib/characters/card-moderation.ts`) — ranked the top
      real code gap in [`operations/billing-open-gaps.md`](operations/billing-open-gaps.md) §S1.
- [ ] **Production bring-up gates** — prod env is real (`char.chat`, live
      Stripe) since before 2026-10-08; R2 and the other missing keys are the
      O1 owner list in [`operations/operator-backlog.md`](operations/operator-backlog.md),
      proven live by `check:r2` / `check:nowpayments`.
      `char-screen` + Novita creds + geo-block + CDN purge config unexercised.
      List: [`roadmap/community/slice-3a-followups.md`](roadmap/community/slice-3a-followups.md) §3,
      procedure: [`operations/environment-replay-book.md`](operations/environment-replay-book.md).
- [ ] **Stripe webhook event subscriptions** (operator clicks, ~10 min) —
      `payment_intent.*`, `radar.early_fraud_warning.created`, and the
      async-session trio. Handlers shipped and are dead code until clicked;
      without the first, every in-sheet top-up is **paid but never credited**.
      [`operations/operator-backlog.md`](operations/operator-backlog.md) §Stripe.

## 2. Engineering backlog (code)

- [ ] **Vector memory: deploy the fix to prod** — fixed and verified on staging 2026-10-30;
      prod still runs its July image, so recall is still dead there.
      [`operations/vector-memory-missing-onnx-2026-10-30.md`](operations/vector-memory-missing-onnx-2026-10-30.md)
- [x] **`char-rp` long chats fail with `context_overflow`** — FIXED 2026-11-02: OpenRouter
      rejects on its own token estimate (~5% over the exact count); the budget now keeps 6% of
      the input room free (`PROVIDER_ESTIMATE_HEADROOM`). Not caused by recall.
      [`operations/vector-memory-missing-onnx-2026-10-30.md`](operations/vector-memory-missing-onnx-2026-10-30.md)
- [ ] **SSRF resolve-then-pin (rebinding TOCTOU)** — 0 of 5 steps done; the
      rebinding TOCTOU in `src/lib/ssrf.ts` is still live on import-by-URL AND the
      BYOK base-URL fetches (scope widened + undici-dispatcher path preferred, 2026-10-07 addendum).
      [`roadmap/engineering/ssrf-request-filtering-agent-migration.md`](roadmap/engineering/ssrf-request-filtering-agent-migration.md)
- [ ] **Dependency upgrades phase 2** — 0 of 5 bumps landed (transformers, sharp,
      lucide, js-yaml, TS 6); §2.5's toolchain-compat claim predates Next 16, re-check first.
      [`roadmap/engineering/dependency-upgrades-phase-2.md`](roadmap/engineering/dependency-upgrades-phase-2.md)
- [ ] **Testing gaps** — no Playwright E2E, no k6 load tests, no `docs/USER-FLOWS.md`,
      the five heavy components (`ChatPanel`, `EditCharacterForm`, `ModelPickerDialog`,
      `DiscoverBrowser`, `AuthForm`) untested, plus ~8 Tier-2/3 billing stragglers
      (lazy TTL-sweep firing, reconcile `limit`/mid-loop-error, rate-limit
      boundaries/fail-open, ledger pagination clamps, `failStatus`/`noUsage` fake
      knobs) and a nightly random-seed invariants re-run.
      [`roadmap/engineering/testing-strategy.md`](roadmap/engineering/testing-strategy.md)
- [ ] **Image pipeline §3.4** — job table + worker + client polling (deliberately
      deferred; act on the §4 triggers).
      [`roadmap/engineering/image-pipeline-concurrency-and-memory.md`](roadmap/engineering/image-pipeline-concurrency-and-memory.md)
- [ ] **Prompt-management residue** — R17's boot-time incompatible-active-template
      check; 5 never-built catalog tasks (generate persona, suggest tags,
      impersonate, responder picker, chat title); gate T8 (judge-refusal story for
      18+ evals); expansions E1–E8 (evals, A/B, playground, all-call observability,
      streaming `ttft`, quotas, variant UI).
      [`archive/prompt-management/prompt-management-requirements.md`](archive/prompt-management/prompt-management-requirements.md)
- [ ] **URL-redesign leftovers** — item 6 (Stripe sandbox one-tap saved-card 402)
      and item 8 (URL guard covers `src/` only, `scripts/` can spell a dead path).
      [`architecture/url-redesign-backlog.md`](architecture/url-redesign-backlog.md)
- [ ] **`sendEmail` gains `replyTo`** — the one code half inside the operator
      backlog (reply-able receipts).
      [`operations/operator-backlog.md`](operations/operator-backlog.md)
- [ ] **Small hardening stragglers** — ~~persona-avatar upload: re-encode bytes
      (strip EXIF/polyglots)~~ (DONE 2026-10-07: every multipart image upload —
      persona avatar, character create/edit, cast card — is decoded and
      re-encoded by `readValidatedImage`; the card sanitizer shares the
      re-encode; same day: every upload route is per-user + per-IP rate-limited
      on the `image_upload` bucket) + confirm the
      any-logged-in-user avatar-route posture
      ([`roadmap/image-storage-and-moderation.md`](roadmap/image-storage-and-moderation.md) §P1/§P3);
      persona version-avatar route buffers whole blobs; `pruneEntityViews` is
      written but never scheduled
      ([`roadmap/community/slice-3a-followups.md`](roadmap/community/slice-3a-followups.md) §5,
      [`roadmap/community/plan.md`](./archive/community/plan.md) §6a);
      one client `.json() as` cast left (`src/components/memory-backfill-panel.tsx`).
- [x] **Discover character overlay (2026-09-14 audit)** — ✅ shipped 2026-09-15 in six
      sessions ([execution log](roadmap/engineering/discover-character-overlay-execution-sessions.md);
      Session 6 triaged the leftovers and re-verified §4). Was: three root causes
      (nested `Modal`s portal to `body` at `z-50` under the `z-60` route overlay;
      every Escape listener fires so one Escape closes the sheet AND the dialog;
      tag/creator/gallery/story links soft-navigate BEHIND the still-mounted
      `@modal` slot) plus F6–F18 (✕ overlaps the header, sort links stack history,
      unlabelled "+" and Remix icon, fixed bar overhangs the panel, mobile
      autofocus, no `loading.tsx`, missing `ph-no-capture`).
      [`roadmap/engineering/discover-character-overlay-audit.md`](roadmap/engineering/discover-character-overlay-audit.md)
- [x] **Public pages keep the previous page's scroll after a soft navigation** — ✅ fixed 2026-09-15
      (`AppThemeShell` renders a zero-height `[data-scroll-anchor]` box before its
      `display: contents` wrapper; guard `src/components/app-theme-shell.test.tsx`) —
      found in overlay Session 2 (2026-09-15): `/c/…` scrolled to 300 → tag chip →
      `/t/…` opened at 284 (the old `scrollY`, clamped); same from the Discover
      sheet. Next's scroll-to-top (`InnerScrollAndFocusHandlerOld`,
      `next/dist/client/components/layout-router.js`) starts from the new page
      segment's first DOM node and skips zero-rect nodes; on every `PublicShell`
      page that node is `AppThemeShell`'s `display: contents` wrapper with no
      sibling after it, so no segment scrolls. (app) pages mount the shell in a
      layout and are unaffected.
      [`roadmap/engineering/discover-character-overlay-execution-sessions.md`](roadmap/engineering/discover-character-overlay-execution-sessions.md) (Session 2 leftovers)
- [ ] **Search boxes with no match (2026-10-11 audit)** — S1 confirmed bug: the
      chat Memory drawer's search shows no "no match" message (empty sections
      return `null`) while the Scene card and lore footer, which it doesn't
      filter, stay on screen. S2: seven list surfaces show "no match" but no
      create action (owner decides which should get one). S3: `/s` only searches
      on Enter. S4: `/studio` page doesn't follow the finder query. The `/studio`
      finder is the pattern to copy.
      [`roadmap/engineering/search-no-match-audit-2026-10-11.md`](roadmap/engineering/search-no-match-audit-2026-10-11.md)

## 3. Billing / margin follow-ups

- [ ] **Doc-vs-code regressions from the 2026-08-17 margin simplification** — the
      auto-breaker, `margin-watch.ts`, `provider_price_history`, and the
      promo-funded revenue split were *deleted by design*; several "CLOSED" claims
      in the two docs below now describe removed code. Both docs carry a
      correction banner; the still-real items are: image-COGS price feed (P1),
      refunds not netted from revenue (C6), fee-aware `MARGIN_WARN` (C9, blocked
      on top-up data), per-tier build pricing (C11), platform-paid `screen` rows
      unlabeled in the usage table (O4), spend-guard blind spot for direct
      `generateText` imports (O3), stale `exec -T app` in deployment.md (C8),
      re-run of the real-provider ship gate (B2).
      [`operations/margin-integrity-remaining-work.md`](operations/margin-integrity-remaining-work.md) ·
      [`operations/billing-open-gaps.md`](operations/billing-open-gaps.md)
- [x] **Staging drift** — staging was deployed 2026-08-18 and fell ~106 commits
      behind `main`; redeployed 2026-08-24 (staging = `main` @ `73ec3ec6c`).
      Surfaced a live bug while redeploying: `scripts/stripe-preflight.mjs` was
      missing the `readFileSync` import dropped by `2155a52fb` (2026-08-22),
      crashing the deploy's Stripe preflight step outright — fixed in
      `73ec3ec6c`. Worth a beat: this is the SECOND time staging has drifted
      ~100+ commits before a redeploy caught a real regression; consider
      whether the auto-deploy-on-push-to-staging pointer needs a cadence habit
      (see `operations/operator-backlog.md`) rather than relying on someone
      noticing.
- [x] **Provider-pin defects found by the 2026-09-06 host audit** — CLOSED the same
      day by the self-adjusting-providers program: the routing policy replaced the
      hand pins (dead pins gone, `ignore` lists for short-context hosts),
      `check:catalog` now ERRORs on a dead closed pin / < 2 eligible hosts per
      request shape and WARNs on `max_completion_tokens` below the reply ceiling
      and on a stale-low estimate, and the nightly host-health sweep quarantines
      outlier hosts (`provider-selection.md` §4b, §10); the estimate tracks the
      market nightly (§5); the rollout flags were deleted at the same day's
      cutover (Phase 5). Kept for the record: the first run
      of `npm run provider:survey` over the whole catalog against the new
      [`operations/provider-selection.md`](operations/provider-selection.md)
      gates. None is a launch blocker; all are real:
      - **Dead pins.** `char-glm` pins `sail-research` and `char-mimo` pins
        `parasail`; neither is an endpoint of its model, so OpenRouter drops the
        name silently. `char-mimo` is thereby `allowFallbacks: false` with ONE
        reachable host — an outage there is a total outage of that model.
      - **`char-mimo-pro` primary is at 66.9% 30-minute uptime** (`gmicloud/bf16`)
        and all three pinned hosts sit at 3.2–5.7 s p50 latency.
      - **Seven pinned hosts do not support `stop`** (`digitalocean`,
        `siliconflow`, `gmicloud`, `atlas-cloud`, `aion-labs`) across
        `char-flash`, `char-flash-0731`, `char-v32`, `char-minimax`,
        `char-mimo-pro`, `char-aion3`, `char-aion3-mini` — every chat turn sends
        stop strings, so `cleanResponse` is the only defence on those turns.
      - **Guard gaps the audit exposed**, each described in
        `provider-selection.md` §7: nothing validates that a pinned host EXISTS;
        nothing checks `max_completion_tokens` (Mancer serves `char-magnum` at
        4,096); nothing reads `pricing.overrides`, so a host that prices by UTC
        hour (DeepSeek: $0.66 ↔ $1.32/M) is costed off whichever slot the check
        happened to run in; and `servingHosts()` in `check-catalog.mjs` matches
        `order` on the bare slug only, so a quantized tag plus
        `allowFallbacks: false` silently degrades the context-window ceiling to
        the model-level MAX.
- [ ] **Thin-margin warnings from the 2026-08-24 staging deploy** — the
      catalog margin-band check (`scripts/check-catalog.mjs`, doesn't fail the
      build, just warns) flagged two models under the 2× house warn band, worth
      a look though neither is a launch blocker (still profitable; the band
      catches price CREEP, not a single jump):
      - `char-screen` on `qwen/qwen2.5-vl-72b-instruct` (OpenRouter in $0.80/M,
        out $1/M → 1.00×, break-even) — checked: this is the SAME already-open
        gap as
        [`operations/char-screen-margin-2026-08-17.md`](operations/char-screen-margin-2026-08-17.md)
        (identical numbers), still awaiting the operator repricing decision
        recorded there — not a new incident, just a reminder it's still live.
      - `char-concept` on `z-ai/glm-5.2` (declared cost in $0.77/M, out
        $2.56/M → 1.95×) — the numbers differ from the glm-5.2 incident in
        [`operations/price-drift.md`](operations/price-drift.md) (in $1.19/M,
        out $3.74/M there), so either the catalog was repriced since or this is
        a different task binding on the same backend model. Needs a fresh
        look: confirm current OpenRouter pricing for glm-5.2 against the
        catalog entry, and check whether `price-drift.md`'s open item ("decide
        whether glm-5.2 is still the right pin for `creator_deal`") already
        covers this or is a separate task.

## 4. Product roadmap (open items mirrored from `roadmap/roadmap.md`)

- [ ] **Subscription tiers (P6)** — no tier/entitlement code exists at all; also
      gates the character-history depth caps in
      [`roadmap/character-editing-and-revisions.md`](roadmap/character-editing-and-revisions.md).
      Design refs: [`roadmap/monetization/`](roadmap/monetization/) (reference, not backlog).
- [ ] **Privacy Pack / incognito (P7)** — also the planned 2FA-required cohort
      (`architecture/auth.md` §11).
- [ ] **Group chats / narrator mode (P8)** — `talkativeness` is stored but nothing
      consumes it.
- [ ] **In-chat scene images + per-message illustration (GEN-1 surfaces 2–3)** —
      surface 1 (portraits) shipped as `/studio`.
- [ ] **Character library search** (old #8) and **PNG v3 card export** (old #12 —
      export machinery exists only on the import side).
- [ ] **Named revisions (Phase 2)** — user-titled snapshots, restore semantics,
      publish-a-chosen-revision.
      [`roadmap/character-editing-and-revisions.md`](roadmap/character-editing-and-revisions.md) §10
- [ ] **"Publish anonymously" toggle for personas** — open owner decision
      ([`roadmap/community/slice-3a-followups.md`](roadmap/community/slice-3a-followups.md) §4);
      likewise the "replied" notification kind
      ([`roadmap/community/plan.md`](./archive/community/plan.md) §6b).
- [ ] **Small wins list** — publish-time chat blurbs, clone/draft reaper, provider
      prompt caching, auto-moderation on report, user directory, blog,
      guidelines page, Telegram, mobile sweep, share-button cross-browser pass.
      [`roadmap/roadmap.md`](roadmap/roadmap.md)
- [ ] **SillyTavern parity gaps** — Impersonate (P3b), lorebook recursion (P4),
      timed effects + inclusion groups (P5), macro engine (P6), structured example
      dialogue (P7), plus the long feature-gap checklist.
      [`roadmap/sillytavern-parity/st-parity-plan.md`](roadmap/sillytavern-parity/st-parity-plan.md) ·
      [`roadmap/sillytavern-parity/st-feature-gaps.md`](roadmap/sillytavern-parity/st-feature-gaps.md)

---

## Recently closed & archived (2026-08-22 audit)

Verified fully done and moved to `docs/archive/`:
- the whole **prompt-management program** (5 docs → `archive/prompt-management/`)
- **wallet reconciliation + zod tightening** (→ `archive/code-quality/priority-4-…`)
- **code-quality Wave 6** (2 of 3 items; residue is in §2 above → `archive/code-quality/wave-6.md`)
- **creator avatar prompts** (→ `archive/feature-plans/`)

Verified done but their docs stay live as reference: the community slice ledger
(slices 0–8), the studio slice ledger (1–7), the URL redesign (items 3/4/5/7/9),
and the four "awaiting sign-off" character-editing decisions (all shipped).
