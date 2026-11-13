import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { useRouter } from "next/navigation";
import type { Message } from "@/lib/chat/chat-message";
import { useChatMessages, type PrivateMessageOps } from "@/lib/hooks/use-chat-messages";
import { ApiError } from "@/lib/api-client";

// Mock only apiSend; keep the real ApiError so instanceof checks still work.
vi.mock("@/lib/api-client", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: vi.fn().mockResolvedValue({}) };
});
import { apiSend } from "@/lib/api-client";
const apiSendMock = vi.mocked(apiSend);

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function setup(
  messages: Message[],
  opts: { pending?: boolean; allGreetings?: string[]; privateOps?: PrivateMessageOps } = {},
) {
  const box = { messages };
  const setMessages = vi.fn((u: React.SetStateAction<Message[]>) => {
    box.messages = typeof u === "function" ? (u)(box.messages) : u;
  });
  const setError = vi.fn();
  const streamReply = vi.fn().mockResolvedValue(undefined);
  const refresh = vi.fn();
  const router = { refresh } as unknown as ReturnType<typeof useRouter>;
  const { result } = renderHook(() =>
    useChatMessages({
      chatRef: "ch1",
      messages,
      setMessages,
      setError,
      pending: opts.pending ?? false,
      streamReply,
      router,
      allGreetings: opts.allGreetings ?? [],
      privateOps: opts.privateOps,
    }),
  );
  return { result, box, setMessages, setError, streamReply, refresh, last: () => box.messages[box.messages.length - 1] };
}

describe("useChatMessages", () => {
  it("swipeNew marks a swipe-in-progress (swipeId === swipes.length) then streams", async () => {
    const h = setup([
      { role: "user", content: "hi" },
      { role: "character", content: "R1" },
    ]);

    await act(async () => {
      await h.result.current.swipeNew();
    });

    expect(h.last()).toMatchObject({ content: "", swipes: ["R1"], swipeId: 1 });
    expect(h.streamReply).toHaveBeenCalledWith(undefined, { swipe: true });
  });

  it("swipeNew aborts (sets error, no stream) when persisting the legacy greeting set fails", async () => {
    apiSendMock.mockRejectedValueOnce(new Error("db down"));
    const h = setup(
      [{ role: "character", content: "G1" }], // single opener, no swipes yet
      { allGreetings: ["G1", "G2"] },
    );

    await act(async () => {
      await h.result.current.swipeNew();
    });

    // setSwipes prep failed → guard fires, stream never starts
    expect(apiSendMock).toHaveBeenCalledOnce();
    expect(h.setError).toHaveBeenCalledWith({ message: "Could not prepare the swipe — try again." });
    expect(h.streamReply).not.toHaveBeenCalled();
  });

  it("swipeTo an existing alternative swaps content optimistically and PATCHes selectSwipe", async () => {
    const h = setup([
      { role: "user", content: "hi" },
      { role: "character", content: "R2", swipes: ["R1", "R2"], swipeId: 1 },
    ]);

    await act(async () => {
      await h.result.current.swipeTo(0);
    });

    expect(h.last()).toMatchObject({ content: "R1", swipeId: 0 });
    expect(apiSendMock).toHaveBeenCalledWith(
      "PATCH",
      "/api/chats/ch1",
      { selectSwipe: { index: 1, swipeId: 0 } },
    );
  });

  it("swipeTo puts the old version back and says so when the PATCH fails", async () => {
    const original = { role: "character" as const, content: "R2", swipes: ["R1", "R2"], swipeId: 1 };
    const h = setup([{ role: "user", content: "hi" }, original]);
    apiSendMock.mockRejectedValueOnce(new Error("nope"));

    await act(async () => {
      await h.result.current.swipeTo(0);
    });

    expect(h.last()).toEqual(original);
    expect(h.setError).toHaveBeenLastCalledWith({ message: expect.stringContaining("Couldn’t switch") });
  });

  it("no-ops every op while a reply is pending", async () => {
    const h = setup(
      [
        { role: "user", content: "hi" },
        { role: "character", content: "R1" },
      ],
      { pending: true },
    );

    await act(async () => {
      await h.result.current.swipeNew();
    });

    expect(h.setMessages).not.toHaveBeenCalled();
    expect(h.streamReply).not.toHaveBeenCalled();
    expect(apiSendMock).not.toHaveBeenCalled();
  });

  it("deleteFrom only asks; confirming truncates locally and PATCHes truncateFrom", async () => {
    const h = setup([
      { role: "user", content: "hi" },
      { role: "character", content: "R1" },
      { role: "user", content: "more" },
    ]);

    act(() => h.result.current.deleteFrom(1));
    expect(h.result.current.pendingDeleteFrom).toBe(1);
    expect(h.setMessages).not.toHaveBeenCalled();
    expect(apiSendMock).not.toHaveBeenCalled();

    await act(async () => {
      await h.result.current.confirmDeleteFrom();
    });

    expect(h.result.current.pendingDeleteFrom).toBeNull();
    expect(h.box.messages).toHaveLength(1);
    expect(apiSendMock).toHaveBeenCalledWith("PATCH", "/api/chats/ch1", { truncateFrom: 1 });
    expect(h.refresh).toHaveBeenCalledOnce();
  });

  it("cancelling the delete leaves the thread untouched", () => {
    const h = setup([
      { role: "user", content: "hi" },
      { role: "character", content: "R1" },
    ]);

    act(() => h.result.current.deleteFrom(1));
    act(() => h.result.current.cancelDeleteFrom());

    expect(h.result.current.pendingDeleteFrom).toBeNull();
    expect(h.setMessages).not.toHaveBeenCalled();
    expect(apiSendMock).not.toHaveBeenCalled();
  });

  it("deleteFrom does not ask while a reply is streaming", () => {
    const h = setup([{ role: "user", content: "hi" }], { pending: true });
    act(() => h.result.current.deleteFrom(0));
    expect(h.result.current.pendingDeleteFrom).toBeNull();
  });
});

