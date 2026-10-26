# Analytics consent + privacy page — execution prompts (2026-10-22)

Outcome of the 2026-10-22 analytics discussion. Decisions already made — do not
re-litigate them:

- **No GA4.** Search terms come from Google Search Console; on-site behaviour
  comes from PostHog. GA4 would duplicate PostHog and add a second tracker.
- **PostHog is opt-in.** Char is 18+: autocapture records which characters/tags
  a visitor clicks, which can reveal sexual preferences (GDPR special-category
  data → explicit consent). EU/UK and Québec (Law 25) require opt-in anyway;
  US/rest-of-Canada are covered by the same single prompt.
- **One prompt, not two:** the analytics choice lives inside the existing 18+
  `ConsentGate` modal.
- **Skipped on purpose:** GA4, Google Consent Mode, CSP changes, server-side
  consent records, a Settings → Privacy toggle, cleanup of old `ph_*` cookies
  (production never ran PostHog, so none exist there).

Order: **0 (human)** → **Prompt 1** → **Prompt 2**. Prompt 2 must not run before
Prompt 1 is merged and deployed.

---

## 0. Human checklist — Google Search Console (no code)

1. search.google.com/search-console → Add property → **Domain** → copy the TXT
   record → add it in Cloudflare DNS → Verify.
2. Sitemaps → submit `https://<domain>/sitemap.xml` (`src/app/sitemap.ts`
   already generates it).
3. After 2–3 days: Performance → **Queries** = the Google search terms that
   bring people in. Free, no consent needed (nothing runs on our site).

---

## Prompt 1 — privacy page + analytics consent + consent-gated PostHog

