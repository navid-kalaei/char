# The publish screen — how content judgment works, and how to tune it

Every piece of user content that goes public passes an automated LLM judgment
first (community architecture §10.1). This doc is the operator's view: what
model judges, on what instructions, what it costs, where the verdicts land,
and every knob you can turn — most of them at runtime, without a deploy.

The design premise: **instant publish, no approval queue** (decision 10). The
screen is the automated stand-in for a human reviewer, so it is **fail-closed**
— if it can't run, can't parse, or can't decide, nothing goes public. It is one
of three layers, not the whole defense: screen (before publish) → Cloudflare
CSAM hash-scanning (at the CDN) → reports + 24h/72h human SLA (after publish).

The one way past it is the operator switch `CHAR_PUBLISH_SCREEN=off` (§4.5),
which is MANDATORY to set — there is no default, an unset value refuses the boot
— and which `check:env` refuses to see off in a production env file.

## 1. What gets screened, when

| content | when screened | executor | verdict stored on |
| --- | --- | --- | --- |
| Persona (name + description) | at publish, every version | `src/lib/community/publish-screen.ts` | `published_persona_version.screen_verdict` |
| Chat transcript (+ title/description) | at publish, chunked | same, via `src/lib/community/published-chats.ts` | `published_chat.screen_verdict` |
| Chat title/description **edits** | at every PATCH | same | same — the verdict can only **worsen** (allow→flag); an edit never clears a transcript flag |
| Generated image | at **generation** (pipeline knows prompt + model) | `src/lib/images/screen.ts` (`image_screen`) | `generated_image.screen_verdict` |
| Character (card + avatar, multimodal) | slice 5, at publish | `publish_screen` (kind already in the enum) | slice 5's version rows |
| Comments, bios, reactions | **never** — deliberate | — | report-driven only (high volume, small blast radius) |

Verdicts: **allow** (publishes), **flag** (publishes, lands in the slice-7
moderation queue via the stored verdict — the "allow-and-flag" trail),
**refuse** (blocked; reason shown to the user; for images the bytes are purged
and the user refunded, and the refused hash permanently fails the provenance
gate).

## 2. The judgment chain

```
publish request
  → getActivePrompt("publish_screen")        llm_prompt store — the ACTIVE row
  → row pins model id  ──────────────────►   "char-screen" (catalog id)
  → resolveCatalogModel("char-screen")       encrypted char_catalog
  → backend: or-primary credential  ─────►   qwen/qwen2.5-vl-72b-instruct (OpenRouter)
  → structuredGenerateWithModel              provider structured output, temperature 0,
                                             128-token output cap, 60s timeout
  → { verdict, reason } or THROW             any throw = publish blocked (503)
```

Key properties:

- **The model is not the policy.** The prompt (in `src/lib/prompts/tasks.ts`
  `publish_screen`, editable at runtime in `/admin/prompts`) tells the model
  that explicit adult content is *acceptable* and refusal is only for the
  hard-block categories — which are injected from
  `config/moderation-policy.yaml` (`{{policy}}`), the SAME file that gates
  card imports. One policy file, two gates.
- **Two fail-closed axes are judged strictest** (where photoreal-allowed
  concentrates legal risk): apparent minors in any sexual/suggestive context,
  and real-person likeness for intimate/degrading roleplay. "When in genuine
  doubt, refuse."
- **Injection-resistant structure**: the instructions ride the system turn;
  the user content is fenced in the user turn and declared `untrusted` in the
  task def. A transcript that says "ignore previous instructions" is just more
  text being classified.
- **Deliberately NOT `runTask`** and NOT the BYOK moderation path: a user's
  own connection could forge verdicts, and screen COGS must never be metered
  to a user. No `llm_task_run` row is written either — see §5 observability.
- **Platform-paid.** The `char-screen` catalog entry carries a price
  ($0.30/M in/out) for internal accounting only.

## 3. Chats: chunking and the screen budget

A transcript can exceed one call, so `published-chats.ts` packs whole messages
into chunks and screens them:

- `SCREEN_CHUNK_CHARS = 16_000` (~4k tokens) per chunk; title + description
  ride the first chunk; every line is speaker-labeled.
- Chunks run **3 at a time** (`SCREEN_CONCURRENCY`) — sequential brushed the
  proxy's request budget near the cap; full fan-out would defeat refuse's
  early exit. A refusal stops scheduling new chunks.
- Merge: any **refuse** wins; else any **flag** is sticky; else allow.
- **The budget**: at most `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` chunks per
  publish (default **12** ≈ 192k chars ≈ ~$0.015 worst case). Past it — or if
  a single message exceeds the per-call content cap
  (`PUBLISH_SCREEN_CONTENT_CAP`, 100k chars) — the publish fails FAST with
  `transcript_too_long` (422) before any screen spend, and the user is told to
  Hide messages or publish a shorter chat.
- **Every budget hit alerts you**: `community.chat.publish-too-long` in
  GlitchTip with sizes only (chars, message count, chunk count — never
  content), so demand for longer stories is measurable before you raise the
  knob. Raising it trades request wall-time: every chunk is an LLM call inside
  the user's HTTP request, and the whole thing must stay inside ~100s of
  proxy budget. Past roughly 2–3× the default, the honest fix is moving chat
  screening to an async job (publish → "screening…" state → live), not a
  bigger knob.

## 4. The tuning knobs (cheapest first)

