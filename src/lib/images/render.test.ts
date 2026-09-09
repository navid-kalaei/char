// The seam's breaker feed (image-flows-audit-2026-09 S2): a pending handoff
// is NOT a provider failure — counting it as one let a cold batch open the
// breaker for every user.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/images/failure-watch", () => ({ noteProviderRender: vi.fn() }));
vi.mock("@/lib/images/providers/dispatch", () => ({
  dispatchRender: vi.fn(),
  dispatchPoll: vi.fn(),
  dispatchCancel: vi.fn(),
  isFakeImageEnabled: () => false,
}));

import { noteProviderRender } from "@/lib/images/failure-watch";
import type { ImageBackend } from "@/lib/images/image-catalog";
import { dispatchRender } from "@/lib/images/providers/dispatch";
import { RenderPendingError } from "@/lib/images/providers/runpod";
import { renderImage } from "@/lib/images/render";

const backend = { provider: "runpod" } as unknown as ImageBackend;
const req = { prompt: "x" } as unknown as Parameters<typeof renderImage>[2];

afterEach(() => vi.clearAllMocks());

describe("renderImage → breaker", () => {
  it("notes ok on bytes and failed on a real provider error", async () => {
    vi.mocked(dispatchRender).mockResolvedValueOnce(new Uint8Array([1]));
    await renderImage(backend, "k", req);
    expect(noteProviderRender).toHaveBeenLastCalledWith("runpod", "ok");

    vi.mocked(dispatchRender).mockRejectedValueOnce(new Error("boom"));
    await expect(renderImage(backend, "k", req)).rejects.toThrow("boom");
    expect(noteProviderRender).toHaveBeenLastCalledWith("runpod", "failed");
  });

  it("a pending handoff is neutral — rethrown, streak untouched", async () => {
    vi.mocked(dispatchRender).mockRejectedValueOnce(new RenderPendingError("job-1"));
    await expect(renderImage(backend, "k", req)).rejects.toBeInstanceOf(RenderPendingError);
    expect(noteProviderRender).not.toHaveBeenCalled();
  });
});
