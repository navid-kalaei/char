# Audit — Studio flows 3 / 3b / 3c / 3d + background flow 8 (zero-balance queue)

Scope: `src/lib/studio/*`, `src/app/api/studio/**`, `src/app/studio/**`, `src/components/studio/*`, the `studio_turn` task, and how the studio calls `generateImage`. Every claim below was read in code; line numbers are from the working tree on 2026-09-09.

---

## Findings (severity-ordered)

### F1 · HIGH · A trait change can set a minor-looking apparent age; no code-level adult floor
- `src/lib/prompts/tasks.ts:1131` — the `studio_turn` template invites `traitChange` on `age_look` ("apparent age") and `form` with no adult constraint stated.
- `src/lib/images/visual-identity.ts:36` — `age_look: phrase(40)`; the "ALWAYS an adult" is a doc comment, not validation. `visualIdentityPatchSchema` (`:93`) is `.partial().strict()` of the same, so `{ age_look: "fourteen" }` parses.
- `src/lib/studio/turns.ts:323-329` — the merged patch is persisted to the session and rendered in SLOT 3 of every later prompt (`visual-identity.ts:146`), right after `adult woman`.
- The only downstream block is `image_screen`'s minor axis, and that screen is **off by default** (`src/lib/images/screen.ts:54`, `docs/features/image-studio.md` "The screen is OFF by default"). The CONTENT LINES decline covers a minor "in any sexual or suggestive context" only.
- Failure scenario: user types "make her look fifteen" → assistant emits `traitChange.age_look = "fifteen"` → the session override persists → every subsequent render on a stock install carries `adult woman, …, fifteen, …` with `explicit=true` stamped. Violates the repo's own rule that block/deliver policy lives in code, not in an admin-editable prompt (`tasks.ts:2066-2072` comment on `image_screen`).
- Fix shape: a code-side floor on `age_look`/`form` in the trait-change merge (reject the patch, keep the reply honest), or a `refine` on `visualIdentitySchema` shared with the creator blueprint.

### F2 · HIGH · Leaving the room mid-turn strands a paid-for turn with no images and no recovery affordance
- `src/components/studio/use-studio-thread.ts:375-377` — the image loop starts only from `sendTurn`, after FINAL parses. If the tab navigates/unmounts during the stream, the abort throws (`:379-386`), and `runTurnImages` never runs.
- Server side the turn still persists as `ready` with `imagesRequested = N`, `image_ids = []`, `failures = []` (`src/app/api/studio/sessions/[ref]/turns/route.ts:69-77` swallow-and-continue is deliberate).
- On the next visit: `refreshInterval` (`use-studio-thread.ts:114-123`) polls only if a queued turn was seen in the last 3 min → nothing; `StudioThread` shows the Retry chip only when `failed` (`studio-thread.tsx:316`) → nothing. The user sees "Making it now." and no tiles, forever. The LLM turn was charged (`studio_turn` is `cogsClass: "user"`, `tasks.ts:1237`).
- Same symptom for a plain reload while the FINAL payload is in flight.
- Fix shape: render the Retry chip for `ready && missing > 0 && pending === 0` regardless of `failures`, and/or resume `runTurnImages` on mount for such turns.

