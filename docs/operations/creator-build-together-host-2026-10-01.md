# Creator build: slow + malformed cast on an off-host — 2026-10-01

**Status: fixes 1–3 of §5 SHIPPED 2026-10-01** (same day, unreleased at time of
writing); §5.4 deliberately not done. The two hosts are denylisted in the
CATALOG — `providerPrefs.ignore: [together, digitalocean]` on the
`char-concept` backend in `data/char-models.yaml` and both encrypted
catalogs — so every environment seeded from YAML carries the fix; the dev DB
was force-reseeded and additionally carries hand quarantines until 2026-10-08.
No hand step is needed on a fresh deploy.

Found while doing that: a `providerPrefs` block mis-indented under `cost`
parsed clean through `check:catalog` AND the boot parser and routed nothing
(sops re-emits comments two columns deeper than the keys, so an edit that
copies a comment's indent lands one level too deep). Both parsers now reject
a price/cost block with any key beyond the two prices
(`asPrice` in `char-catalog.ts`, the cost loop in `check-catalog.mjs`;
case in `test:billing:catalog`).

A 24-member cast (`/ideas/ddb5ygegnnjc/cast`, dev) took ~8 minutes to build and
landed with mangled character sheets: openers of one short paragraph, openers
with every paragraph break collapsed into spaces, dialogue with no quote marks.
Both symptoms have ONE cause: OpenRouter served the build's pinned model from a
host it normally never uses, and no guard we have can see that host.

---

## 1. What the user saw

| Symptom | Count (of 24 openers) |
|---|---|
| no paragraph break at all (`\n` absent) | 21 |
| under 500 characters (one paragraph, cut before the first spoken line) | 9 |
| no quoted dialogue (`"` or `“` absent) | 15 |
| build wall clock per member | 90–155 s |
| build wall clock per section | 65–85 s |

The example-dialogue field also reads `Taps clipboard edge twice.` with no
`*action*` markup. That one is NOT a defect: `creator_build_dialogue` never
asks for action markup (it is a `{{char}}:` transcript by design) — the model
simply varies.

---

## 2. Diagnosis — in the order it was done

Everything below is reproducible from the dev DB, Langfuse (`:3100`) and the
local GlitchTip. No code was read until the data said where to look.

### 2.1 Section timings on the member rows

`creator_cast_member.sections` carries per-stage `ms`. Every section of every
member landed in 65–85 s; `identity` (the blueprint) alone ~70 s. One stage is
normally 5–7 s. So the time was not in one slow stage — every stage was slow
by the same ~60 s.

### 2.2 The per-call ledger (`usage_event`)

```sql
select task, model, served_host, finish_reason, attempts, count(*),
       round(avg(generation_duration_ms)) ms, max(generation_duration_ms),
       string_agg(distinct coalesce(failure_code,''), ',')
from usage_event
where created_at between '2026-10-01 07:40' and '2026-10-01 07:50'
group by 1,2,3,4,5 order by 1;
```

What it showed, per stage:

- `attempts = 1` rows are all `char-concept` (z-ai/glm-5.2) served by
  **Together**, 35–56 s per call (max 59.3 s).
- `attempts = 2` / `3` rows are all `char-flash` (deepseek-v4-flash) on
  DigitalOcean/Baidu, 4–20 s.
- For most members there is NO attempt-1 row at all — e.g. `creator_build_opening`
  has 3 attempt-1 rows (glm) and 16 attempt-2/3 rows (flash) for 16 members.

A missing attempt-1 row means the first call never reached
`recordInternalTaskUsage`: `generateStageOnce` (`creator-build.ts`) wraps the
call in `AbortSignal.timeout(STAGE_TIMEOUT_MS)` = **60 s**, and a throw lands
in the outer `catch` → `reportError` → `return null` — no usage row.

### 2.3 GlitchTip confirms the timeouts

```sql
select date_trunc('minute', e.timestamp), count(*), left(i.title,80)
from issue_events_issue i join issue_events_issueevent e on e.issue_id=i.id
where e.timestamp > now() - interval '3 hours' group by 1,3 order by 1;
```

`TimeoutError: The operation was aborted due to timeout` — 9 + 34 + 1 + 21 =
**65 events between 07:42 and 07:46**, i.e. ~13 of 16 members × most stages.

**Latency explained:** each section = a 60 s dead first attempt on Together +
a 5–20 s retry on `char-flash`. With `BUILD_MAX_CONCURRENT = 8`, 24 members
take three ~2.5-minute waves.

### 2.4 Is Together new?

```sql
select created_at::date, model, served_host, attempts, count(*),
       round(avg(generation_duration_ms))
from usage_event where task like 'creator_build_%'
  and created_at > now() - interval '21 days' group by 1,2,3,4 order by 1;
```

`char-concept` has served thousands of build calls from **Friendli at 5–7 s**
(e.g. 2026-09-26: 952 rows at 7.0 s; 09-27: 1176 at 6.0 s; 09-30: 535 at 7.3 s).
Together appears on 09-26/28/29/30 in small numbers at 14–49 s, and today took
the entire cast at 35 s average. The catalog entry for `char-concept` has no
`routing` pin — host choice is OpenRouter's (`sort: "latency"` from
`routing-policy.ts`).