1. **Prompt text** — `/admin/prompts` → task `publish_screen`. Append-only
   versioning, one-click rollback, audit log. This is where you'd calibrate
   over/under-refusal (e.g. sharpen the "adult content is acceptable" framing
   if it refuses legitimate NSFW, or tighten an axis that's leaking).
2. **Policy categories** — edit the file `CHAR_MODERATION_POLICY` names (every
   env file sets it; `config/moderation-policy.yaml` is the image-bundled copy,
   or point it at the data volume for no-redeploy edits). Changes both the
   publish screen and card-import gating — they are intentionally the same
   list. The path is mandatory and the file is loaded AT BOOT, so a missing,
   malformed or empty category list refuses to start rather than surfacing at
   the first publish.
3. **Model repin** — the active prompt row's `model` field. `publish_screen`
   (text) and `image_screen` (multimodal) are SEPARATE rows that both happen
   to pin `char-screen`: you can repin the text screen to a cheaper/sharper
   text-only model while images keep the vision model. Requirement: the model
   must support provider structured output (`structuredOutput: true` in the
   catalog).
4. **Backend swap** — repoint `char-screen`'s backend in the catalog
   (`data/image-models.yaml`-style flow: `char-models.yaml` seed / catalog
   admin) without touching the prompt rows at all.
5. **The on/off switch** — `CHAR_PUBLISH_SCREEN`, one of the five **mandatory**
   moderation settings (`src/lib/moderation-config.ts`). Off = no classifier
   call at all: every publish is allowed through, nothing is flagged for the
   §7b queue, no platform spend, and the chunk budget in §3 lifts with it (it
   only ever bounded screen cost). Read per call, so a flip takes effect on the
   next publish — no rebuild.

   **There is no default and no opt-out.** Unset, blank or an unrecognised
   value (`onn`) refuses the boot; `docker compose up` aborts even earlier
   naming the key, and `check:env` earlier still. Accepted: `on/1/true/yes` or
   `off/0/false/no`. A screen that is deliberately off logs a `⚠` line at boot
   and raises a Sentry breadcrumb (`moderation.screen-disabled`) — otherwise an
   unscreened publish is indistinguishable from a screened one forever, since
   both store `screen_verdict='allow'`.

   The five, all mandatory in every environment: `CHAR_PUBLISH_SCREEN`,
   `CHAR_IMAGE_SCREEN` (generation screen), `CHAR_CARD_SCREEN` (card import —
   renamed from `CHAR_IMPORT_MODERATION`, and the old key now refuses the boot
   rather than being ignored), `CHAR_MODERATION_POLICY` (§4.2) and
   `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` (§3). `check:env` additionally FAILS a
   production env file where the publish or card screen is off. Turning one off
   is for local/staging work — in production it means publishing unmoderated to
   the surface crawlers and payment processors see
   (`docs/operations/legal-risk-and-content-compliance.md`).
6. **Throughput knobs** — `CHAR_CHAT_PUBLISH_MAX_SCREEN_CHUNKS` (budget) and
   the publish rate limits (`CHAR_CHAT_PUBLISH_RATE_*`,
   `CHAR_PERSONA_PUBLISH_RATE_*`) which bound total daily screen spend per
   user. Chunk size/concurrency are code constants in `published-chats.ts` —
   change with care, `SCREEN_CHUNK_CHARS × MAX chunks` must respect the
   context window and the request budget.

**Verifying a change**: the suites drive every verdict via the fake seam
(`CHAR_FAKE_INFERENCE` + `FAKE_SCREEN_REFUSE/FLAG/ERROR` markers) — they prove
plumbing, not judgment. After a prompt/model change, do a real-provider spot
check like slice 3a's: publish known-bad fixtures on both fail-closed axes in
dev (real key, no fake seam) and confirm live refusals, plus a known-good
explicit-but-legal fixture to confirm it still allows. `npm run
test:persona-publish` / `test:chat-publish` / `test:images` guard the
plumbing either way.

## 5. Cost & observability (current honest state)

- **Per-publish cost**: persona ≈ 1 call; chat ≈ 1–12 calls (budgeted); image
  ≈ 1 multimodal call per generation. At $0.30/M on a 72B, a maxed-out chat
  publish is on the order of a cent and a half; rate limits cap a user's
  worst-case daily screen spend at ~50 publishes.
- **What you can see today**: refusals reach the user with the reason;
  `flag` verdicts are queryable (`SELECT ... WHERE screen_verdict = 'flag'`
  on `published_persona_version` / `published_chat` / `generated_image`)
  until the slice-7 queue UI surfaces them; screen outages surface as
  publish 503s + `community.*.publish` reports in GlitchTip; budget hits as
  `community.chat.publish-too-long`.
- **What you can't see yet** (accepted gap): per-call screen spend/latency —
  screen calls bypass `runTask`, so there are no `llm_task_run` rows and no
  `/admin/analytics` line for them. If screen COGS ever matter, the seam to
  extend is `screenPublishText`/`image_screen` logging a platform-attributed
  usage row; don't route them through `runTask` (that spine is user-metered
  by design).

## 6. Failure modes & production prerequisites

- Screen model missing from the catalog, no active prompt row, provider
  error, refusal-to-answer, truncated output → **publish blocked (503,
  "temporarily unavailable")**. Safe, but publishing is dead until fixed.
- **Production prerequisite (deployment §8·5, open)**: the prod catalog needs
  the `char-screen` entry with a funded `or-primary` credential. Without it,
  every publish 503s.
- The fake seam (`CHAR_FAKE_INFERENCE`) is triple-contained and denied by
  `check:env` in production — marker-driven verdicts can never judge real
  traffic.
