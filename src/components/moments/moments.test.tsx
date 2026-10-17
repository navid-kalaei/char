import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACHIEVEMENT_TOAST_MS } from "@/components/celebrations/celebrate";
import { refetchMoments } from "@/lib/moments/refetch";
import { Moments } from "./moments";
import { MOMENT_GAP_MS, resetMoments } from "./moments-store";

vi.mock("next/navigation", () => ({ usePathname: () => "/chats" }));
// The paper reaches for canvas-confetti; the mount only needs the constants.
vi.mock("@/components/celebrations/celebrate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/celebrations/celebrate")>();
  return { ...actual, celebrate: vi.fn(), preloadCelebrations: vi.fn(), resetCelebrations: vi.fn() };
});
const apiGet = vi.fn();
const apiSend = vi.fn().mockResolvedValue({});
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiGet: (...args: unknown[]) => apiGet(...args),
    apiSend: (...args: unknown[]) => apiSend(...args),
  };
});

const EMPTY = { achievements: [], asks: [] };
const FIRST_MESSAGE = { achievements: [{ key: "first_message", unlockedAt: 1, seenAt: null }], asks: [] };
const slot = () => screen.getByRole("status").textContent;
/** Let the mocked GET's promise chain settle inside act. */
const flush = () => act(async () => Promise.resolve());

describe("<Moments/> — refetchMoments() (decision 5, in-page delivery)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMoments();
    apiGet.mockReset();
  });
  afterEach(() => {
    resetMoments();
    vi.useRealTimers();
  });

  it("re-runs the ONE GET and queues a newly unseen row, aborting the request it supersedes", async () => {
    let pending = () => {};
    apiGet
      .mockImplementationOnce(() => new Promise((resolve) => (pending = () => resolve(EMPTY))))
      .mockResolvedValueOnce(FIRST_MESSAGE);
    render(<Moments handle="nav" variant="full" />);
    expect(apiGet).toHaveBeenCalledTimes(1);
    const first = apiGet.mock.calls[0]?.[2] as { signal: AbortSignal };
    expect(first.signal.aborted).toBe(false);

    act(() => refetchMoments());
    expect(apiGet).toHaveBeenCalledTimes(2);
    // Rule 12: the mount's destructor aborted the superseded request — a late
    // resolution of it queues nothing.
    expect(first.signal.aborted).toBe(true);
    pending();
    await flush();
    expect(slot()).toContain("It begins");
    // The seen stamp fires when the toast SHOWS (unchanged by the refetch).
    expect(apiSend).toHaveBeenCalledWith("POST", "/api/achievements/seen", { keys: ["first_message"] });
  });

  it("two refetches that return the same row queue ONE toast — the store dedups by key", async () => {
    apiGet.mockResolvedValue(FIRST_MESSAGE);
    render(<Moments handle="nav" variant="full" />);
    await flush();
    expect(slot()).toContain("It begins");
    act(() => refetchMoments());
    await flush();
    act(() => refetchMoments());
    await flush();
    expect(apiGet).toHaveBeenCalledTimes(3);
    expect(slot()).toContain("It begins");
    act(() => vi.advanceTimersByTime(ACHIEVEMENT_TOAST_MS + MOMENT_GAP_MS));
    // Nothing queued behind it: the same key never showed twice.
    expect(slot()).toBe("");
  });

  it("a refetch whose GET fails is silent, and the next one still delivers", async () => {
    apiGet.mockResolvedValueOnce(EMPTY).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(FIRST_MESSAGE);
    render(<Moments handle="nav" variant="full" />);
    await flush();
    act(() => refetchMoments());
    await flush();
    expect(slot()).toBe("");
    act(() => refetchMoments());
    await flush();
    expect(slot()).toContain("It begins");
  });

  it("a guest mount ignores the tick — no GET for a user who is not signed in", () => {
    render(<Moments handle={null} variant="full" />);
    act(() => refetchMoments());
    expect(apiGet).not.toHaveBeenCalled();
  });
});