### 2.5 The malformed text is what the models wrote

Checked in this order, each ruled out as a mangling site:

- `structuredGenerateWithModel` (`inference/provider.ts`) — plain `generateObject`,
  no JSON repair, no newline handling.
- `enforceDialogueQuotes` → `normalizeDialogueQuotes` — only swaps quote
  characters; `repairPlaceholders` — only `{{user}}`/`{{char}}` spelling.
- `creatorOpeningResultSchema` (`creator-schema.ts`) — `proseField(6000)`:
  min 40 chars and `finishedProse`, which accepts a trailing `*` as terminal
  punctuation (added 2026-09-07 so a greeting ending on an `*action*` block is
  not rejected).

Then the Langfuse traces for `creator_build_opening` in the window (19
observations, `metadata.lineageId` maps each to a member) showed the raw bodies:

| who wrote it | what came back |
|---|---|
| glm-5.2 **on Together** (3 members, attempt 1, 44–48 s) | valid JSON, but `firstMessage` has **no `\n` anywhere and no quote marks** — paragraphs run together with spaces, spoken lines bare (`So. Sit.`) |
| deepseek-v4-flash, accepted (13 members) | 10 of 13 with **no `\n`**; 5 of them end the string right where the first `"quoted"` line would start — the one-paragraph openers ending in a stray `*` (`…tugs at the corner of her mouth.*"}`). Passes the schema because `*` counts as finished prose. |
| deepseek-v4-flash, rejected (3) | the JSON object stops before its closing `}` — logged `unparseable_json`, retried as attempt 3 |

Control: glm-5.2 openers from the previous night on **Friendli** — 92
successful observations, **90 with paragraph breaks and 90 with quoted
dialogue**. Same prompt (version 10), same model id. The host is the variable.

### 2.6 Why no guard caught it

The host-health sweep (`inference/host-health-watch.ts`) judges hosts on
`emptyRate`, `contentFilterRate`, `lengthRate`, `retryRate` and `ttftP90Ms`,
from `usage_event`, with ≥30 samples. For this failure:

- a timed-out attempt writes **no row** (§2.2);
- the `attempts > 1` retry mark lands on the **fallback host's** row
  (char-flash on DigitalOcean), not on Together's;
- non-streaming calls have **no `ttft_ms`**;
- there is **no generation-duration or tokens/s metric**.

So Together's own ledger today reads 55 rows, 35 s average, zero failures:
healthy. The `host_quarantine` table has rows only for `char-deep-0813` hosts.

---

## 3. Root cause, one paragraph

OpenRouter routed `char-concept` (glm-5.2) to Together for this cast. That host
is ~6× slower than the usual Friendli (into our 60 s stage timeout) AND returns
glm's JSON with paragraph breaks and quote marks stripped. The timeout pushed
every stage onto the `char-flash` fallback, whose JSON-string handling truncates
multi-paragraph prose at the first embedded `"` or leaves the object
unterminated. Our opener schema accepts a one-paragraph, quote-less opener, so
the mangled text landed on the cards instead of triggering a retry. The sweep
that exists to quarantine such a host cannot see it, because a timed-out call
leaves no usage row and duration is not a metric.

---

## 4. Evidence pointers

