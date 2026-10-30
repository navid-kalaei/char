// Local embedding model — Phase 3 of the SillyTavern decoupling
// (docs/archive/sillytavern-decoupling/st-decoupling-and-character-storage.md §5c). Runs in-process via
// @huggingface/transformers (ONNX), so embeddings need no API key and no extra
// service — matching ST's on-by-default local embedder. The model is downloaded
// once on first use and cached on disk by the library.
//
// Model: Xenova/all-MiniLM-L6-v2 — 384-dim sentence embeddings, ~23MB, fast.
// ONE model for the whole index (mixing models breaks cosine recall). If this
// id ever changes, every stored vector must be reindexed (vectorIndexedThrough
// drives lazy re-embedding) — see §4a.

const EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";

// The pipeline is heavy to construct (loads/initialises the ONNX model), so it's
// built once and reused. `unknown` typing avoids leaking the lib's types across
// the module boundary; we only call it as a function.
type FeatureExtractor = (
  text: string | string[],
  opts: { pooling: "mean"; normalize: boolean }
) => Promise<{ tolist: () => number[][] }>;

let pipePromise: Promise<FeatureExtractor> | null = null;

async function getPipeline(): Promise<FeatureExtractor> {
  if (!pipePromise) {
    pipePromise = (async () => {
      // Dynamic import keeps the heavy native dep out of any module that merely
      // imports types from here, and out of the edge/runtime graph until needed.
      const { pipeline } = await import("@huggingface/transformers");
      // The assertion looks redundant but is load-bearing: without it tsc gives up
      // on transformers' pipeline() overload union with TS2590 ("union type too
      // complex to represent").
      // fp32 is what the stored vectors were computed with; a quantized dtype would
      // silently shift every new embedding away from them. Explicit also silences
      // transformers' "dtype not specified" boot log.
      return (await pipeline("feature-extraction", EMBED_MODEL, { dtype: "fp32" })) as unknown as FeatureExtractor;
    })().catch((err: unknown) => {
      // Never cache a failure: a one-off import/download error (network blip, an
      // OOM during model load under host memory pressure) would otherwise make
      // EVERY later embed() reject with the same stale error until restart — the
      // same latched-state bug as the stuck `running` flag in the background
      // ticks (2026-10-16). Same pattern as runMigrations' `ran = null`.
      pipePromise = null;
      throw err;
    });
  }
  return pipePromise;
}

/** Embed one text → a normalized 384-dim vector. */
export async function embed(text: string): Promise<number[]> {
  const [v] = await embedMany([text]);
  if (!v) throw new Error("Embedding produced no vector.");
  return v;
}

/** Embed many texts → normalized 384-dim vectors (mean-pooled, unit length). */
export async function embedMany(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extractor = await getPipeline();
  // One at a time, never one padded batch: ONNX keeps the arena a batch grew, so a
  // 114-message backfill held 3.5 GB for the life of the process (317 MB this way, and
  // twice as fast). The awaits also let the event loop breathe between messages.
  const vectors: number[][] = [];
  for (const text of texts) {
    const out = await extractor([text], { pooling: "mean", normalize: true });
    const [vector] = out.tolist();
    if (!vector) throw new Error("Embedding produced no vector.");
    vectors.push(vector);
  }
  return vectors;
}
