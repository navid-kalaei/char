import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { useRouter } from "next/navigation";
import type { Message } from "@/lib/chat/chat-message";
import { errorChunk, finalChunk, finalWithNoticeChunk, streamResponse } from "@/test/sse";
import { useMessageStreaming } from "@/lib/hooks/use-message-streaming";

// track() would reach for PostHog; stub it so we can assert the balance event.
vi.mock("@/lib/analytics/analytics-client", () => ({ track: vi.fn(), setActivity: vi.fn() }));
import { track } from "@/lib/analytics/analytics-client";
// The moments mount is not in this tree; assert the trigger, not the toast.
vi.mock("@/lib/moments/refetch", () => ({ refetchMoments: vi.fn() }));
import { refetchMoments } from "@/lib/moments/refetch";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Drive the hook with a stateful messages array we can assert against. */
function setup(initial: Message[]) {
  const box = { messages: initial };
  const setMessages = vi.fn((u: React.SetStateAction<Message[]>) => {
    box.messages = typeof u === "function" ? (u)(box.messages) : u;
  });
  const refresh = vi.fn();
  const router = { refresh } as unknown as ReturnType<typeof useRouter>;
  const { result } = renderHook(() =>
    useMessageStreaming({ characterId: "c1", chatId: "ch1", chatRef: "chat2345abcd", setMessages, router }),
  );
  const last = () => box.messages[box.messages.length - 1];
  return { result, box, last, refresh };
}

const placeholder = (): Message[] => [
  { role: "user", content: "hi" },
  { role: "character", content: "" },
];

describe("useMessageStreaming", () => {
  it("streams to the FINAL_MARKER canonical text and settles", async () => {
    const { result, last, refresh } = setup(placeholder());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse(["Hel", "lo", finalChunk("Hello!")])));

    await act(async () => {
      await result.current.streamReply("hi");
    });

    expect(last()?.content).toBe("Hello!");
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("surfaces a per-turn truncation notice appended after the reply (§11.19)", async () => {
    const { result, last } = setup(placeholder());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        streamResponse([
          "Hel",
          "lo",
          finalWithNoticeChunk("Hello!", { model: "tiny/model", trimmed: ["message", "notes"] }),
        ]),
      ),
    );

    await act(async () => {
      await result.current.streamReply("a very long message");
    });

    // The notice suffix must NOT leak into the displayed reply…
    expect(last()?.content).toBe("Hello!");
    // …it rides the notice channel instead.
    expect(result.current.notice).toEqual({ model: "tiny/model", trimmed: ["message", "notes"] });
    expect(result.current.error).toBeNull();
  });

  it("leaves notice null on an ordinary turn, and clears a prior notice on the next send", async () => {
    const { result } = setup(placeholder());
    // Turn 1: trimmed → notice set.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        streamResponse([finalWithNoticeChunk("Hi", { model: "tiny/model", trimmed: ["card"] })]),
      ),
    );
    await act(async () => {
      await result.current.streamReply("x");
    });
    expect(result.current.notice).not.toBeNull();

    // Turn 2 (e.g. after switching to a larger model): plain FINAL, no notice.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse([finalChunk("Hi again")])));
    await act(async () => {
      await result.current.streamReply("y");
    });
    expect(result.current.notice).toBeNull();
  });

  it("surfaces an HTTP error, fires balance_exhausted, and rolls back the placeholder", async () => {
    const { result, box } = setup(placeholder());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: "no credit", code: "insufficient_credit" }), {
          status: 402,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    await act(async () => {
      await result.current.streamReply("hi");
    });

    expect(result.current.error).toEqual({ message: "no credit", code: "insufficient_credit" });
    expect(track).toHaveBeenCalledWith("balance_exhausted");
    // placeholder dropped → only the user turn remains
    expect(box.messages).toHaveLength(1);
    expect(box.messages[0]?.role).toBe("user");
  });

  it("routes a mid-stream ERROR_MARKER to the error channel and drops an empty bubble", async () => {
    const { result, box } = setup(placeholder());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse([errorChunk("bad", "model failed")])));

    await act(async () => {
      await result.current.streamReply("hi");
    });

    expect(result.current.error).toEqual({ message: "model failed", code: "bad" });
    expect(box.messages).toHaveLength(1); // empty placeholder rolled back
  });

  it("reverts a swipe-in-progress to its previous alternative when the connection drops", async () => {
    // last reply is generating a NEW swipe (swipeId === swipes.length)
    const initial: Message[] = [
      { role: "user", content: "hi" },
      { role: "character", content: "", swipes: ["A"], swipeId: 1 },
    ];
    const { result, last } = setup(initial);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Failed to fetch")));

    await act(async () => {
      await result.current.streamReply(undefined, { swipe: true });
    });

    expect(result.current.error?.message).toMatch(/connection was interrupted/i);
    // settleSwipe rolled back to the existing alternative
    expect(last()).toMatchObject({ content: "A", swipeId: 0, swipes: ["A"] });
  });
});

describe("useMessageStreaming — in-page achievement delivery (decision 5)", () => {
  it("asks the moments mount to refetch exactly once, AFTER a fresh reply completes", async () => {
    const { result } = setup(placeholder());
    const fetchMock = vi.fn().mockResolvedValue(streamResponse(["Hel", "lo", finalChunk("Hello!")]));
    vi.stubGlobal("fetch", fetchMock);
    const send = act(async () => {
      await result.current.streamReply("hi");
    });
    // Never on send: the server's unlock is fire-and-forget beside the turn.
    expect(refetchMoments).not.toHaveBeenCalled();
    await send;
    expect(refetchMoments).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not refetch on a rolled-back send (HTTP error), a dropped connection, or an empty mid-stream error", async () => {
    const { result } = setup(placeholder());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "no credit", code: "insufficient_credit" }), { status: 402 })),
    );
    await act(async () => {
      await result.current.streamReply("hi");
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Failed to fetch")));
    await act(async () => {
      await result.current.streamReply("hi");
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse([errorChunk("upstream", "boom")])));
    await act(async () => {
      await result.current.streamReply("hi");
    });
    expect(refetchMoments).not.toHaveBeenCalled();
  });

  it("does not refetch on a swipe or a continue — only a fresh send can unlock anything", async () => {
    const initial: Message[] = [
      { role: "user", content: "hi" },
      { role: "character", content: "A", swipes: ["A"], swipeId: 0 },
    ];
    const { result } = setup(initial);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(streamResponse([finalChunk("B")])));
    await act(async () => {
      await result.current.streamReply(undefined, { swipe: true });
    });
    await act(async () => {
      await result.current.streamReply(undefined, { continueBase: "A" });
    });
    expect(refetchMoments).not.toHaveBeenCalled();
  });
});
