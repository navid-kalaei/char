# Behavior tracking — the PostHog layers

> **Status:** Shipped 2026-08-24. PostHog is the single analytics vendor; the
> Postgres `analytics_event` table stays the admin dashboard's source of truth
> (see `docs/features/analytics-dashboard.md`). This doc covers the four capture
> layers built on top of the existing setup, the event taxonomy, the masking
> rules (18+ launch blocker), and the abandonment-inference queries.

## The four layers

| Layer | What | Where |
|---|---|---|
| 1 | **Autocapture** — every click/submit/change, retroactively queryable | `posthog-provider.tsx` (`autocapture` config), `data-attr` on key controls |
| 2 | **Session replay** — masked recordings, sampled | `posthog-provider.tsx` (`session_recording` config + sample roll) |
| 3 | **Job lifecycle** — server events from the seams where queue/job state changes | `src/lib/analytics/job-lifecycle.ts` → PostHog (`analytics-server.ts`) + Postgres (`recordEvent`) |
| 4 | **Exit state** — an `activity` super-property on every event while work is in flight | `setActivity()` in `src/lib/analytics/analytics-client.ts` |

## Env flags

| Var | Meaning | Default |
|---|---|---|
| `NEXT_PUBLIC_POSTHOG_KEY` / `_HOST` | opt-in switch for ALL client analytics (pre-existing) | off |
| `NEXT_PUBLIC_POSTHOG_AUTOCAPTURE` | autocapture kill switch (`disabledEnv`: only an explicit `off`/`0` disables) | on with key |
| `NEXT_PUBLIC_POSTHOG_REPLAY_SAMPLE` | fraction of sessions recorded, 0..1; `0` kills replay incl. the error trigger | `0.1` |

All are build-baked `NEXT_PUBLIC_*` (Dockerfile ARG + compose build arg;
`check:env` validates the key format and the sample range). The **server** side
(`posthog-node`) reuses `NEXT_PUBLIC_POSTHOG_KEY` at runtime — no separate key.

## Layer 1 — autocapture

- Bounded to `click` / `submit` / `change` DOM events.
- Key controls carry a stable `data-attr` (`area:control`, e.g. `nav:chats`,
  `discover:sort`, `wand:accept`, `confirm-modal:confirm`, `import:cancel`,
  `my-images:chip`, `gallery:sort:<key>`) so autocaptured events are readable
  and stable across restyles. Convention: add one to any new product control.
- **`ph-no-capture` excludes an element from autocapture AND replay.** It sits on
  every content surface (see masking below), so user text never rides an
  autocaptured `$el_text` or attribute.

## Layer 2 — session replay + the masking rules (launch blocker)

Config (in `posthog-provider.tsx`): `maskAllInputs: true`,
`maskTextSelector: "*"` (ALL text masked — posthog-js has no unmask-text
selector, so blanket masking is the only fail-safe posture on an 18+ platform),
`blockSelector: "img, video, canvas"` (no image pixels, ever). Recording starts
only for the sampled fraction; `track()` force-starts recording when a client
error event fires (`message_send_failed`, `balance_exhausted`) — recording runs
from the error onward (an unsampled session can't be retro-recorded).

**The attribute trap (found in the verification pass): rrweb masks TEXT, not
ATTRIBUTES.** `aria-label={`${name} …`}`, `alt`, `title` render readable in
replays. Therefore:

- The **whole chat room** (`chat-panel.tsx` root) and **studio room**
  (`studio-room.tsx` root) are `ph-no-capture` — they are wall-to-wall user
  content (names, titles, art). Exit state for these rooms comes from Layer 4,
  not pixels.
- **Portals escape a parent's `ph-no-capture`** (`createPortal` re-parents to
  `<body>`): the character sheet and the message-actions sheet carry their own
  `ph-no-capture`. Any new portal that shows user content must too.
- An `aria-label` interpolating user content outside a blocked region needs its
  own guard (the image-library tile embeds prompt text in its label and is
  `ph-no-capture` for exactly that reason).

**Rule for new surfaces:** anything rendering chat text, persona/character
content, prompts, or generated images gets `ph-no-capture` (container level),
and never puts user content into an attribute on an unblocked element.

