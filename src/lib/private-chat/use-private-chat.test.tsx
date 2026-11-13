// The private room hook against React state: decrypted text leaves state when
// the session locks; a tab close is guarded while text exists nowhere else; a
// write the server refuses as `message_moved` reloads instead of retrying.
// Real WebCrypto; the key session and the network are faked.

import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatError, Message } from "@/lib/chat/chat-message";
import { ApiError } from "@/lib/api-client";
import { chatSessionApi } from "@/lib/api-urls";
import { sealText } from "@/lib/private-chat/crypto";
import type { KeyStatus } from "@/lib/private-chat/key-session";
import type { StreamReply } from "@/lib/hooks/use-message-streaming";
import { CHAT_CHANGED_TEXT, usePrivateChat, type PrivateRoomData } from "@/lib/private-chat/use-private-chat";

const keys = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { status: "unlocked" as KeyStatus, dek: null as CryptoKey | null };
  return Object.assign(state, {
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    set(next: KeyStatus) {
      state.status = next;
      for (const l of listeners) l();
    },
    dekFor: async () => {
      if (!state.dek) throw new Error("no key");
      return state.dek;
    },
  });
});
vi.mock("@/lib/private-chat/key-session", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await importOriginal<typeof import("@/lib/private-chat/key-session")>()),
    dekFor: keys.dekFor,
    usePrivateKeys: () => ({
      status: useSyncExternalStore(keys.subscribe, () => keys.status, () => keys.status),
      dekFor: keys.dekFor,
    }),
  };
});

const api = vi.hoisted(() => ({ send: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiSend: (...a: unknown[]) => api.send(...a) as unknown,
  apiGet: (...a: unknown[]) => api.get(...a) as unknown,
}));

const CHAT = "cht1";
const id = (n: number) => `a0000000-0000-4000-8000-00000000000${n}`;

async function sealRows(texts: [Message["role"], string][]) {
  const dek = keys.dek;
  if (!dek) throw new Error("no key");
  return Promise.all(
    texts.map(async ([role, text], i) => ({
      id: id(i),
      role,
      content: await sealText(dek, { chatRef: CHAT, kind: "message", messageId: id(i) }, text),
      at: 1,
    })),
  );
}

function mount(data: PrivateRoomData, opts: { streaming?: boolean } = {}) {
  const setError = vi.fn<(e: React.SetStateAction<ChatError | null>) => void>();
  const box: { set: React.Dispatch<React.SetStateAction<Message[]>> | null } = { set: null };
  // The plain pump, faked: the reply bubble lands, then the final text.
  const streamReply = vi.fn<StreamReply>(async (_m, o) => {
    box.set?.((m) => [...m, { role: "character", content: "Reply." }]);
    o?.onFinalText?.("Reply.");
    return true;
  });
  const view = renderHook(
    ({ streaming }: { streaming: boolean }) => {
      const [messages, setMessages] = useState<Message[]>([]);
      box.set = setMessages;
      const priv = usePrivateChat({
        data,
        chatRef: CHAT,
        model: "m",
        characterName: "Sander",
        userName: "Nav",
        messages,
        setMessages,
        streamReply,
        streaming,
        setError,
      });
      return { messages, priv };
    },
    { initialProps: { streaming: opts.streaming ?? false } },
  );
  return { ...view, setError, streamReply };
}

const leaveIsBlocked = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

let data: PrivateRoomData;
beforeEach(async () => {
  keys.status = "unlocked";
  keys.dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  data = {
    wrappedDek: "enc:v2:k",
    stored: await sealRows([
      ["character", "The lamp turns."],
      ["user", "Hello."],
    ]),
    encryptedTitle: await sealText(keys.dek, { chatRef: CHAT, kind: "title" }, "Storm night"),
    encryptedNote: "",
    createdAt: 1,
  };
  api.get.mockResolvedValue({ model: "m", contextWindow: 8000, inputBudgetTokens: 1000, charsPerTokenCeiling: 8, maxTranscriptMessages: 50, maxTranscriptChars: 10000 });
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("usePrivateChat", () => {
  it("decrypts on unlock, and LOCKING removes the decrypted text from React state", async () => {
    const { result } = mount(data);
    await waitFor(() => expect(result.current.priv.phase).toBe("ready"));
    expect(result.current.messages.map((m) => m.content)).toEqual(["The lamp turns.", "Hello."]);
    expect(result.current.priv.title).toBe("Storm night");

    act(() => keys.set("locked"));
    expect(result.current.priv.phase).toBe("locked");
    expect(result.current.messages).toEqual([]);
    expect(result.current.priv.title).toBeNull();
  });

  it("guards closing the tab while a reply streams or a write is unsaved — and only then", async () => {
    const view = mount(data);
    await waitFor(() => expect(view.result.current.priv.phase).toBe("ready"));
    expect(leaveIsBlocked()).toBe(false);

    view.rerender({ streaming: true });
    expect(leaveIsBlocked()).toBe(true);
    view.rerender({ streaming: false });
    expect(leaveIsBlocked()).toBe(false);

    // The reply's store fails → it is unsaved → leaving is guarded.
    api.send.mockRejectedValueOnce(new ApiError(500, "down"));
    await act(async () => {
      await view.result.current.priv.streamReply(undefined);
    });
    expect(view.result.current.priv.unsaved.size).toBe(1);
    expect(leaveIsBlocked()).toBe(true);

    // Retry lands it → the guard is gone.
    api.send.mockResolvedValue({ appended: 1 });
    await act(async () => view.result.current.priv.retrySave());
    expect(view.result.current.priv.unsaved.size).toBe(0);
    expect(leaveIsBlocked()).toBe(false);

    // And it is torn down on unmount.
    view.rerender({ streaming: true });
    view.unmount();
    expect(leaveIsBlocked()).toBe(false);
  });

  it("message_moved: no blind retry — the chat is re-read from the server, re-decrypted, and the user told", async () => {
    const view = mount(data);
    await waitFor(() => expect(view.result.current.priv.phase).toBe("ready"));
    // Another tab rewound the chat and wrote a new message.
    const fresh = await sealRows([
      ["character", "The lamp turns."],
      ["user", "Written elsewhere."],
    ]);
    api.get.mockResolvedValueOnce({ chat: { title: "", authorsNote: "", messages: fresh } });
    api.send.mockRejectedValue(new ApiError(409, "moved", "message_moved"));

    await act(async () => view.result.current.priv.ops.saveEdit(1, "Edited."));
    await waitFor(() =>
      expect(view.result.current.messages.map((m) => m.content)).toEqual(["The lamp turns.", "Written elsewhere."]),
    );
    expect(api.get).toHaveBeenCalledWith(chatSessionApi(CHAT), expect.anything(), expect.anything());
    expect(view.setError).toHaveBeenCalledWith({ message: CHAT_CHANGED_TEXT });
    expect(api.send).toHaveBeenCalledTimes(1);
    expect(view.result.current.priv.unsaved.size).toBe(0);
    const patch = api.send.mock.calls[0]?.[2] as { messageId?: string } | undefined;
    expect(patch?.messageId).toBe(id(1));
  });
});
