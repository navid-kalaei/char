# Vector memory is dead in every Docker image: `libonnxruntime.so.1` missing

**Status: FIXED on staging (2026-10-30, `f83db8653`). Prod is NOT fixed:** it still runs
its July image, so recall stays dead there until it's deployed. Before the fix, chat
long-term recall had never worked in a built image we could inspect. Local dev was never
affected. Everything below was checked on the live host on the date above.

## The error

```
[vector-memory] query error Error: Failed to load external module
@huggingface/transformers-31f28a0eb9b916d1: Error: libonnxruntime.so.1: cannot
open shared object file: No such file or directory
```

## Root cause

The Docker runtime image copies only `.next/standalone`, and Next's file tracing
decides what goes in it. For `onnxruntime-node` 1.21.0 that leaves out the shared
libraries next to the native binding:

| File in `bin/napi-v3/linux/x64/` | npm package | Image |
| --- | --- | --- |
| `onnxruntime_binding.node` | yes | yes |
| `libonnxruntime.so.1` | yes | **no** |
| `libonnxruntime.so.1.21.0` | yes | **no** |
| `libonnxruntime_providers_shared.so` | yes | **no** |

The evidence fits tracing following the `.node` file but not the `.so` files,
which the operating system's loader opens later. `serverExternalPackages` in
`next.config.mjs` only keeps the package out of the bundle, and there is no
`outputFileTracingIncludes` to add the libraries.

## How it was proven

Two throwaway containers from `char-app:staging-7df71014dab0`, each loading the
real pipeline (`Xenova/all-MiniLM-L6-v2`, `dtype: "fp32"`):

- **As shipped:** fails with the error above.
- **With the three `.so` files from the npm tarball mounted beside the binding:**
  returns a 384-dimension embedding in 3.4 s, including the first model download.

So the missing files are the only break on the path to an embedding. Inserting
into or querying `vector_memory` was not exercised in that test.

## Impact and history

- **It predates the 2026-10-28 deploy.** The `.so` files are absent from every
  image checked: the deployed `7df71014d`, the previous `43f802f9a`, the two
  oldest retained staging images, and prod (built 2026-07-02).
- **Prod has logged it since at least 2026-07-05**, which is as far back as the
  usable logs go (the container started 2026-07-02):

  | Date | Failed queries |
  | --- | --- |
  | 2026-07-05 | 3 |
  | 2026-07-13 | 6 |
  | 2026-08-14 | 4 |
  | 2026-08-22 | 2 |
  | 2026-09-02 | 2 |
  | 2026-09-21 | 4 |
  | 2026-10-10 | 2 |

- **Likely start: 2026-06-23**, when native vector memory landed (`b1e7de4a5`);
  `output: 'standalone'` was already in place from `cd893fa51`. Deployments before
  2026-07-02 can't be confirmed, because those logs are gone.
- **No vectors exist:** `vector_memory` has 0 rows on staging (8 messages) and on
  prod (85 messages). Local dev has 1,672.
- **What users see:** nothing. Replies still arrive, but without recalled memories.
  Long chats quietly lose earlier context.

## When recall actually reaches the model

Fixing the library doesn't mean every turn gets memories. `compose()` only injects a
recalled message older than the oldest message still in verbatim history, so **a chat
that fits entirely in the context window never gets a memory block.**

| Window | Models (catalog, 2026-10-30) | Effect |
| --- | --- | --- |
| ~1,000,000 | `char-deep`, `char-deep-0813` (default), `char-flash` | effectively never injects |
| 200,000–520,000 | `char-glm`, `char-minimax`, `char-concept` | only very long chats |
| 131,072 | `char-prime`, `char-aion3`, `char-aion3-mini`, `char-cydonia` | long chats |
| 32,768 | `char-rp` | injects within about 30 messages of long prose |

So a test that asks about an old fact in a short chat, or on the default model, passes
without recall ever running, because the fact is still in history. Test on `char-rp`
with a fixture far bigger than its window.

`prompt:ab` on `char-rp` (2026-10-30), a real composed prompt with 2 injected memories
against the same prompt without the block, 16 samples each. The prompt came from a
synthetic 120-message fixture, not a real user's chat:

| | With block | Without |
| --- | --- | --- |
| Empty replies | 0/16 | 0/16 |
| Instruction leaks | 0/16 | 0/16 |
| `finish=length` | 0 | 1 |
| Replies with the codeword | 13/16 | 0/16 |

## Why nothing caught it

| Check | Why it missed |
| --- | --- |
| `embedder.test.ts` | mocks `@huggingface/transformers`, so the real library never loads |
| `test:vectors` | loads the real library, but from a full `node_modules` where the file exists |
| CI `docker-build` | runs `docker build` only and never starts the image |
| `smoke-release.mjs` | has no embedding or vector check |
| `/api/health` | doesn't touch the embedder |
| GlitchTip | `queryMemory` uses `console.warn` and returns `[]`, so it reports nothing (0 matching issues) |
| Local testing | recall works on a Mac, because `next dev` runs from full `node_modules` |

`queryMemory` returning `[]` on failure also makes "the library is missing" look
identical to "no memories found", which is the pattern `CLAUDE.md` rule 7 forbids.

**Staging had the same bug and no way to show it.** It has 2 chats and 8 messages.
Recall only uses messages older than the 6 most recent (`vectorProtectRecent`), and
its largest chat has 7 messages, so even working recall would add almost nothing
there. The only errors in the current container's logs are 6 lines from three
minutes on 2026-10-30 (05:29–05:31 UTC). Older containers' logs are gone.