// A private chat's index-addressed PATCHes name the message they mean, so a
// stale index (the chat changed in another tab) is refused, not misapplied.
describe("useChatMessages — private chat index writes", () => {
  const room: Message[] = [
    { id: "m-0", role: "character", content: "G", swipes: ["G", "G2"], swipeId: 0 },
    { id: "m-1", role: "user", content: "hi" },
    { id: "m-2", role: "character", content: "R" },
  ];
  const ops = (over: Partial<PrivateMessageOps> = {}): PrivateMessageOps => ({
    beforeWrite: vi.fn(async () => true),
    saveEdit: vi.fn(async () => {}),
    target: (i) => {
      const id = room[i]?.id;
      return id ? { messageId: id } : {};
    },
    onWriteError: vi.fn(() => false),
    ...over,
  });
  const lastBody = () => apiSendMock.mock.calls.at(-1)?.[2];

  it("setHidden, truncateFrom and selectSwipe each carry the messageId at that index", async () => {
    const h = setup(room, { privateOps: ops() });
    await act(async () => h.result.current.toggleHidden(1));
    expect(lastBody()).toEqual({ messageId: "m-1", setHidden: { index: 1, hidden: true } });

    const g = setup(room.slice(0, 1), { privateOps: ops() });
    await act(async () => g.result.current.swipeTo(1));
    expect(lastBody()).toEqual({ messageId: "m-0", selectSwipe: { index: 0, swipeId: 1 } });

    const d = setup(room, { privateOps: ops() });
    act(() => d.result.current.deleteFrom(2));
    await act(async () => d.result.current.confirmDeleteFrom());
    expect(lastBody()).toEqual({ messageId: "m-2", truncateFrom: 2 });
  });

  it("a message_moved refusal is handed to the room (reload), not reverted as a plain failure", async () => {
    apiSendMock.mockRejectedValueOnce(new ApiError(409, "moved", "message_moved"));
    const onWriteError = vi.fn(() => true);
    const g = setup(room.slice(0, 1), { privateOps: ops({ onWriteError }) });
    await act(async () => g.result.current.swipeTo(1));
    expect(onWriteError).toHaveBeenCalledTimes(1);
    expect(g.setError).not.toHaveBeenCalledWith({ message: expect.stringContaining("Couldn’t switch") });
  });
});

