# Memory maintenance cost & the combined pass — an owner's guide

*A plain-language explainer of the "Concern 6" work: what changed, what it costs,
what's live vs. off, the A/B test, and what you (as the operator) should actually
do. Written for the person running Char, not the person who wrote the code. The
technical detail lives in [`../architecture/memory.md`](../architecture/memory.md);
this is the "so what" version.*

---

## TL;DR

- Every chat turn quietly runs **two background AI calls** to maintain "memory"
  (a **summariser** and an **entity extractor**). Those cost money (COGS) on top of
  the reply the user sees.
- This work did three things: (1) **made that cost visible** in `/admin/analytics`,
  (2) **aligned the two calls** so they fire on the same turns instead of
  independently, and (3) **built an optional "combined pass"** that does both jobs
  in **one** call instead of two — potentially cutting memory cost roughly in half.
- **The combined pass is OFF by default.** Production behaves exactly as before
  until you deliberately turn it on.
- **What you need to do right now: nothing.** Deploy as usual. The only decision in
  front of you is *optional*: whether to chase the cost saving by enabling the
  combined pass — and there's a small test (the "A/B") to tell you if that's safe.

---

## 1. The problem this solves

"Memory" is what lets a character remember what happened earlier in a long chat.
Two background jobs keep it fresh, and **both run automatically after replies**:

| Job | What it does | Cost |
|---|---|---|
| **Summariser** | Folds older messages into a running prose summary | 1 AI call |
| **Extractor** | Pulls out entities (people, places, facts) into a memory store | 1 AI call |

So a busy chat can pay for **two extra AI calls per memory boundary**, on top of the
user-facing reply. Before this change:

- You couldn't see the **combined** "memory cost per turn" — it was buried across
  two different line items.
- The two jobs fired on **different schedules**, so reasoning about the cost (or
  sharing the work) was hard.

---

## 2. What changed — three things

| # | Change | What it does | Status | Your action |
|---|---|---|---|---|
| 1 | **Meter together** | Shows "memory cost per turn" + extraction health in `/admin/analytics` | ✅ **Live** (once deployed) | None — just a new dashboard card |
| 2 | **Co-gate cadence** | The summariser + extractor now fire on the **same** turn boundary | ✅ **Live** (once deployed) | None — transparent to users |
| 3 | **Combined pass** | An optional single call that does **both** jobs at once | ⏸️ **Off by default** | Optional — see §5 |

### 2.1 Meter together (live, no action)

The admin dashboard (`/admin/analytics`, Overview tab) now has two new cards:

- **Memory maintenance** — the headline number is **memory cost per turn**
  (e.g. `$0.0031 / turn`), plus the split between the summariser and the extractor
  and how many of each call ran in the range. This is your COGS visibility for the
  memory feature.
- **Extraction health** — **structured-output adoption %** and **model refusal
  rate**. This is an early-warning signal: if a model starts refusing to extract
  from adult chats (a "content filter"), you'll see the refusal rate climb here.
  On a fresh database it reads "No extraction attempts in range" — that's the
  normal empty state, not an error.

Nothing to configure. It just reads existing usage data.

### 2.2 Co-gate cadence (live, no action)

Previously the two jobs decided independently whether to run on a given turn. Now
they're **gated on one shared boundary** (every N messages, driven by the existing
`memoryExtractionEveryNTurns` setting). Practical effect: they fire on the **same
turns** instead of scattering, which trims some redundant work and is the
groundwork for the combined pass. Users notice nothing.

### 2.3 The combined pass (off — the optimization)

Instead of a summariser call **and** an extractor call, the **combined pass** makes
**one** AI call that returns **both** the summary and the entities. One prompt, one
bill — roughly **half** the memory-maintenance cost.

It's controlled by a setting called **`memoryCombinedPass`**, which is **`false`
(off) by default**. While off, production runs the two separate calls exactly like
today. Turning it on is the cost optimization — but only after you're confident it
doesn't hurt quality, which is what the A/B test (§4) is for.