## Layer 3 — job lifecycle events

One contract module — `src/lib/analytics/job-events.ts` — declares the event
names, `JobKind`, the closed `JobReason` enum, and the shared zod props schema.
The server emitter is `emitJobEvent(userId, phase, props)`
(`job-lifecycle.ts`): dual-writes PostHog (`distinct_id = userId`, so it joins
client funnels) and Postgres `analytics_event` (queryable by the admin
dashboard). Only `job_canceled` is in `CLIENT_EVENTS` (explicit user cancels);
the other four phases are server-only and not client-forgeable.

Events: `job_enqueued` · `job_started` · `job_succeeded` · `job_failed` ·
`job_canceled`, with props
`{ kind, job_id, reason?, code?, task?, model?, attempts?, duration_ms?, chat_id?, character_id?, session_id? }`.
`reason` is the closed enum (`user_canceled`, `client_disconnected`,
`zero_balance`, `provider_error`, `screen_blocked`, `timeout`, `rate_limited`,
`stalled`, `interrupted`, `invalid_output`); the raw failure code rides `code`.

| kind | Instrumented at | Notes |
|---|---|---|
| `task` | `runTask` (`prompts/task-executor.ts`): claim → started; chain exhausted → failed (`taskFailureToReason`); settle → succeeded; pre-claim balance/rate refusals → failed | studio derives, creator section **rerolls**, deals, wand. **Not** the creator build's own stages: `generateStageOnce` deliberately bypasses `runTask` (its settle would meter per-token on top of the flat build price), so a build writes **no `llm_task_run` rows** — see `creator_build` below |
| `studio_turn` | enqueue (`studio/turns.ts`, reason `zero_balance`), queue terminal (`studio/queue.ts`), reaper → canceled `timeout`, session-delete cascade → canceled `user_canceled` | the turn row IS the queue |
| `creator_build` | `enqueueBuilds` / `runBuild` pass / `flipReadyAndNotify` (fires exactly once) / stalled / balance-block / cascade-delete → canceled | per cast member; `job_id` = member id. Terminal events carry `duration_ms` (enqueue → ready). **Latency truth is the row, not the event**: `creator_cast_member.started_at` / `ready_at` and the per-section `sections->*->>'ms'` — durable, no retention prune, and what `/admin/analytics?tab=builds` reads |
| `portrait_batch`, `creator_deal` | enqueue + `finishBatch`/`finishDeal` + stale reapers | |
| `memory_job` | real enqueue (insert, not the idempotent no-op) + terminal complete/park (`memory-jobs.ts`, `memory-job-runner.ts`) | **no `job_started`** — sliced jobs would emit one per slice; existing `memory_extraction`/`memory_backfill_done` events unchanged |
| `chat_reply` | `chats/[id]/messages/route.ts`: stream start → started; billable settle → succeeded; empty+`clientGone` → canceled `client_disconnected`; empty otherwise → failed; 402/pre-stream → failed | `clientGone` is threaded out of `pump.ts` via `PumpResult` |
| `image` | `images/generate.ts` — **PostHog-only** (`pg:false`): the PG truth is the pre-existing `image_generated` / `image_generation_failed`, which now ALSO carry the join keys (`character_id`, `session_id`, `flow`) | screen refusal → failed `screen_blocked` |
| `chat_import` | client-side only: the import panel's Cancel emits `job_canceled { user_canceled }` (no server job rows exist for import) | |

Best-effort everywhere: `captureServer` never throws, no-ops without a key, and
`recordEvent` already never throws. A dead PostHog cannot fail a queue runner.

## Layer 4 — the `activity` super-property (exit state)

`setActivity({ name, status, job_id? } | null)` registers a **session-scoped**
super-property (`register_for_session` — deliberately not `register`, which
persists to localStorage and would stamp a stale "rendering" for weeks). While
set, EVERY event — `$pageleave`, the next route's `$pageview`, any click —
carries `activity` + `activity_started_at`. The provider clears it once per
page load (a fresh document means no client-held work is in flight).