- Members: `creator_cast_member` joined via `creator_idea.short_id = 'ddb5ygegnnjc'`
  (24 rows, created 07:41 / 07:44 / 07:51 UTC, all `ready`, `price_micro = 120000`).
- Ledger: `usage_event` 07:40–07:55 UTC; `wallet_ledger` `creator_build` rows
  show base COGS from 7 287 µ to 41 002 µ per member (the retries are COGS with
  nothing to show).
- Traces: Langfuse `creator_build_opening`, 2026-10-01T07:40–07:55Z, filter
  `metadata.lineageId`; the ERROR-level ones carry the rejected body.
- Errors: GlitchTip `TimeoutError`, 65 events 07:42–07:46 (and more at
  07:51–07:53 from the third wave).

---

## 5. The fix — ordered, smallest first (1–3 shipped 2026-10-01)

1. **A timed-out attempt is visible, and slowness is a sweep metric.** ✔
   `generateStageOnce` (`creator-build.ts`) now writes a `usage_event` row on an
   abort — `failure_code = 'timeout'`, `attempts`, `generation_duration_ms =`
   the budget, no host, zero tokens — so "how many pins timed out today" is a
   `GROUP BY`, not a GlitchTip count. The row cannot name the host (the abort
   fires before the provider answers), so the sweep got the metric that CAN:
   `durationP90Ms` in `host-health-watch.ts` (`percentile_cont(0.9)` over
   `generation_duration_ms`, judged like TTFT as a ratio to the peers' median,
   `DURATION_RATIO_FLOOR = 3`). On today's 7-day data that flags Together
   (55 s p90) and DigitalOcean (58 s) against Friendli (8.8 s) and leaves Wafer
   (21 s, 2.4×) alone. Tests: `host-health-watch.test.ts` (ratio case, null
   case, metric list), `test:host-health` (the SQL reads the column).
   **Stopgap applied in dev:** both hosts hand-quarantined until 2026-10-08.
2. **The schema rejects what nothing can repair.** ✔ `openerField` in
   `creator-schema.ts` — `proseField` plus
   `missingDialogueQuotes(normalizeDialogueQuotes(s))` empty — on
   `firstMessage` and both `alternateGreetings`. Single-quoted speech still
   passes (the card write repairs it); speech with no marks now costs a
   fallback call instead of a card. `creator_build_dialogue` is untouched
   (its transcript is unquoted by design). Tests: `creator-schema.test.ts`;
   the fake-inference fixtures carry a quoted line (`test:creator-build`,
   324 passed).

   **Paragraph breaks were required for ~40 minutes and that was an outage.**
   The first version also demanded `\n`. Cast `i784958zx3dj` (08:49 UTC)
   then had Friendli absent from routing — glm served by Inceptron/Wafer,
   which strip paragraphs and quotes exactly like Together — so attempt 1
   failed the schema on every opener and greeting, and the `char-flash`
   fallback failed the greetings too: measured on last night's healthy-host
   traffic, flash writes one-paragraph greetings 10 times in 14 (glm on
   Friendli: 180 of 186 with breaks). Four members' `voice` sections burned
   all three attempts. A gate the fallback cannot pass is an outage, not a
   quality bar; the quote rule (flash 12/14, glm 183/186) stays. The four
   sections were re-fired through `retryBuildSection` once the rule was
   relaxed.

   Known gap left open: a schema-rejected call's `usage_event` row has
   `served_host = NULL` (`NoObjectGeneratedError` carries no provider
   metadata), so "which host writes quote-less openers" is still a Langfuse
   question, not SQL.
3. **A dead pin costs 30 s, not 60.** ✔ `PIN_TIMEOUT_MS = STAGE_TIMEOUT_MS / 2`
   on attempt 1 only; the fallback keeps the full budget because nothing comes
   after it. Friendli p99 over 7 days / 4 070 calls is 19 s, so the healthy
   host loses under 1 % of calls to the shorter budget.
4. **Not done, deliberately:** strict `structured_outputs` on the flash
   fallback (host-guaranteed string escaping). It changes the request shape and
   must be measured on the real prompt first (CLAUDE.md "what reaches the model
   is measured"); items 1–3 change nothing that is sent to the model.

**Nothing left for prod:** the catalog denylist ships with the YAML (status
block). The duration metric takes over on its own once a host has ≥30 samples
in the 7-day window.
