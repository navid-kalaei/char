# Visual-testing program — decisions

The user's answers to the questions the visual-testing program raises. Every session reads this file first.

- It **overrides** any "ask the user" or "only if the user asks" in `visual-testing-prompts.md`.
- A session that hits a question not covered here makes one of two moves:
  - It decides a sensible default and records it under "Assumptions" in its Session log entry.
  - If the question is genuinely the user's to decide (see D12), it stops and reports the question as blocked.
- The user answers blocked questions at the bottom of this file.

Decided 2026-09-27.

## Standing decisions

- **D1 · Branch.** All program work happens on the branch `visual-regression`, never on `main`.

- **D2 · Commits.** Each session is authorised to commit its own work at the end.
  - Use the git-committer agent (small atomic Conventional Commits).
  - The tracker tick and the Session log entry are part of the commit.
  - Never amend or rewrite commits from earlier sessions.

- **D3 · Pushing.** Pushing is **not** authorised: no `git push`, no PR, no workflow dispatch.
  - Session 9b defines the CI job, validates it as far as it can locally, and reports it as "defined, untested".
  - The user pushes later. To authorise it, change this line to "authorised for the `visual-regression` branch only".

- **D4 · Display clock (session 3b).** The recommended `CHAR_FAKE_NOW` design is **approved**.
  - It moves display reads only, is non-production only, default off, and rejected by `check-env` in prod env files.
  - The pinned display instant is `2026-09-15T12:00:00Z`.
  - The fallback (a pinned epoch plus masks) is used only if the seam proves unsafe during implementation. Record why if it is.

- **D5 · Fifth viewport (session 4b).** **Add it:** `laptop` at 1180×820, `hasTouch: true`, `isMobile: false`.
  - It samples the lg-but-not-xl band, where the chat character sheet sits in a slot instead of reflowing, and where side panels overlay.
  - It applies to the full matrix.

- **D6 · Money.**
  - Real provider spend happens only in session 6b, with a hard cap of $5.
  - Stripe runs in test mode only, with up to $100 of test-mode top-ups per session.
  - Never live keys, never a raw card number.
  - The persistent fixture accounts are never spent from or topped up.

- **D7 · Product code that may change.**
  - **Allowed:**
    - test seams: the display clock, the fake-image shape, the dev-indicator gate, the hydration marker, `data-visual` attributes;
    - deterministic sampling where a render uses randomness;
    - fixes to seed and fixture code;
    - layout and CSS fixes in the fix rounds.
  - **Needs escalation:**
    - anything that changes what a real user sees or can do (copy, features, flows, pricing, limits);
    - auth, billing or moderation logic;
    - deleting a feature.

- **D8 · Crawl browser state.** The canonical localStorage is **empty**, i.e. first-visit UI. Every context carries `char_consent=1`. Flows set any other flag explicitly.

- **D9 · Fix rounds (session 7).**
  - The batch size is 5 findings per round, with at most 12 rounds (raised from 8 on 2026-09-29, see the answers under `### 7`).
  - Cosmetic findings are optional.
  - "won't fix — <reason>" is allowed for by-design or wrong findings.

- **D10 · Masks.** Follow the §5 proof bar in `visual-regression.md`. The session decides; no escalation is needed.

- **D11 · Infrastructure a session may use or create.**
  - `colima start`, and `docker pull` of the pinned Playwright image.
  - A local database `char_visual` on the existing local Postgres container.
  - Ports in the 3200–3299 range.
  - `stripe listen` and `stripe trigger` with the test key from `.env.local`.
  - Installing `@playwright/test`, pinned exact, as a devDependency.
  - Never stop or modify the user's running `next dev`, the dev database's other data, Langfuse, or any other project's containers.
  - Stop every server you start.

- **D12 · What escalates** (the only reasons to return "blocked"):
  - scope changes;
  - money beyond D6;
  - security posture;
  - user-visible product behaviour beyond D7;
  - anything outward-facing: pushing, emails to real people, external services beyond Stripe test mode;
  - a destructive action outside this program's own files, database or branch.
  Everything else gets a default plus an assumption.

