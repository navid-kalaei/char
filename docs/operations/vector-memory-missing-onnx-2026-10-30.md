# Vector memory is dead in every Docker image: `libonnxruntime.so.1` missing

**Status: fix on branch `fix/vector-memory-onnx`, staging verification in progress
(found 2026-10-30).** Chat long-term recall has never worked in a built image we can
inspect, on staging or on prod. Local dev is not affected. Everything below was checked
on the live host on the date above, except where marked untested.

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

1. **Trace the libraries in `next.config.mjs`.** This exact line is **untested**.
   The container test proved the files fix it, not that this glob copies them, so
   confirm it with a real image build (step 4):

   ```js
   outputFileTracingIncludes: {
     "/**/*": ["./node_modules/onnxruntime-node/bin/napi-v3/linux/x64/*.so*"],
   },
   ```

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

**Costs:** about 44 MB more in the image (`.so.1` and `.so.1.21.0` are two full copies). The model isn't in the image, so each new
deploy downloads it again on first use, and recall on a new deploy depends on
Hugging Face being reachable.

## Open questions

- **Prod shows query errors but no insert errors**, although one prod chat has 21
  messages, which should have triggered an insert. The July image may have a
  different insert path; this is unconfirmed. Check inserts as well as queries when
  verifying the fix.
