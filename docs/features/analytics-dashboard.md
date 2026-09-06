# Char Analytics Dashboard

> **Status:** Shipped — current truth (as of 2026-07). Phase 0 (content/business
> metrics) is live at `/admin/analytics`; the broad Phase-1 behavioral event set
> is partly landed (activation funnel) and partly pending — see below.

> **See also:** `docs/features/behavior-tracking.md` — the PostHog capture
> layers shipped 2026-08-24 (autocapture, masked session replay, `job_*`
> lifecycle events dual-written into `analytics_event`, and the `activity`
> exit-state super-property).

A self-serve admin analytics dashboard, **rendered entirely inside `/admin`**
(charts, tables, summaries). Postgres is the primary source of truth; PostHog is
used only where it's clearly the better engine (clickstream), and its data is
pulled *into* the dashboard rather than viewed in PostHog's UI.

**Decisions locked:** Hybrid architecture, surfaced in-app · content/business
metrics shipped first.

---

## TL;DR

- **~6 of the 11 metrics ship from data already stored** (`usage_event` +
  `user`), with zero new instrumentation. That's Phase 0 — **live**.
- The other ~5 are **behavioral/clickstream** (pages, visits, jumps, resume-vs-
  new, session duration). Those need event capture first, then they accrue over
  days. That's Phase 1 — the `analytics_event` table
  (`src/db/schema/analytics.ts`) and `recordEvent` helper
  (`src/lib/analytics/analytics-events.ts`) exist and the activation-funnel events
  (`message_sent`, `message_send_failed`, `composer_focused`) fire; the wider
  behavioral set (page_view, chat_started, heartbeat, …) is still pending.
- Tab: **`/admin/analytics`** (`src/app/(app)/admin/analytics/` — `page.tsx`,
  `charts.tsx`, `characters/`, `models/`). Data layer:
  `src/lib/analytics/admin-analytics.ts` (SQL). Charts: dependency-free SVG/CSS (no chart
  lib installed).

---

## Architecture

```
                ┌─────────────────────────── /admin/analytics (in-app) ───────────────────────────┐
                │  summary cards · bar/line charts · tables · per-character & per-model drilldowns  │
                └───────────────▲───────────────────────────────────────────▲─────────────────────┘
                                │ SQL (exact, owned)                         │ aggregated reads
                 ┌──────────────┴───────────────┐               ┌────────────┴─────────────┐
                 │  Postgres (source of truth)   │               │  PostHog (clickstream)    │
                 │  usage_event · user · session │               │  pageviews, paths, events │
                 │  + new: analytics_event       │               │  (optional engine)        │
                 └───────────────────────────────┘               └───────────────────────────┘
```

Content/business metrics come straight from Postgres SQL. Behavioral metrics are
captured to a Postgres `analytics_event` table (so you own them and they render
in-app); PostHog stays wired for ad-hoc exploration and can be a secondary
source via its query API later. **Nothing requires leaving your dashboard.**

---

## Phase 0 — Content & business (shipped, existing data)

The `/admin/analytics` tab. Each card = one SQL query in `admin-analytics.ts` +
a small in-app chart/table. All support a date-range filter (`?from=&to=`),
defaulting to last 30 days.