- **D13 · CI details (session 9b).**
  - A new `ubuntu-latest` job: nightly, plus PRs that touch `src/app`, `src/components` or `src/app/globals.css` (path filter). Never the self-hosted runner.
  - No new repository secrets. For image storage in CI, prefer a local or filesystem fake. If a secret is unavoidable, escalate.

- **D14 · Baselines in git.** Store them as plain PNGs. Propose Git LFS only if the baselines add more than 200 MB to the repo.

- **D15 · Screenshot tolerance.** The session measures the noise and sets the tolerance; no escalation is needed.

- **D16 · Plan reviews.** When the orchestrator runs a plan-mode session, a separate reviewer session approves the plan.
  - The reviewer may answer questions that fall inside the prompt's scope and these decisions.
  - It escalates only D12 questions.

- **D17 · Session 9a runs on an x86 Linux server (owner decision, 2026-09-30).**
  - The first 9a execution hit the orchestrator's 8 h timeout on the 16 GB Mac and never committed. Its gate work, everything except the baselines, is committed as a WIP commit: resume from it. Don't re-plan it from scratch.
  - Scope: the **full gate**, every crawl row and flow at all five viewports. The arm64 baselines generated on the Mac were discarded on purpose: regenerate every baseline on this x86_64 host, so they match an x86 CI runner.
  - The host has 16 vCPUs and 30 GB of RAM, with native Docker (no Colima). Use `--workers` above 1 and measure where it stops helping (2, 3, 4…). Stop raising it if memory or flakes rise.
  - **Benchmark it (owner request).** Record in §6/§7 and the Session log:
    - wall time and warm-up time per gate run, at each worker count tried;
    - captures per minute;
    - peak memory of the visual `next-server` and of the browser container;
    - the flake count per run.
  - `next.config.mjs` now turns Turbopack's filesystem cache off for the visual server (`turbopackFileSystemCacheForDev: false`). Writing that cache stalled requests for up to 85 s, which is what hung the Mac's warm-ups. Say whether the stalls are gone.
  - Known open flakes from the Mac runs (fix their waits, don't mask the pages):
    - `community` overlay and character page (the `/og/c/…` request never settles);
    - `ideas-creator` funded (the `?watch=1` poller);
    - `auth-onboarding` onboarding-dob.

## Answers to escalated questions

When the orchestrator stops with a blocked session, it prints the questions. Answer them under a heading with that session's id, e.g. `### 4b`, then start the orchestrator again. It resumes the same session with your answer.

<!-- answers go below this line -->

### 7

Answered 2026-09-29.

1. **S10 · admin below lg:** No. Admin is supported on desktop and tablet only. Close the phone-only rows (VT-070, VT-080, VT-081, VT-082, VT-083 at phone widths) as "won't fix: admin is desktop/tablet by design". VT-072's tablet overlap is still owed, so fix it.
2. **VT-118:** List sessions through our own `withUser` route, scoped by `userId`. Leave `session.freshAge` unchanged, so revoking a session and other sensitive actions still need a fresh session. Add a cross-user isolation test, and run `test:route-guard` and `test:2fa`.
3. **VT-100:** Show the user's own words, never the composed provider prompt. The composed prompt stays server-only. "Reuse this prompt" pastes the user's words.
4. **D7 approvals:** VT-073, VT-074, VT-077, VT-079 and VT-119 are all approved as bug fixes. VT-119: the Discover "Trending now" shelf is meant to appear once its query works. Run `db:explain` on the fixed query (rule 14).
5. **Round cap:** Raise it. Keep fixing in session 7 until no broken or degraded findings remain; the orchestrator runs with `--max-fix-rounds 12`. Move VT-099 (collapsed header, a scrolled state) to session 8's flow specs, and mark it "moved to 8" in the triage doc.
