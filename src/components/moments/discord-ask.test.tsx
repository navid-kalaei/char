import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MomentsHost } from "./moments-host";
import { requestDiscordAsk } from "./discord-ask";
import { ASK_SETTLE_MS, ASK_TOAST_MS, resetMoments } from "./moments-store";

// The invite URL is read once at module load (NEXT_PUBLIC_ inlining), so it
// must be in place before discord-ask.tsx is imported.
vi.hoisted(() => {
  process.env.NEXT_PUBLIC_DISCORD_INVITE_URL = "https://discord.gg/char";
});
vi.mock("next/navigation", () => ({ usePathname: () => "/chats" }));
vi.mock("@/lib/analytics/analytics-client", () => ({ track: vi.fn() }));
const stampMoment = vi.fn();
vi.mock("@/lib/moments/stamp", () => ({ stampMoment: (...args: unknown[]) => stampMoment(...args) }));

// The card reports its fate to the server, and only when it really happens:
// "shown" when it SHOWS (never when queued), "dismissed" on No thanks,
// "clicked" on Join. Eligibility is the server's — this never evaluates anything.
describe("the Discord ask card", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMoments();
    stampMoment.mockClear();
  });
  afterEach(() => {
    resetMoments();
    vi.useRealTimers();
  });

  it("stamps 'shown' when the card shows, then 'dismissed' on No thanks", () => {
    render(<MomentsHost />);
    act(() => requestDiscordAsk());
    expect(stampMoment).not.toHaveBeenCalled(); // queued, still settling
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    expect(stampMoment).toHaveBeenCalledWith("discord_ask", "shown");
    act(() => fireEvent.click(screen.getByRole("button", { name: "No thanks" })));
    expect(stampMoment).toHaveBeenLastCalledWith("discord_ask", "dismissed");
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("stamps 'clicked' on Join", () => {
    render(<MomentsHost />);
    act(() => requestDiscordAsk());
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    act(() => fireEvent.click(screen.getByRole("link", { name: "Join Discord" })));
    expect(stampMoment).toHaveBeenLastCalledWith("discord_ask", "clicked");
  });

  it("running out of time stamps nothing beyond 'shown': the 7-day re-show / max two is untouched (decision 4)", () => {
    render(<MomentsHost />);
    act(() => requestDiscordAsk());
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    expect(screen.getByRole("status").textContent).toContain("Your story has company");
    act(() => vi.advanceTimersByTime(ASK_TOAST_MS));
    expect(screen.getByRole("status").textContent).toBe("");
    expect(stampMoment).toHaveBeenCalledTimes(1);
    expect(stampMoment).toHaveBeenCalledWith("discord_ask", "shown");
  });

  it("walking away stamps nothing beyond 'shown' (unanswered may re-show later)", () => {
    render(<MomentsHost />);
    act(() => requestDiscordAsk());
    act(() => vi.advanceTimersByTime(ASK_SETTLE_MS));
    act(() => resetMoments());
    expect(stampMoment).toHaveBeenCalledTimes(1);
  });
});