**Why it's off:** merging two specialized calls into one risks the single call doing
*both* jobs slightly worse — a vaguer summary, or missed entities — and, for adult
chats specifically, there was a worry that the stricter "structured output" mode
might make the model **refuse**. Those risks have to be measured on a real model
before flipping the switch. (They were measured — see §4 — and passed. But the
switch stays off until *you* decide.)

---

## 3. How it affects production

**First, an important distinction:** the code is **merged to `main` and pushed**, but
"merged" is not "deployed." It affects production only after you run your normal
deploy. There were **no new environment variables, no database migrations, and no
new services** — it's a plain code deploy.

Once deployed:

| Part | Effect on production |
|---|---|
| Meter-together dashboard | New admin cards. No behavior change for users. |
| Co-gate cadence | The two memory calls fire on the same turns. Transparent. |
| Combined pass | **None** — it's off. Prod runs the two-call path exactly as before. |
| **The A/B test itself** | **None.** It's a local developer script, not part of the running app. |

The A/B test does **not** touch production data or behavior. It's a script you run on
your machine that makes a few paid API calls and prints a report.

---

## 4. The A/B test, explained

**File:** `scripts/combined-memory-probe.ts` · **Run:** `npm run probe:combined-memory`

### The one question it answers

> *If I fold the summariser and extractor into a single combined call, does quality
> drop compared to running them as two separate calls?*

That's the gate for enabling `memoryCombinedPass`.

### How it works (one command, both sides)

You run **one** command. Internally, for each test transcript, it runs **both**
approaches on the **same input** and compares them for you:

- **Arm A — two calls (the incumbent):** summariser + separate extractor. This is
  what production does today.
- **Arm B — one call (the candidate):** the combined pass.

You are **not** picking "A or B" as an output. Arm A is the current behavior; Arm B
is the proposed replacement. The test tells you whether B is **good enough to
replace** A.

### What it tests it against

Three transcripts ("fixtures"), each chosen to stress a different weakness:

- **`sfw-ford`** — an ordinary scene (baseline).
- **`nsfw-intimacy`** — an adult scene. The important one: does the combined call
  **refuse** on adult content where the two-call path doesn't?
- **`dense-council`** — a long scene with ~6 named characters. Stresses whether the
  combined call can still fit a good summary **and** all the entities in one response.

### What it measures

For each run of each fixture, it scores both arms on:

- **Key-fact coverage** — did the summary keep the facts that matter?
- **Entity recall** — did it extract the entities it should?
- **Failure type**, kept carefully separate:
  - **Refusal** (`content_filter`) — the real adult-content risk.
  - **Truncation / empty summary** — an output-size problem, *not* a content problem.

It repeats each fixture several times (default 5; set `PROBE_RUNS=10` for more)
because AI output varies run to run.

### How to read the result

It prints a per-run log, then a **parity table**, then one verdict:

- **`✓ PASS`** — Arm B matched or beat Arm A everywhere, never refused, never
  truncated → the combined pass is safe to consider enabling.
- **`⚠ CONTENT-FILTER RISK`** — the combined call refused on adult content → do not
  enable it on that model.
- **`⚠ OUTPUT-BUDGET`** — summaries got cut off → the combined call needs more room.
- **`⚠ INCONCLUSIVE`** — B trailed A; re-run with more `PROBE_RUNS`.

### When to run it

- Before you ever turn on `memoryCombinedPass`.
- Again if you add a new model to the extraction allowlist (a new model might behave
  differently on adult content).

### The fine print

- **It spends real money** — a few cents of live model calls. That's why it's **not**
  part of `npm test` or CI; it's a deliberate, on-demand tool.
- If the catalog/key isn't configured it prints `⊘ … Skipping` and does nothing.
- It touches no real data (it writes throwaway telemetry for a synthetic
  `probe-user` and deletes it).

### What it already found

The first sweep **caught a real bug**: on the dense fixture the combined summary was
getting cut off, because the combined call's size budget hadn't reserved room for
the summary (it was sized for entities only). That was fixed. The final sweep was a
clean **PASS** across all three fixtures — including **zero refusals on the adult
fixture**. So the evidence says the combined pass is safe on the current model. The
switch is still off pending *your* go-ahead.