Wired at: chat streaming (`use-message-streaming.ts`, `job_id` = chat uuid —
the SAME id the server's `chat_reply` events carry), studio turn send
(`use-studio-thread.ts`), every image render (ONE choke point:
`images/generation-activity.ts`, which both studio and non-studio generation
already pass through), creator build polling (`use-build-sheet.ts`), chat
import analyze/commit/upload (the two import panels). Each site clears on
completion AND in its effect destructor (`test:client-cleanup`).

## "Why they left" — the inference queries

The join key discipline: `job_id` / `chat_id` / `character_id` are spelled
identically on client events, server events, and the PG rows.

**Abandoned mid-work (PostHog):** `$pageleave` (hard leave) or a `$pageview`
for a different URL (soft leave) where `properties.activity.status` is set —
`activity.name` says what was in flight, `activity_started_at` how long. E.g.
"left while a reply was streaming":

```
event = $pageleave AND properties.activity.name = 'chat_reply'
```

**Did the abandoned job finish anyway?** Join `activity.job_id` to the server
lifecycle: for `chat_reply`, `job_succeeded` with the same `chat_id` = the
reply landed after they left; `job_canceled { client_disconnected }` = nothing
came back. In Postgres:

```sql
-- outcomes of replies users walked away from are the job_canceled rows:
SELECT props->>'reason', count(*) FROM analytics_event
 WHERE name IN ('job_failed','job_canceled') AND props->>'kind' = 'chat_reply'
 GROUP BY 1;
```

**Explicit cancels:** `job_canceled` with `reason = 'user_canceled'` (import
cancel, studio session delete) — client- or server-emitted, both land in PG.

**Queue abandonment:** `job_enqueued` (kind `studio_turn`, reason
`zero_balance`) with no later `job_succeeded` for the same `job_id` = a user
who queued on an empty wallet and never came back to pay; the reaper's
`job_canceled { timeout, code: payment_timeout }` row is the terminal marker.

## Discover search capture (the deliberate user-content exception)

"What are users searching for" is product signal, so the Discover search box is
the ONE input whose value is captured — every other input stays masked/unfired.
Contract module: `src/lib/analytics/search-events.ts`.

- **Capture:** `use-discover-filters.ts` emits `discover_searched { term }` once
  a query sits unchanged for `SEARCH_SETTLE_MS` (1.5s) — per settled search,
  never per keystroke, and a deep-linked `?q=` arrival doesn't count.
- **Storage design (why your disk is safe):** PostHog receives the raw event
  stream. Postgres does NOT store raw rows — `recordEvent` routes this event to
  an atomic upsert on **`search_term_daily`** (`(day, term)` PK, counter
  increment), so PG storage is O(distinct terms/day) regardless of volume.
  Terms are normalized server-side (`normalizeSearchTerm`: lowercase, collapse
  whitespace, 120-char cap, <2 chars dropped). No `user_id` on the table by
  design — it answers "what is the platform searched for", never "what did
  user X search".
- **Reader:** `topSearchTerms(days, limit)` in `analytics-events.ts`
  (PK-index scan, verified via `db:explain` at 200k rows). Not yet surfaced as
  an admin-dashboard card.
- Deliberately deferred (owner call 2026-08-25): retention pruning of
  `analytics_event` and table partitioning — revisit when row counts warrant.

## Verification tooling

`scripts/posthog-sink.mjs` — a local PostHog stand-in (serves the SDK's remote
config + lazy chunks, logs every decoded capture/replay payload as JSON lines).
Point `NEXT_PUBLIC_POSTHOG_HOST` at it on an isolated dev server to verify
without a real project. **Gotcha:** posthog-js drops ALL events from bots — in
headless Chromium you must fake `navigator.webdriver` → undefined AND
`navigator.userAgentData` → undefined (checked per capture, so a runtime
override works) plus a normal UA, or nothing sends. Replay payloads are
per-event gzip inside `$snapshot_data` — decompress before grepping for leaks.

Suites: `npx vitest run src/lib/analytics/` (contract + never-throws) and
`npm run test:analytics` (PG round-trips incl. `job_*`).
