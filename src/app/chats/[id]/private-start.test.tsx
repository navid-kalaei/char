// The ONE private-start sequence the three doors share: not enrolled → setup
// page; locked → unlock first; unlocked → a real chat key, a keyed create, the
// opener sealed and stored, then navigate. Real WebCrypto; network faked.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { characterChatsApi, privateChatMessagesApi } from "@/lib/api-urls";
import { chatUrl, privateSetupUrl } from "@/lib/app-urls";
import { openChatKey } from "@/lib/private-chat/crypto";
import { isEnvelope } from "@/lib/private-chat/envelope";
import { usePrivateStart } from "./private-start";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const keys = vi.hoisted(() => {
  const state = { status: "locked" as "unknown" | "locked" | "unlocked", master: null as CryptoKey | null };
  return Object.assign(state, {
    getMasterKey: () => (state.status === "unlocked" ? state.master : null),
    dekFor: async (_ref: string, wrapped: string) => {
      if (!state.master) throw new Error("locked");
      return openChatKey(state.master, wrapped);
    },
  });
});
vi.mock("@/lib/private-chat/key-session", () => ({
  usePrivateKeys: () => ({ status: keys.status, getMasterKey: keys.getMasterKey, dekFor: keys.dekFor }),
}));

// An active pass: the sequence under test starts after the purchase gate.
vi.mock("@/components/private-chat/pass-client", () => ({
  fetchPass: async () => ({ ok: true, view: { state: "active", available: true } }),
}));
vi.mock("@/components/private-chat/pass-purchase-dialog", () => ({ PassPurchaseDialog: () => null }));

const enrolment = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/private-chat/user-crypto-client", () => ({ fetchUserCrypto: enrolment.load }));

// The unlock dialog, stubbed: "Unlock" stands for a correct passphrase.
vi.mock("@/components/private-chat/unlock-dialog", () => ({
  PrivateUnlockDialog: ({ open, onUnlocked }: { open: boolean; onUnlocked: () => void }) =>
    open ? (
      <button
        type="button"
        onClick={() => {
          keys.status = "unlocked";
          onUnlocked();
        }}
      >
        Unlock
      </button>
    ) : null,
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api-client")>()),
  apiSend: (...args: unknown[]) => apiSend(...args) as unknown,
}));

function Door() {
  const s = usePrivateStart();
  const [error, setError] = useState("");
  return (
    <>
      <button type="button" onClick={() => void s.start({ characterRef: "chr1", cardId: "card9" }, setError)}>
        Private
      </button>
      <p role="alert">{error}</p>
      {s.dialog}
    </>
  );
}

beforeEach(async () => {
  keys.status = "locked";
  keys.master = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["wrapKey", "unwrapKey"]);
  enrolment.load.mockResolvedValue({ ok: true, record: { kdf: "pbkdf2-sha256" } });
  apiSend.mockImplementation(async (_m: string, url: string, body: { wrappedDek?: string }) =>
    url === characterChatsApi("chr1")
      ? {
          chat: { id: "newref", private: true, wrappedDek: body.wrappedDek },
          seed: { firstMessage: "The lamp turns.", alternateGreetings: [] },
        }
      : { appended: 1 },
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const go = () => fireEvent.click(screen.getByRole("button", { name: "Private" }));

describe("usePrivateStart", () => {
  it("not enrolled: goes to the passphrase setup, coming back here; creates nothing", async () => {
    enrolment.load.mockResolvedValue({ ok: true, record: null });
    render(<Door />);
    go();
    await waitFor(() => expect(push).toHaveBeenCalledWith(privateSetupUrl(window.location.pathname)));
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("a failed enrolment check is its own error, never 'not enrolled'", async () => {
    enrolment.load.mockResolvedValue({ ok: false });
    render(<Door />);
    go();
    expect(await screen.findByText(/Couldn’t check your private chat setup/)).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("locked: asks to unlock FIRST, then creates with a chat key and stores the sealed opener", async () => {
    render(<Door />);
    go();
    fireEvent.click(await screen.findByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("chr1", "newref")));
    const [create, opener] = apiSend.mock.calls as [string, string, Record<string, unknown>][];
    expect(create?.[1]).toBe(characterChatsApi("chr1"));
    expect(create?.[2]).toMatchObject({ action: "new", private: true, cardId: "card9" });
    expect(isEnvelope(create?.[2].wrappedDek)).toBe(true);
    expect(opener?.[1]).toBe(privateChatMessagesApi("newref"));
    const [stored] = opener?.[2].messages as { content: string }[];
    expect(isEnvelope(stored?.content)).toBe(true);
    expect(JSON.stringify(opener?.[2])).not.toContain("The lamp turns.");
  });

  it("unlocked: no enrolment round-trip; a refused create is reported to the door", async () => {
    keys.status = "unlocked";
    apiSend.mockRejectedValue(new ApiError(409, "You’ve reached the limit on private chats.", "private_chat_limit"));
    render(<Door />);
    go();
    expect(await screen.findByText(/limit on private chats/)).toBeInTheDocument();
    expect(enrolment.load).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("an opener that fails to store still navigates to the (empty) chat", async () => {
    keys.status = "unlocked";
    apiSend.mockImplementation(async (_m: string, url: string, body: { wrappedDek?: string }) => {
      if (url === characterChatsApi("chr1")) {
        return { chat: { id: "newref", private: true, wrappedDek: body.wrappedDek }, seed: { firstMessage: "Hi.", alternateGreetings: [] } };
      }
      throw new ApiError(500, "down");
    });
    render(<Door />);
    go();
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("chr1", "newref")));
  });
});
