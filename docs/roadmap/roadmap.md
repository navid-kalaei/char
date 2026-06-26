# Roadmap

Ordered priority list for what to build next, captured 2026-06-03 after a full codebase survey
(branch `feat/discover-homepage`). Re-rank as items land.

The shape of the list: **#1–2 finish what's started, #3–5 protect what exists,
#6–9 grow retention, #10–14 scale up.**

Each priority carries ready-to-run `/goal` prompts (Claude Code v2.1.139+,
docs: https://code.claude.com/docs/en/goal). `/goal` loops turns autonomously until an
evaluator confirms the stated condition from transcript output — so every goal below names
a measurable end state, the exact check that proves it, constraints, and a turn bound.
Run goals one at a time; where a priority has multiple goals, run them in order and review
between each.

Standing constraints baked into every goal (repo footguns):
- Never run `next build` while the dev server is live (shared `.next`) — verify with `npx tsc --noEmit` + `npx next lint`.
- Never kill or restart the user's running `next dev` — reuse it.

## Priorities

### 1. Ship the Discover homepage *(in progress)*

Finish and merge `feat/discover-homepage`; it's ~2,700 LOC done and blocking everything downstream of the new IA.

```
/goal The feat/discover-homepage branch is verified clean: `npx tsc --noEmit` exits 0 and `npx next lint` reports no errors, with both command outputs shown in the transcript. Do NOT run `next build` (a dev server may be live and they share .next). Only fix issues in files already touched by this branch relative to main; do not modify unrelated code. Stop after 10 turns if not achieved.
```

```
/goal The Discover homepage at / is verified working in a real browser against the running dev server (reuse the existing `next dev` — never kill or restart it): screenshots in the transcript demonstrate (1) the hero spotlight renders with a character, (2) themed rows render with poster cards, (3) tag filter pills filter the grid, (4) a character peek dialog opens and its chat doorway navigates into a chat, and (5) the page renders sensibly at 375px mobile width. Any bug found in these five flows is fixed and re-verified with a new screenshot. Stop after 15 turns if not achieved.
```

```
/goal A pull request for feat/discover-homepage into main exists on GitHub with a descriptive title and body summarizing the Discover homepage changes, the branch is rebased on or merged with latest main with conflicts resolved, `npx tsc --noEmit` exits 0 after the rebase (shown in transcript), and `gh pr view` output in the transcript confirms the PR URL and that CI checks (if any) are passing. Do not merge the PR — leave it open for review. Stop after 10 turns if not achieved.
```

### 2. Fix lorebook→persona injection *(bug fix)*

Persona-linked lorebooks are stored but never composed into the prompt
(`src/app/(app)/personas/persona-form.tsx:58`); a silent broken promise to users.

```
/goal Lorebooks linked to the active persona are actually injected into prompt composition: the code path that assembles the chat prompt includes entries from persona-associated lorebooks (subject to the existing WI matching rules and token budget), proven in the transcript by a dry-run or prompt-inspector output showing a persona-linked lorebook entry's content present in the composed prompt when its key is triggered, and absent when no key matches. `node scripts/context-tests.mjs` passes and `npx tsc --noEmit` exits 0, both outputs shown. Do not run `next build`. Do not change the lorebook matching engine itself — only wire persona-linked books into the existing pipeline. Stop after 12 turns if not achieved.
```

### 3. Database backup story *(security/ops)*

Postgres + per-user file data have no documented backup/restore; one bad disk loses
every user's characters and chats.

```
/goal A working backup-and-restore story exists: a script (e.g. scripts/backup.sh or .mjs) produces a single timestamped archive covering both the Postgres database (pg_dump) and the per-user file data under data/, a matching restore script restores it, and docs/operations/BACKUPS.md documents how to run both plus a suggested cron schedule. Proven in the transcript by actually running a backup, restoring it into a temporary directory/scratch database, and showing a diff or row-count comparison confirming the restored data matches the original. No production data is deleted or overwritten at any point — restores go to a scratch target only. Stop after 12 turns if not achieved.
```

### 4. Self-service account settings *(customer success)*

Password change, session list, account deletion; today users have zero control after
signup, only admins do.

```
/goal A user-facing account settings surface exists (e.g. /settings/account) offering: change password (current password required), list of active sessions with a revoke action, and account deletion with a type-to-confirm step that removes the user's Better Auth records and their data/users/<id> directory. Proven in the transcript by browser screenshots against the running dev server (reuse the existing next dev) of each flow succeeding with a throwaway test account: password changed and re-login works with the new password, a session revoked, and the test account deleted with a subsequent login attempt failing. All server actions derive userId from the session (never from client input), `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`. Stop after 20 turns if not achieved.
```

### 5. Error tracking / structured logging *(ops)*

Only `console.error` + PostHog today; add Sentry-or-similar so production failures
surface before users report them.

```
/goal Server-side and client-side error tracking is wired (Sentry or an equivalent agreed in-session): unhandled API route errors and client render errors are captured with a release/environment tag, the DSN is read from env and the integration silently no-ops when unset (matching the PostHog pattern), and no secrets or chat content are attached to events. Proven in the transcript by triggering one deliberate test error on the server and one on the client against the running dev server and showing the captured event IDs or captured-event log output for both, then removing the test triggers. `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`. Stop after 15 turns if not achieved.
```

### 6. Mobile chat UX *(feature experience)*

Collapse the chat sidebar on small screens; chat is the core loop and it's tablet-first
right now.

```
/goal The chat page is usable at phone width: at 375px viewport the chat history rail/sidebar is hidden behind a toggle (hamburger or drawer), the message list and composer fill the width, opening the drawer overlays without breaking layout, and the composer stays visible with the on-screen area when typing. Proven in the transcript by browser screenshots at 375px showing (1) chat with sidebar collapsed, (2) the drawer open, (3) a message successfully sent — plus one screenshot at 1280px showing the desktop layout unchanged. Use the running dev server; never kill or restart it. `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`. Stop after 15 turns if not achieved.
```

### 7. Onboarding flow *(customer success)*

New users land on an empty library; guide them to "chat with a public character" or
"create your first" to fix first-session drop-off.

```
/goal A brand-new user gets a guided first session: after signup, a user with an empty library sees an onboarding state (not a blank grid) that offers at least two paths — start chatting with a featured public character in one click, or create their own character — and the onboarding disappears permanently once the user has at least one chat or character. Proven in the transcript by browser screenshots with a freshly created throwaway account showing (1) the onboarding state on first login, (2) one-click into a chat with a public character, and (3) the onboarding gone on returning to the library. Use the running dev server; never kill or restart it. `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`. Stop after 15 turns if not achieved.
```

### 8. Search across characters & chats *(improvement)*

No way to find anything once libraries grow beyond a screenful.

```
/goal Users can search their characters and chat history: the library page has a search input filtering characters by name/description/tags as you type, and the chats page has a search input filtering chats by character name and title. Search is scoped to the signed-in user's own data (userId from session). Proven in the transcript by browser screenshots showing (1) a library search narrowing to a matching character, (2) a non-matching query showing a friendly empty state, and (3) a chats search narrowing to a matching chat. Use the running dev server; never kill or restart it. `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`. Stop after 15 turns if not achieved.
```

### 9. Cache the public character library *(performance)*

Homepage is `force-dynamic`; even short ISR revalidation cuts ST re-reads on the
highest-traffic page.

```
/goal The public homepage character list no longer re-reads the SillyTavern data on every request: the public/discover data is served from a cache with a short revalidation window (e.g. 60–300s via ISR, unstable_cache, or an in-memory TTL cache — choose what fits the force-dynamic constraints and state the choice), while logged-in per-user data stays uncached and per-user isolation is preserved (no user's private characters can leak into the shared cache). Proven in the transcript by code references to the caching layer plus a demonstration against the running dev server that two consecutive loads within the window do not trigger a second ST read (log output or timing evidence shown). `npx tsc --noEmit` exits 0 (output shown). Do not run `next build`; never kill or restart the dev server. Stop after 12 turns if not achieved.
```

### 10. Per-user usage quotas *(security/abuse)*

Auth endpoints are rate-limited but chat/LLM calls aren't; one user can burn unlimited
tokens on a hosted deploy.

```
/goal LLM-backed endpoints enforce per-user quotas: /api/chat (and any other endpoint that triggers a model generation) is rate-limited per userId with sensible defaults configurable via env (e.g. N generations per minute and M per day), exceeding the limit returns 429 with a friendly message the chat UI surfaces to the user, and limits persist across server restarts (stored in Postgres, consistent with the existing auth rate-limit approach). Admin users are exempt or have a higher tier. Proven in the transcript by a scripted test against the running dev server showing request N succeeding and request N+1 returning 429, plus a screenshot of the chat UI showing the quota message. `npx tsc --noEmit` exits 0 (output shown). Do not run `next build`; never kill or restart the dev server. Stop after 15 turns if not achieved.
```

### 11. CI + real test suite *(quality)*

Only two ad-hoc scripts exist (`scripts/context-tests.mjs`, `scripts/recall-benchmark.mjs`);
add GitHub Actions running tsc/lint/context-tests so regressions get caught pre-merge.

```
/goal A GitHub Actions CI workflow exists at .github/workflows/ci.yml that on every push and pull request runs: `npx tsc --noEmit`, `npx next lint`, and `node scripts/context-tests.mjs`, with npm dependency caching, and the workflow is proven green in the transcript by pushing the branch and showing `gh run watch` (or `gh run view`) output with all jobs passing. CI may run `next build` (it has its own filesystem) but local verification must not. Do not add new test frameworks in this goal — wire up what exists. Stop after 10 turns if not achieved.
```

### 12. Character sharing/export *(growth)*

Public character URLs and card export turn users into your distribution channel.

```
/goal Users can share and export characters: each public character has a stable shareable URL that renders a character profile page for logged-out visitors (with a sign-up call-to-action to chat), and character owners can download their character as a v3 character card PNG from the character's menu. Private characters must never be reachable via share URLs (verified). Proven in the transcript by (1) a logged-out browser screenshot of a share URL rendering the profile, (2) a logged-out request to a private character's URL showing 404/redirect, and (3) downloading an exported card and showing it parses as a valid v2/v3 card (script output of the parsed JSON name field). Use the running dev server; never kill or restart it. `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`. Stop after 20 turns if not achieved.
```

### 13. Group chats *(feature experience)*

Multi-character rooms are a major differentiator in this product category, but expensive —
sequence after the foundations above. Large enough that it deserves a written plan first;
run the plan goal, review the doc, then run the build goal.

```
/goal A design doc exists at docs/GROUP_CHATS.md covering: data model for multi-character chats (chat file format, compatibility with existing 1:1 chats and the archive/trash registries), turn-taking strategy (who replies when, ST group-chat parity vs simpler round-robin), prompt composition per speaking character (system prompt, lorebooks, vector memory scoping), UI changes (chat room, history rail, character picker), and a phased implementation plan with phase 1 scoped to 2+ characters with manual "who replies next" selection. The doc is shown in the transcript and ends with open questions for human review. Do not write feature code in this goal. Stop after 8 turns if not achieved.
```

```
/goal Phase 1 of group chats per docs/GROUP_CHATS.md is implemented: a user can create a chat with two or more of their characters, pick which character replies next (manual selection per the phase 1 scope), each reply is composed with that character's own card/lorebooks, messages are attributed to the correct character in the UI, and existing 1:1 chats remain fully functional. Proven in the transcript by browser screenshots of a group chat where two different characters have each replied in turn with distinct attribution, plus one screenshot of an existing 1:1 chat still working. `node scripts/context-tests.mjs` passes, `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`; never kill or restart the dev server. Stop after 25 turns if not achieved.
```

### 14. 2FA *(security)*

Worthwhile hardening once the account-settings surface (#4) exists to host it.

```
/goal TOTP two-factor auth works end to end via Better Auth's two-factor plugin: a user can enroll from the account settings page (QR code + manual secret shown, confirmed with a valid TOTP code), subsequent logins for enrolled users require a TOTP code after the password step, backup recovery codes are generated at enrollment and shown once, and the user can disable 2FA with a valid code. Proven in the transcript by an end-to-end demonstration with a throwaway account: enroll (screenshot), log out, log back in completing the TOTP challenge with a programmatically generated code (screenshot), and disable. `npx tsc --noEmit` exits 0 and `npx next lint` is clean (outputs shown). Do not run `next build`; never kill or restart the dev server. Stop after 20 turns if not achieved.
```

## Survey notes (state as of 2026-06-03)

- Typecheck clean, all ~24 API routes implemented with validation; user isolation solid (`requireUserId()` threaded everywhere).
- Auth endpoints rate-limited (per-IP + Turnstile); chat/LLM endpoints are not.
- Observability is light: PostHog events + `console.warn/error`, no APM or trace IDs.
- No pending DB migrations; `scripts/migrate-to-multiuser.mjs` is a one-shot upgrade tool.
- Docs live in `docs/` (MULTIUSER_AUTH, DEPLOYMENT, RECALL_BENCHMARK, HOMEPAGE_DISCOVERY_UX).