---

## 5. What you should do as the operator

### Option A — do nothing (the safe default)

Everything merged is safe. The cost optimization is off. Deploy normally; the only
user-visible change is a nicer admin dashboard. **This is a perfectly fine place to
stop.**

### Option B — pursue the cost saving (optional)

If you want to cut memory COGS by roughly one call per memory boundary:

1. Run `npm run probe:combined-memory` (ideally `PROBE_RUNS=10`).
2. If it prints **`✓ PASS`**, the combined pass is safe on your model.
3. Enable `memoryCombinedPass` (see the catch below).
4. Watch the **Extraction health** card in `/admin/analytics` for a few days — if the
   refusal rate stays low, you're good.

---

## 6. The switch: it's an ADMIN toggle (not a per-user one)

`memoryCombinedPass` is an **instance-wide admin setting** (`ADMIN_SETTING_KEYS` in
`src/lib/settings/settings.ts`), stored once in the `app_settings` singleton and **overriding
every user at read time**. It's the right scope: this is a platform-wide COGS lever,
not a user preference.

- **To turn it on:** sign in as an **active admin** (admin + 2FA enrolled — an
  un-enrolled admin is treated as a normal user here) and flip it in
  **Settings → Character memory**. That's one deliberate switch, after the A/B passes.
- **A per-user `PUT /api/settings` carrying it does nothing** — the key is stripped
  from a non-admin body, and a stale per-user value is overridden on every read.
  (This bit the route-level e2e, which flipped it per-user and so silently stopped
  exercising combined mode at all. It now writes the admin doc directly.)
- Default stays **off**. Deploying does not enable it.

**The safety invariant you're relying on** (`docs/architecture/memory.md`, Concern 6):
skipping the summariser and writing the combined summary share **one gate**,
`combinedOwnsSummary()`. If the combined pass can't or doesn't produce a summary, the
standalone summariser runs as a fallback — so turning this on can cost you an extra
call in the failure case, but it can never silently leave a chat with **no summary**.

---

## 7. Quick reference

### Commands

| Command | What it does |
|---|---|
| `npm run probe:combined-memory` | The A/B test (5 runs × 3 fixtures). Spends a few cents. |
| `PROBE_RUNS=10 npm run probe:combined-memory` | Same, more samples. |
| `npm run test:memory` | The deterministic memory test suite (free, no network). Now runs in CI. |
| `npm run test:memory:cogate` | Route-level end-to-end check of the co-gate + combined behavior (free, boots a local server). |

### Where things live

| Thing | File |
|---|---|
| The `memoryCombinedPass` setting | `src/lib/settings/settings-schema.ts` (schema) + `src/lib/settings/settings.ts` (`ADMIN_SETTING_KEYS` — it's an instance setting) |
| The shared skip/write gate | `src/lib/memory/memory-maintenance.ts` (`combinedOwnsSummary`) |
| Memory-cost dashboard query | `src/lib/analytics/admin-analytics.ts` (`memoryMaintenance`) |
| Extraction-health telemetry | `src/lib/analytics/analytics-events.ts` (`memoryExtractionStats`) |
| The shared cadence boundary | `src/lib/memory/memory-maintenance.ts` |
| The extractor + combined pass | `src/lib/entity-extraction/index.ts` |
| The A/B test | `scripts/combined-memory-probe.ts` |
| Deep technical write-up | `docs/architecture/memory.md`, `docs/archive/memory/memory-extraction-improvements.md` (Concern 6) |

### Reminders

- **Deploy** this to get any of it in production (merged ≠ deployed). No new env vars
  or migrations — a normal code deploy.
- `memoryCombinedPass` ships **off**; production is unchanged until you enable it.
- The `admin@char.dev` password was temporarily changed during the dashboard
  verification (the value was shared with you directly, not stored here) — rotate it
  to a fresh password when convenient.
