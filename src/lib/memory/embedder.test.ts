import { describe, expect, it, vi } from "vitest";

// Guard: a failed first model load must NOT be cached. Before 2026-10-16 the
// memoised pipeline promise kept its rejection forever, so one network blip or
// OOM during the ~23 MB download made every later embed() fail until restart.

const pipeline = vi.fn<() => Promise<unknown>>();
vi.mock("@huggingface/transformers", () => ({ pipeline }));

const fakeExtractor = async (texts: string | string[]) => ({
  tolist: () => (Array.isArray(texts) ? texts : [texts]).map(() => [0.6, 0.8]),
});

describe("embedder pipeline memo", () => {
  it("retries the model load after a failure, then memoises the success", async () => {
    pipeline.mockRejectedValueOnce(new Error("fetch failed")).mockResolvedValue(fakeExtractor);
    const { embed } = await import("./embedder");

    await expect(embed("a")).rejects.toThrow("fetch failed");
    // Second call must try the load AGAIN rather than replay the cached rejection.
    await expect(embed("b")).resolves.toEqual([0.6, 0.8]);
    // …and a third call reuses the now-good pipeline (no third load).
    await expect(embed("c")).resolves.toEqual([0.6, 0.8]);
    expect(pipeline).toHaveBeenCalledTimes(2);
  });
});