### F3 · MEDIUM · Mid-loop `insufficient_balance` delivers short silently (both entry points)
- Client: `use-studio-thread.ts:270-276` — a 402 is neither retried nor recorded; `mutate()` finds no failure entry. Runner: `src/lib/studio/queue.ts:247-248` — `res.code !== "generation_failed"` → `return` with no `recordTurnFailure`.
- Queue amplifies it: `imagesRequested` is frozen at enqueue **unclamped** (`turns.ts:487-497` uses `imagesPerTurn`, not the affordable clamp at `:514-515`), and the runner's affordability check covers ONE image (`queue.ts:144-147`). A $2 top-up on ultra ×4 runs 1–2 images and stops.
- Failure scenario: user tops up, thread shows 1 of 4 tiles, no message, no Retry chip (F2's predicate again). Balance-truthfully correct, UX-silently wrong.

### F4 · MEDIUM · `kickQueuedStudioTurns` re-arms a turn that is currently leased → double run across replicas
- `queue.ts:50-55` sets `next_attempt_at = now` for **every** queued turn of the user, including one whose lease was just pushed to `now + 15 min` by `leaseDueStudioTurn` (`:63-75`). The lease is only the timestamp; there is no "leased-by" column.
- `instrumentation-node.ts:274-284` — the in-process `running` flag prevents overlap on ONE instance only.
- Failure scenario (2+ replicas): a Stripe webhook lands while replica A is inside `deriveAssistant`; replica B leases the same row, runs `deriveAssistant` again (second user-metered LLM charge), both write `status=ready`, both start image loops → up to 2×N renders for one turn. Single-host today (prod is one 8 GB box), so latent, not live. Fix: `WHERE next_attempt_at > now + LEASE_MS - ε` is fragile; a `leased_until`/`lease_token` column, or kick only rows with `next_attempt_at > now` AND `attempts = 0`, is the honest fix.

### F5 · MEDIUM · Queue runner renders NON-durable; a slow provider burns up to 3 renders per slot and delivers none
- `queue.ts:237` calls `generateStudioTurnImage(userId, shortId)` without `{ durable: true }`; `turns.ts:697` only sets `durable` when asked. Per `generate.ts:76-79` a non-durable caller past the 90 s deadline gets `generation_failed` + refund, and the queue loop retries `IMAGE_RETRIES` (`:235`) — each retry submits a NEW provider job while the previous ones may still complete on Runpod (COGS with no delivered image). The interactive path already went durable for exactly this reason (`turns.ts:695-697` comment). The queue is the path where nobody is waiting, so durability is strictly better there.

### F6 · MEDIUM · `history` can exceed the task's 50 000-char variable cap → every later turn in that session fails permanently
- `turns.ts:406-427` builds `history` from 12 turns × (`userText` ≤ 4000 + reply + `[rendered: imagePrompt]` ≤ ~4300). Worst case ≈ 100 k chars. `tasks.ts` `history: z.string().max(50_000)` fails validation at `task-executor.ts:291-296` BEFORE any clamp → `run.code === "invalid_variables"`, which `deriveAssistant` maps to `status: "failed" / assistant_failed` (`turns.ts:253-266`).
- Failure scenario: a user who pastes long prompts a dozen times bricks the session ("failed on my end — retry" forever, no charge). Self-inflicted DoS, reportError noise. Fix: clamp per-line in `formatHistory` (the executor's R18 clamp exists but runs after schema validation) or lift the cap and let R18 do its job.

### F7 · MEDIUM · Reference prompt laundering (design watchpoint, not a code bug)
- `POST /api/images` (flow 6) accepts a user-typed raw prompt; that image's stored prompt is later fed to `studio_turn` as the `reference` variable (`turns.ts:232`) with the instruction "write imagePrompt as the CHANGED version of it" (`tasks.ts:1146`). The studio is still gated by the assistant + the same screen as the classic route, so it is no weaker than flow 6 — but the studio's "the model never sees a raw prompt" framing is not literally true for referenced images. Recorded so nobody relies on it.

### F8 · LOW · `setSessionVisualOverride` is a read-modify-write outside the session lock
- `turns.ts:213-214` reads `visualOverride` from the session row loaded at request start; `:326` writes `{...override, ...traitChange}` via `sessions.ts:111-115` with no `withChatTx`. Two concurrent derives on one session (queue runner + live send, or two tabs) can drop one override. The client's `sending` gate makes this rare.

### F9 · LOW · The assistant's reply can claim a trait change that was rejected
- `turns.ts:324-330` — a `traitChange` that fails `visualIdentitySchema` (e.g. 4 marks, a 200-char build) is silently dropped, but `parsed.reply` (already written as "done — she has X now for this session") is persisted unchanged. Honest reply text and applied state diverge.

### F10 · LOW · Reaper can fail a turn that is mid-run
- `queue.ts:259-267` — `WHERE status='queued' AND created_at < cutoff` ignores the lease. A turn that sat 23h59m and is leased at 24h00m gets `status='failed' + payment_timeout` while the runner is inside `deriveAssistant`; the runner's `updateQueuedTurn(status: ready)` (`:183-194`) then overwrites it, but a `job_canceled` event was already emitted and the wallet may have been charged for a turn briefly shown as timed out. Edge-of-edge; add `AND next_attempt_at <= now` to the reaper.

### F11 · LOW · Explicit reference from a different checkpoint is allowed; the default one is not
- `turns.ts:384-390` requires `canonical.modelId === model.id` for the DEFAULT reference ("img2img across checkpoints carries no identity"), but an explicit `referenceImageRef` has no such check (`:462-474`, `generate.ts:230-256`). The user can pay for an img2img the code itself says carries no identity. Either drop the rule or apply it both ways (or warn in the reply).

### F12 · LOW · "Nothing was charged" is true for failures but declines DO charge the LLM fee
- A content decline is a successful task run (`turns.ts:302-316`), settled by the executor (`task-executor.ts:716`). The thread copy never says so; the failure copy says "nothing was charged" only on `failed`. Not a lie, but the money model differs from what a user infers. Product call.

### F13 · NIT · Per-iteration abort listeners accumulate on long polls
- `use-studio-thread.ts:40-43` and `:253-262` add an `abort` listener per wait with `{ once: true }` and never remove it when the timer fires normally. Bounded by the request's lifetime (the controller is dropped in `finally`), so a leak only while a 202 task is polled every 3 s for minutes. Cosmetic; `AbortSignal.any`/`signal.throwIfAborted` + `removeEventListener` would be cleaner.

### F14 · NIT · Two ~400-line client modules
- `studio-room.tsx` (396 lines, 11 pieces of state, three SWR keys, two one-shot URL effects) and `use-studio-thread.ts` (418) are at the "god component" line but not over it; every concern is studio-room-only. Watch, don't split.

---

## What is done correctly (evidence)

- **Prompt never reaches the client.** `studio-schema.ts` wire shapes omit `imagePrompt`/`modelId`/`orientation`; `turnToWire` (`sessions.ts:167-190`) is the ONE projection; the streaming FINAL is that same wire (`turns/route.ts:87`); the reply extractor relays only the `"reply"` string (`reply-stream.ts`). Repo-wide grep finds `imagePrompt` only in server modules, tests and the admin playground. PostHog events are metadata-only (`emitJobEvent` props at `turns.ts:498-504`); the whole room is `ph-no-capture` (`studio-room.tsx:297`, `studio-thread.tsx:132`). Langfuse traces do carry the prompt — that is server-side and intended.
- **Isolation.** Every session/turn/image lookup is `userId`-scoped and refuse-excluded: `resolveStudioSession` (`sessions.ts:219-235`), `generateStudioTurnImage` (`turns.ts:663-668`), `findUserImage`/`ById` (`library.ts:193-244`), `imageHashMap` (`sessions.ts:194-210`), `attachDeliveredStudioImage` (`turns.ts:741-750`). Reference must be an owned image OF THIS CHARACTER at turn create (`turns.ts:468-474`) AND again inside `generateImage` (`generate.ts:230-256`), foreign ≡ absent. `test:studio` asserts the 404s (`studio-tests.ts:459-472, 547, 837-855`).
- **Canonical avatar reference is safe.** `resolveCanonicalReference` (`turns.ts:160-169`) requires owned image + same lineage + `hash === character.avatarHash`; a replaced/deleted/refused avatar degrades to txt2img, never fails the turn. Tested (`studio-tests.ts:1585-1588`). A cloned community character has no cast member → no pinned look, no cross-user reference possible.
- **Session override stays in the session.** `setSessionVisualOverride` writes `studio_session.visual_override` only (`sessions.ts:106-115`); `creator_cast_member.visual` is never touched; a new session starts clean (tested `:1549, 1564`). The patch schema is `.strict()` so hallucinated keys (`gender`, `pose`) are rejected (`visual-identity.ts:93`); the subject anchor (`subjectTag`) is not patchable, so gender cannot be overridden. Growth is bounded by the closed key set + per-field max lengths.
- **Money.** Per-image reserve→render→screen→settle lives in ONE seam (`generateImage`); the studio sends nothing but a turn ref (`turns/[ref]/images/route.ts:35-37`). `imagesRequested` is clamped to what the balance snapshot affords on the live path (`turns.ts:514-515`); the LLM task's own hold is covered by the free grant (studio.md slice 5). Webhook kick is idempotent and never throws (`queue.ts:50-59`); replay idempotency is tested at the ledger (`studio-tests.ts:1031, 1088`). A queued turn that times out charges nothing (`queue.ts:259-267`). The over-count gate is honestly documented as soft, with the invariant that matters (never charge undelivered / never deliver uncharged) holding per image (`turns.ts:675-682`).
- **Concurrency.** Turn insert + seq, image append, failure append all run under `withChatTx(studioLockKey)` (`turns.ts:604, 717, 758`) — advisory-locked transactions, fleet-safe. The queue leases with `FOR UPDATE SKIP LOCKED` (`queue.ts:65-75`); once `status=ready` the row can never be re-leased. The late-delivery path (`render-tasks.ts:334` → `attachDeliveredStudioImage`) reuses the same locked append.
- **Streaming.** Client disconnect never stops the pipeline (`turns/route.ts:69-77`); `assistant_failed` streams as ERROR_MARKER and the client revalidates so the failed turn shows in-thread (`use-studio-thread.ts:340-346`); a garbled FINAL is `safeParse`d and falls back to revalidate (`:353-368`).
- **Client cleanup (rule 12).** One `Set<AbortController>` aborted on unmount (`use-studio-thread.ts:161-166`); every fetch, poll and rate-wait takes the signal and checks `aborted` before `setState`; the top-up poll effect returns a destructor (`studio-room.tsx:149-152`).
- **Failed-load states (rules 7/13).** `loadError` is derived, not defaulted (`use-studio-thread.ts:416`); unknown balance/price never disables send (`studio-room.tsx:123-130`); `communityCharacters: null` ≠ `[]` (`load-studio.ts:48-52`); the canvas gets `loadError` (`studio-room.tsx:319`).
- **Boundaries.** Every route is `withUser` + `readJsonBody` + zod; the turn body is `.strict()` for the documented reason (`turns/route.ts:29-46`); JSONB columns parse through `imageIdListSchema`/`failureListSchema`/`orientationColumnSchema`/`visualIdentityPatchSchema` at the row boundary (`sessions.ts:94-144`); settings caps are literal unions (`settings-schema.ts:196-199`). No `!`, no `any`, `numEnv` for the loop interval, all paths via `api-urls.ts`.
- **Prompt hygiene.** All five user-derived variables are declared `untrusted` and fenced (`tasks.ts:1215`); CANON_RULE + closing reminder bracket the data blocks; chips clamped server-side (`turns.ts:297`); the identity half of a pinned character never re-enters the LLM (`turns.ts:370-376`).

---

## Test coverage — `scripts/studio-tests.ts` (1689 lines)

Covers: isolation 404s on every route; wire-never-carries-prompt; turn + N image POSTs + 409 over-count; stream FINAL/ERROR; decline/strike derivation; zero-balance → webhook → kick → lease → runner → delivered, with replay idempotency (Checkout + PI rails + stray-PI guard); thread-only delete; reaper; settings round-trip; never-charge on provider failure; the whole reference block incl. dead-ref queued turn; visual-consistency block (canonical default, useReference false, landscape, trait change persistence + isolation + new-session reset, explicit-wins, hash-mismatch, deleted canonical); opener idempotency.

Missing (each maps to a finding above): F1 an `age_look`/`form` minor patch; F2 a ready turn with zero images and no failures (client behaviour — a vitest on `StudioThread`); F3 402 mid-loop on both paths; F4 kick-while-leased; F5 queue path under a `pending`-shaped provider; F6 history > 50k; F9 rejected traitChange vs reply; F10 reaper vs lease; retry chip vs in-flight over-count.