| # | Card | Source query | Viz |
|---|------|--------------|-----|
| 1 | **Overview** — total/active users, chats, messages, tokens (in/out), cost | counts over `user`, `usage_event` | stat cards |
| 2 | **Top characters by interactions** | `usage_event` GROUP BY character, count + distinct users | ranked table + bars |
| 3 | **Model usage** (inferences / tokens / cost per model) | `usage_event` GROUP BY model | bar chart + table |
| 4 | **Model × character** (which model dominates each character) | `usage_event` GROUP BY character, model | matrix / per-row top model |
| 5 | **Initial model** (each user's first-ever model) | first `usage_event` per user → distribution | bar chart |
| 6 | **Mid-chat model switches** | chats whose `usage_event` rows span >1 model per `chat_id` | count + example list |
| 7 | **Age / gender per character** | `usage_event` ⨝ `user` (birthdate/gender), per character | stacked bars per character |
| 8 | **Tokens & cost over time** | `usage_event` GROUP BY day | line/area chart |
| 9 | **Active users over time** (DAU/WAU/MAU) | distinct `user_id` per day from `usage_event` + `session` | line chart |
| 10 | **Chat-run duration** (last − first message per chat) | chat files now → migrate to PG (see wrinkles) | histogram + avg/median |

Items 1–9 are pure SQL over existing columns. Item 10 currently needs reading
chat files; see "Chat metadata → PG" below.

### Images sub-tab (`?tab=images`)

Image-generation demand and **real** cost, from three tables — each answering
only what it can answer honestly (`imageGenerationStats`, `imageDailySeries`,
`imageModelCounts`, `topImageCharacters`, `imageSpend`, `imageReserveOutcomes`):

| Source | Answers | Why that one |
|---|---|---|
| `generated_image` | volume/day, per-character, per-model counts, screen verdicts | one row per screened generation; a **refused** row is kept (the abuse trail), so the refusal rate is exact |
| `wallet_ledger` (`kind='debit'`, `meta->>'kind'='image_generation'`) | spend | `settleTurn` only runs on delivery — a refusal or failure releases the reserve and writes nothing, so debits ARE what was charged. Never price × count |
| `wallet_reserve` (`model LIKE 'image:%'`) | the failure signal | the only trace of a generation that died before screening: `released` = refunded, so **failed ≈ released − refused**. Covers post-wallet-gate attempts only |

The `image:` reserve prefix and the `image_generation` meta kind are declared
once in `lib/images/image-catalog.ts` and imported by both the writer
(`images/generate.ts`) and this reader. Characters are resolved
lineage → current card → `card->>'name'` and grouped BY NAME (the `CHAR_KEY`
convention); persona-rooted images are a single bucket, not ranked.

`generated_image.created_at` is bigint epoch-ms, so the range predicate compares
the bare column (`rangeMsSql`) rather than wrapping it in `to_timestamp()` —
wrapping works but is non-sargable, which would silently ignore any future index
on that column. All six aggregates seq-scan at 200k synthetic rows (~12–35 ms,
`npm run db:explain`); no index added — this is an admin-only page rendered on
demand, the same trade the `usage_event` tabs make.

### Builds sub-tab (`?tab=builds`)

How long a cast member takes to build, which stage is slow, and how often a
build never lands (`buildLatencyStats`, `buildStageLatency`, `buildOutcomes`,
`buildsDailySeries`).

**Source is the `creator_cast_member` ROW, not `analytics_event`** — deliberately.
The row is durable, already user-scoped, has no retention prune, survives a
PostHog outage, and makes the whole tab one table scan instead of a self-join of
`job_enqueued`/`job_succeeded` on `props->>'job_id'`. Three timings live there:

| Column | Answers |
|---|---|
| `created_at → started_at` | queue wait — stamped once, `COALESCE`d into the lease UPDATE (a build re-leases on every retry; we want when work FIRST began) |
| `created_at → ready_at` | the build's wall clock, stamped in the same guarded UPDATE as the draft→ready flip, so it lands exactly once |
| `sections->*->>'ms'` | per-stage wall clock — `mergeSection` computes it from the previous transition's `at` **inside** the UPDATE (a SET expression reads the old row, so no extra query and no read-modify-write) |

Two honesty rules the panel keeps:

- **`Outcomes.ready` counts `status='ready'`; the percentiles count `ready_at IS
  NOT NULL`.** Builds that finished before these columns shipped (2026-09) are
  still ready — they just aren't measured, which is why the p50 card says
  "N measured". There is no backfill.
- **Percentiles stay `null`, never 0, on an empty range** (fragility rule 7): an
  admin must not read "no data" as "instant". Every query is `try`/`catch` → the
  empty shape, the `chatRunStats` convention.

Per-stage latency deliberately does **not** come from `usage_event` or
`llm_task_run`: a build writes no `llm_task_run` rows at all (it bypasses
`runTask`), and its `usage_event` rows carry a NULL `character_id`, so neither
can be attributed to one build. The section `ms` also covers the stages that
aren't a single LLM call (lore entry writes, the portrait).

Cost at scale (`npm run db:explain`, 200k synthetic rows): the default 30-day
range index-scans `creator_cast_member_idea_idx` (~4 ms); "All time" seq-scans —
~50 ms for the latency aggregate, ~400 ms for the `jsonb_each` per-stage query
(JIT-dominated). No index added: admin-only, rendered on demand, and an all-time
aggregate is a full scan whatever we index. Same trade as the Images sub-tab.


---

## Phase 1 — Behavioral (partly landed; remainder pending)

The **`analytics_event`** table (`src/db/schema/analytics.ts`: id, user_id,
session_id, ts, name, props jsonb) and the `recordEvent()` helper
(`src/lib/analytics/analytics-events.ts`, fire-and-forget like `recordUsage`, with a
`CLIENT_EVENTS` allowlist) are **shipped**. The activation-funnel events below
(`message_sent`, `message_send_failed`, `composer_focused`) fire today; the rest
of this table (page_view, chat_started/opened, heartbeat, model_switched) is the
**remaining, not-yet-instrumented** Phase-1 work.

| Event | Fires when | Key props | Powers |
|-------|-----------|-----------|--------|
| `page_view` | route change | path | pages navigated, nav paths |
| `chat_started` | new/resume a chat | `mode: new \| resume`, characterId | resume-vs-new ratio |
| `chat_opened` | open a chat | chatId, characterId | jumps between chats |
| `character_opened` | open a character (already exists in PostHog) | characterId | jumps between characters |
| `model_switched` | in-chat model change | chatId, from, to | mid-chat switches (also cross-checked vs `usage_event`) |
| `app_heartbeat` | every N s while active | — | session duration, time-on-platform |
| `composer_focused` | message textarea gains focus (deduped once per chat mount) | characterId, chatId | intent-to-send; composer-to-send drop-off |
| `message_sent` | a send is **dispatched** (an attempt, not success) | characterId, cardId, chatId, `is_first_user_message`, message_count | activation (first message), send volume, thread shape |
| `message_send_failed` | a dispatched send is rejected | characterId, chatId, `reason` (server code, or `network`; `no_key` for BYOK-missing-key), http_status | send success rate = `message_sent` − a following `message_send_failed` per chat; failure-reason funnel |

> **Send semantics (deliberate).** `message_sent` fires at *dispatch*, not on
> success, so the failure funnel is computable: success rate for a chat is
> `count(message_sent) − count(message_send_failed)`. `message_send_failed` is
> emitted only for a genuine new user send (not swipe / continue / regenerate,
> which reuse the same streaming pump). `reason` passes the server-classified
> upstream code straight through (`no_key`, `insufficient_credit`, `auth`, …) via
> `sendFailureReason()` in `chat-message.ts`; a transport failure with no response
> is `network`, a response with no code is `unknown`. `character_id` on these is
> the **lineage id** (matches `character_opened`, so the funnel joins);
> `message_sent` also carries the snapshot `card_id` for snapshot-grained slicing.

Then surface in-app (new cards on `/admin/analytics` + per-user on the detail
page): visit frequency, top pages, chat/character jump rate, resume-vs-new,
average session duration, lifetime on platform. Source = `analytics_event`
(owned) with PostHog as an optional secondary via its query API.

> PostHog already autocaptures pageviews and has `character_opened` /
> `message_sent`. If you'd rather not double-capture, we can pull these from
> PostHog's query API into the dashboard instead of the PG table — a per-metric
> choice we make in Phase 1.

---

## Phase 2 — Advanced

- **Retention cohorts** (signup week → who comes back).
- **Funnels** (signup → first message → second-day return → top-up).
- **Proper sessionization** (group events into sessions; precise durations).
- **Per-character deep dive** page (audience demographics, model mix, retention).
- **Revenue/cost** analytics (tie `cost_usd` + Stripe top-ups).

---

## Your 11 questions → coverage

| Want | Phase | Source |
|------|-------|--------|
| How often a user visits | 1 | `analytics_event` (page_view/heartbeat) + `session` |
| What pages they navigate to | 1 | `page_view` |
| Jumps between chats / characters | 1 | `chat_opened` / `character_opened` |
| Resume vs new chat | 1 | `chat_started{mode}` |
| Model switched mid-chat | **0** | `usage_event` (model sequence per chat) |
| Initial model used | **0** | first `usage_event` per user |
| Characters with most interactions | **0** | `usage_event` GROUP BY character |
| How long a user stays on platform | 1 (coarse in 0) | `analytics_event` (precise) / `createdAt`→`lastActiveAt` |
| Duration of one chat run | **0** | chat messages first→last ts |
| Model used per character (most) | **0** | `usage_event` GROUP BY character, model |
| Age/gender of users per character | **0** | `usage_event` ⨝ `user` demographics |

---

## Data wrinkles & decisions needed

1. **Character identity across users.** Characters are per-user copies
   (copy-not-flag), so the same logical character can have different
   `character_id`s per user — cross-user "top characters" would split. **Fix:**
   start denormalizing `character_name` (and ideally a canonical/origin id) into
   `usage_event` at write time. Cheap (the name is known at inference) and it
   makes every character metric name-correct and groupable going forward.
   Backfill what we can from the publish-map. *Decision: group by id+name now,
   or hold until canonical id exists?* (Recommend: add name now, ship Phase 0
   grouped by name.)
2. **Chat metadata → PG.** Chat-run duration (and a clean message/char count)
   want to live in PG, not files. Fits your "PG as source of truth" direction:
   add `firstMessageAt`/`lastMessageAt` (or per-chat rows) so duration is a
   column, not a file scan.
3. **PostHog identify.** Confirm `identifyUser` runs post-login with person
   properties (age/gender) if we ever read demographics from PostHog. Less
   critical if behavioral lives in PG.
4. **Presence granularity.** `lastActiveAt` is throttled (60s) — fine for "online
   now," too coarse for precise session length. Heartbeat events (Phase 1) give
   real durations.

---

## Rendering

No chart library is installed. Charts are **dependency-free SVG/CSS**
(`charts.tsx`: bars, sparklines, stacked bars, simple line) — zero new deps,
fast, themable. If interactive/zoomable charts are wanted later, add Recharts.

---

## Effort (as built / remaining)

- **Phase 0 (shipped):** `admin-analytics.ts` SQL layer + the `/admin/analytics`
  tab with cards/charts/tables + the `character_name` denormalization into
  `usage_event`. A real dashboard, live.
- **Phase 1 (partial):** `analytics_event` table + `recordEvent` + the
  activation-funnel call-sites are in; the remaining behavioral call-sites and
  their surfacing cards are the open work. Data accrues from deploy onward.
- **Phase 2:** incremental, as needed.

---

## What shipped (Phase 0)

The `/admin/analytics` tab renders the Overview + top characters + model usage +
model×character + initial model + mid-chat switches + age/gender-per-character +
tokens/cost-over-time cards, backed by `admin-analytics.ts`, with the
`character_name` written into `usage_event` so character cards are name-correct.
Chat-run duration is computed from chat message timestamps in Postgres.