**Run with:** `/feature` (the project's definition-of-done skill). Start in plan
mode (Shift+Tab) so the plan is approved before code is written. Paste
everything inside the fence.

```text
Implement opt-in analytics consent and a /privacy page for Char. Follow
docs/feature-playbook.md (the /feature definition of done) and CLAUDE.md. Plan
first and get my approval before writing code.

## Current state (verified 2026-10-22 — re-verify before relying on it)

- PostHog is initialised unconditionally in src/components/posthog-provider.tsx
  (posthog.init at ~line 43, default persistence = "localStorage+cookie", so it
  writes a ph_<key>_posthog cookie on first load). Session replay starts by
  sample roll (~line 77, REPLAY_SAMPLE_RATE from
  src/lib/analytics/analytics-client.ts, default 0.1) and is force-started by
  track() for REPLAY_TRIGGER_EVENTS (analytics-client.ts ~line 46).
  IdentityTracker identifies by opaque userId; logout calls posthog.reset().
- Production has NO PostHog key (analytics is off in prod). Staging has it with
  NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE=1. .env.local has a key (dev).
- The 18+ modal is src/components/consent-gate.tsx, mounted in
  src/app/layout.tsx. The root layout reads CONSENT_COOKIE ("char_consent",
  declared in src/lib/auth/consent.ts) and server-renders the modal open when
  it is absent. char_consent is a SESSION cookie (no max-age) set client-side
  at consent-gate.tsx ~line 64, so the modal reappears every browser session.
  EXEMPT_PATHS in consent-gate.tsx lists pages readable before consenting
  (/terms, the 18+ exit page).
- /terms is the model for a public static page: listed in src/proxy.ts
  PUBLIC_PATHS (~line 43), src/app/sitemap.ts staticPaths (~line 39),
  tests/visual/crawl.urls.ts (~line 119), and linked in
  src/components/app-footer.tsx in TWO places: FooterLegalLine (~line 124,
  the micro-row full-height surfaces reuse) and the full footer (~line 311).
  AppFooter is mounted once in the root layout.
- There is no privacy policy page anywhere.

## What to build

1. /privacy page (public, static, same shape as /terms):
   - <Page> + <PageTitle> (CLAUDE.md hygiene rule 19). Real characters, no
     named HTML entities in JSX (rule 16).
   - Wire it exactly like /terms: proxy PUBLIC_PATHS (with a comment),
     sitemap, ConsentGate EXEMPT_PATHS, visual-crawl row, and a "Privacy" link
     next to "Terms" in BOTH footer locations.
   - Content: DRAFT the policy by INVENTORYING THE CODE, not from memory —
     grep the repo for every third party that receives user data (LLM/inference
     providers incl. OpenRouter and any others in the catalog, image providers,
     Stripe, NOWPayments, Cloudflare R2, Sentry/GlitchTip, PostHog (US host,
     opt-in, masked replay), Discord login, the email provider, Langfuse if it
     receives prod data). Cover: what we collect, why, the cookie table
     (necessary: char.session_* from Better Auth, char_consent, char_analytics;
     analytics: ph_* only after opt-in), processors, international transfer
     (US), retention, user rights (EU/UK GDPR, California, Canada/PIPEDA +
     Québec Law 25) and how to exercise them (account deletion and chat export
     already exist — link them), contact address, "Last updated" date. Leave a
     source comment at the top of the page file: DRAFT — pending owner/legal
     review. Put the cookie names in the page from the single-source constants
     where practical, never re-typed (hygiene rule 3).

2. Analytics consent inside the 18+ modal:
   - New cookie char_analytics = "granted" | "denied", max-age 180 days,
     path=/, samesite=lax, secure on HTTPS. Declare the name and values in
     src/lib/auth/consent.ts beside CONSENT_COOKIE (NOT in the "use client"
     file — see the comment there). Parse its value as a closed union, never
     trust raw strings.
   - The modal opens when char_consent is absent OR char_analytics is absent.
     When char_analytics is absent it shows two buttons, both of which accept
     the 18+ terms and enter: "Enter — accept analytics" and "Enter — essential
     only". They MUST be visually equal (same variant, size, prominence) — no
     dark pattern, nothing pre-selected. Above them, one or two lines: names
     PostHog, says it records how the site is used (pages and characters
     viewed, clicks) and masked session recordings, links /privacy. When
     char_analytics is already stored, the modal shows only today's single
     Enter button (no re-asking).
   - A "Cookie settings" control in BOTH footer locations: clears
     char_analytics and reopens the choice (router.refresh() or equivalent so
     the server-rendered gate opens). It is a button, not an alert()/confirm().
   - Dialog/z-index/Escape rules (hygiene rule 17) still hold — the modal is
     unchanged structurally.

3. PostHog follows the choice (posthog-provider.tsx + analytics-client.ts):
   - Before a "granted" choice: NO ph_* cookie, NO localStorage/sessionStorage
     PostHog keys, NO network requests to the PostHog host, NO replay. Simplest
     correct approach is to not call posthog.init at all until granted; if you
     choose memory persistence instead, prove the "no requests" claim or
     document why requests without storage are acceptable — I prefer no init.
   - On "accept" in the modal: PostHog starts in the SAME page without a
     reload (normal persistence, pageview for the current URL, identify if
     signed in, sampled replay). Pick the smallest mechanism that works (e.g. a
     tiny exported function the gate calls, or a cookie check + event) — no new
     context provider unless needed.
   - On withdrawal via Cookie settings → "essential only": opt out
     (posthog.opt_out_capturing()), stop recording, delete ph_* cookies and
     PostHog localStorage keys.
   - track()/IdentityTracker/PageviewTracker and every other posthog.* call
     site must be a no-op without consent — grep for ALL `posthog.` usages in
     src/, not just these files.
   - Any long-lived listener follows hygiene rule 12 (cleanup on unmount).

4. Docs: update docs/features/behavior-tracking.md (consent model, what runs
   before/after opt-in) and the auth.md consent-gate section if it describes
   the modal. Add a one-line pointer to this decision in docs if there is an
   analytics index.

## Tests (both paths — required)

- Unit (vitest): cookie value parsing (granted/denied/absent/garbage →
  absent); gate shows two buttons when char_analytics absent and one when
  present; both buttons set char_consent AND the right char_analytics value;
  buttons have identical variant/size classes (equal-prominence guard).
- Unit: PostHog init/capture/startSessionRecording are NOT called without
  consent, ARE called after grant, and opt-out runs on withdrawal (mock
  posthog-js).
- Browser-level check (Playwright, reuse the tests/visual harness or a small
  spec): fresh context → load / → assert no ph_* cookie and zero requests to
  the PostHog host; click "essential only" → still none after navigating two
  pages; new context → "accept analytics" → ph_* cookie exists and a PostHog
  request fires without reload; Cookie settings → essential only → ph_* cookie
  gone. Run it against a server booted on its own port with an isolated
  NEXT_DIST_DIR (never touch the running dev server or .next).
- Run and report results of: npm run typecheck, npm run lint,
  npm run test:guards, npm test, npm run test:route-guard,
  npm run test:visual (new /privacy row + modal change; update baselines only
  for intended diffs and say which).

## Verify by hand (/browse)

Boot a separate server (own port + NEXT_DIST_DIR, PostHog key from
.env.local). With /browse, in a fresh session: screenshot the modal on desktop
and phone width (buttons equal, text readable, /privacy link works BEFORE
consenting), accept → confirm PostHog network calls appear; fresh session →
essential only → confirm none; Cookie settings round-trip; /privacy renders
logged-out and in the footer on Discover and a /chats room (rail shell). Check
the browser console for errors on each path.

## Out of scope — do not build

GA4, Google Consent Mode, CSP edits, server-side consent records, a
Settings → Privacy toggle, cleanup for pre-existing ph_* cookies, enabling
PostHog in production (that is Prompt 2, after this ships).

## Report

What changed (files), every command run with pass/fail output, what was
verified in the browser (with screenshots), what is NOT verified, and the
privacy-policy sections that need owner/legal review. Never claim done without
the evidence. Do not commit unless I ask (then use the git-committer agent).
```

---

## Prompt 2 — enable PostHog in production

**Run with:** no special skill — paste into a normal session, after Prompt 1
is merged AND deployed to production. Needs from you first: a NEW PostHog
project for production (not staging's 448949) and its `phc_…` key.

```text
Enable PostHog analytics in PRODUCTION for Char. The opt-in consent from the
analytics-consent work (docs/roadmap/engineering/
analytics-consent-prompts-2026-10-22.md, Prompt 1) is already deployed —
verify that first: on the live site, a fresh browser session must show the
two-button analytics choice in the 18+ modal. If it doesn't, STOP and tell me.

Facts: Dockerfile (ARGs ~lines 46–53), docker-compose.prod.yml (~lines 93–96)
and scripts/check-env.mjs (~line 329, phc_ key format + 0..1 sample check)
already wire NEXT_PUBLIC_POSTHOG_KEY / _HOST / _AUTOCAPTURE / _REPLAY_SAMPLE.
Production's .env.production.enc has none of them today.

Steps:
1. Add to .env.production.enc with minimal diff (`sops set`, see
   docs/operations/deployment.md; never commit plaintext):
   NEXT_PUBLIC_POSTHOG_KEY=<the phc_ key I give you>
   NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
   NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE=0.1
2. npm run check:env against production — must pass.
3. Update .env.production.example / deployment.md only if they are now
   inaccurate.
4. Do NOT deploy. Production deploys are manual — tell me the exact command
   (deployment.md §0) and wait.

After I deploy, verify with /browse on the live site: fresh session →
"essential only" → no ph_* cookie, no requests to us.i.posthog.com; fresh
session → "accept analytics" → cookie + requests appear, and the event shows in
the production PostHog project's live events. Report evidence for both paths.
Commit only if I ask (git-committer agent).
```