## Local development

No action needed. `node_modules/onnxruntime-node/bin/napi-v3/darwin/arm64/` has
`libonnxruntime.1.21.0.dylib` beside the binding, and the real model returned an
embedding in 178 ms on 2026-10-30. A pass on a Mac says nothing about this bug:
only a test inside the built image can show it.

## The fix

1. **Trace the libraries in `next.config.mjs`,** by name. A `*.so*` glob doubled the
   image (579 MB to 1.2 GB) on the first attempt, because `npm ci`'s postinstall also
   downloads `libonnxruntime_providers_cuda.so` (343 MB), which a CPU-only host never
   loads. Only `libonnxruntime.so.1` and `libonnxruntime_providers_shared.so` are copied.

   **Memory, found on the first real backfill on staging:** `embedMany` ran a whole
   backfill slice as one padded batch, and ONNX keeps the arena it grew. The app stayed
   at about 4.2 GB resident after one 114-message import, on a 7.6 GB host shared with
   prod. Measured in a throwaway container on the same 114 messages:

   | Batch | Time | Memory after |
   | --- | --- | --- |
   | 114 | 34.6 s | 3,512 MB |
   | 8 | 14.0 s | 648 MB |
   | 1 | 16.2 s | 317 MB |
   | 114, `enableCpuMemArena: false` | 24.5 s | 336 MB (peak 3,072 MB) |

   `embedMany` now embeds one text at a time. The first vector's sampled values matched
   across all four runs.

2. **Make the failure visible.** Send the catches in
   `src/lib/memory/vector-memory.ts` through `reportError` instead of `console.warn`.
3. **Add a real embedding call to the release smoke test**, so a missing library
   fails the deploy. This is the check that was missing; the other suites can't see
   a file absent from the image.
4. **Verify in the built image, not locally:**

   ```bash
   docker exec <app-container> sh -c \
     'find /app/node_modules/onnxruntime-node -name "libonnx*"'   # expect 3 files
   ```

   Then send more than 6 messages in a chat and confirm `vector_memory` gains rows
   and the error stops.
5. **Index existing chats.** The backfill should pick them up once embeddings work,
   but confirm that after the deploy, especially on prod.

**Costs:** about 60 MB more in the image (579 MB to 639 MB). The model isn't in the image, so each new
deploy downloads it again on first use, and recall on a new deploy depends on Hugging
Face being reachable.

## Verified on staging (2026-10-30)

| Check | Result |
| --- | --- |
| Right build | `/api/health` reports `f83db8653129`; libraries present; image 639 MB |
| The deploy gate catches the bug | same import on the old `7df71014d` image exits 1 with the original error |
| Insert | imported fixture chat: `vector_backfill` done, 116/116 and 118/118 rows |
| Live insert on a turn | a real turn added 1 row (116 to 117) |
| Query | real turns, no `[vector-memory]` log lines in the app's logs |
| **Recall end to end** | on `char-rp`, a reply contained `BLUEHERON-7741` from a message outside verbatim history, while the summary was empty and the memory book had 0 mentions of it |
| Memory | 317 MiB before, about 630 MiB after a backfill, about 835 MiB after real turns |
| Purge | deleting a fixture chat took its rows to 0 |

**Not covered live:** a real failure reaching GlitchTip (unit test only). The recall proof
is one reply out of the two `char-rp` turns that reached the model; the rate comes from
the local `prompt:ab` above (13/16). Memory wasn't measured under prod's load.

## Related bug found, FIXED 2026-11-02: `char-rp` overflows near its window

Long chats on `char-rp` get `400 context_overflow` from the provider, shown to the user as
"This conversation is too long". Our estimate said 24,121 tokens where the provider counted
24,904 (about 3% low), and 24,904 + the 8,192 reply is over the 32,768 window. **Recall is
not the cause:** the same turn failed the same way with `vectorMemoryEnabled: false`. The
composer fills history right up to its budget with no margin for that error.

**Root cause and fix (2026-11-02).** Our Llama-3 count is exact (it matches the model's own HF
tokenizer on every message of a 263-message chat). The 400 comes from OpenRouter, which
pre-flights `prompt + max_tokens ≤ window` with its own estimator before any host sees the
request: 1.050× our count at 8k, 1.046× at 16k, 1.045× at 24k. The budget now keeps 6 % of
`C − R` free on top of the tokenizer margin (`PROVIDER_ESTIMATE_HEADROOM` / `inputMargin` in
`context-budget.ts`; the task executor too). Verified on the real composed prompt of the
longest dev chat: old budget (24,370 ours) → 400, "25493 of text input"; new budget (22,679)
→ accepted, and `prompt:ab --model char-rp --max-tokens 8192 --n 16` → 0/16 empty, 0/16 leaks,
finish 16× `stop`. Pinned by `test:context-budget`.

## Open questions

- **Prod shows query errors but no insert errors**, although one prod chat has 21 messages,
  which should have triggered an insert. The July image may have a different insert path;
  this is unconfirmed. Check inserts as well as queries when prod is deployed.
- **A chat's first turn after the fix indexes its whole unindexed history inline**, in the
  request (`recallMemories`), at about 140 ms per message on staging. Prod's longest chat is
  21 messages, so that's about 3 s once, but confirm no prod chat has grown much longer.
- **`summarised_through` advanced to 124 with an empty `summary`** on the `char-rp` fixture
  chat. History was still sent verbatim, so nothing visibly broke. Not investigated.
