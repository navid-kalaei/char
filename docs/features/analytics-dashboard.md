# Char Analytics Dashboard — Plan

A self-serve admin analytics dashboard, **rendered entirely inside `/admin`**
(charts, tables, summaries). Postgres is the primary source of truth; PostHog is
used only where it's clearly the better engine (clickstream), and its data is
pulled *into* your dashboard rather than viewed in PostHog's UI.

**Decisions locked:** Hybrid architecture, surfaced in-app · build **content/
business metrics first**.

---

## TL;DR

- **~6 of your 11 metrics are buildable now** from data you already store
  (`usage_event` + `user`), with zero new instrumentation. That's Phase 0.
- The other ~5 are **behavioral/clickstream** (pages, visits, jumps, resume-vs-
  new, session duration). Those need event capture first, then they accrue over
  days. That's Phase 1.
- New tab: **`/admin/analytics`**. New data layer: `src/lib/admin-analytics.ts`
  (SQL). Charts: dependency-free SVG/CSS (no chart lib installed; we don't need
  one to start).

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

## Phase 0 — Content & business (build now, existing data)

New `/admin/analytics` tab. Each card = one SQL query in `admin-analytics.ts` +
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

---

## Phase 1 — Behavioral (instrument, then surface in-app)

Add a lightweight **`analytics_event`** table in Postgres (id, user_id, session_id,
ts, name, props jsonb) and a `recordEvent()` helper (fire-and-forget, like
`recordUsage`). Capture these events (client + server):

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

No chart library is installed. Recommendation: **dependency-free SVG/CSS** charts
(bars, sparklines, stacked bars, simple line) — zero new deps, fast, themable.
If you later want interactive/zoomable charts, add Recharts. Start without.

---

## Effort (rough)

- **Phase 0:** the bulk is buildable now — `admin-analytics.ts` (≈8 queries) +
  the `/admin/analytics` tab with cards/charts/tables + the `character_name`
  denormalization. Ships as a real dashboard immediately.
- **Phase 1:** `analytics_event` table + `recordEvent` + ~6 event call-sites +
  surfacing cards. Data accrues from deploy onward.
- **Phase 2:** incremental, as needed.

---

## Proposed start

Build **Phase 0** now: the `/admin/analytics` tab with the Overview + top
characters + model usage + model×character + initial model + mid-chat switches +
age/gender-per-character + tokens/cost-over-time cards, plus the `character_name`
write into `usage_event` so character cards are name-correct. Chat-run duration
included via file-scan first, then moved to PG in the metadata migration.
