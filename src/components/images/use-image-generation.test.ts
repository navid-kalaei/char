// The 202 path of the shared engine (audit CH-L5): a task-delivered image
// reaches `onDelivered` in the SAME shape as a sync one — hash and the
// classifier's stamps included — so a consumer that blurs on `explicit` can
// never be handed a late explicit image dressed as a clean one.

import { renderHook, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiSend = vi.fn();
const apiGet = vi.fn();
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiSend: (...args: unknown[]) => apiSend(...args),
    apiGet: (...args: unknown[]) => apiGet(...args),
  };
});
vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({ data: undefined, error: undefined, isLoading: false, mutate: vi.fn() }),
}));

import { useImageGeneration } from "./use-image-generation";

const MODEL = {
  id: "realistic",
  name: "Realistic",
  hintTag: "photorealistic",
  tier: "ultra" as const,
  priceMicroPerImage: 20_000,
  explicitCapable: true,
  promptFormat: "booru" as const,
};

describe("useImageGeneration — 202 task poll", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("hands the task-delivered image through with its hash, explicit flag and verdict", async () => {
    const hash = "e".repeat(64);
    apiSend.mockResolvedValue({ pending: true, taskId: "task1" });
    apiGet
      .mockResolvedValueOnce({ status: "pending" })
      .mockResolvedValueOnce({ status: "delivered", image: { id: "img1", url: `/img/${hash}`, hash, explicit: true, verdict: "flag" } });
    const onDelivered = vi.fn();
    const { result } = renderHook(() => useImageGeneration({ characterRef: "c1" }, onDelivered));

    act(() => result.current.generate("a lighthouse", MODEL, 1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100); // first poll → pending
      await vi.advanceTimersByTimeAsync(3_100); // second → delivered
    });

    expect(onDelivered).toHaveBeenCalledTimes(1);
    expect(onDelivered.mock.calls[0]?.[0]).toEqual({ id: "img1", url: `/img/${hash}`, hash, explicit: true, verdict: "flag" });
    expect(result.current.pendingTotal).toBe(0);
  });
});
