// Slice 4 menu rows: "Make private…" (normal chat, switched on) and "Copy to a
// normal chat…" (private chat) sit directly above Delete; Publish is back for a
// private chat once the room is decrypted.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatMenu } from "./chat-menu";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/api-client", () => ({
  apiSend: vi.fn(),
  apiBlob: vi.fn(),
  ApiError: class ApiError extends Error {},
}));
vi.mock("./make-private-dialog", () => ({
  MakePrivateDialog: ({ open }: { open: boolean }) => (open ? <div>make-private-dialog</div> : null),
}));
vi.mock("./copy-to-normal-dialog", () => ({
  CopyToNormalDialog: ({ open }: { open: boolean }) => (open ? <div>copy-dialog</div> : null),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount(over: Partial<React.ComponentProps<typeof ChatMenu>> = {}) {
  render(
    <ChatMenu
      characterRef="chr1"
      chatRef="cht1"
      currentTitle="A chat"
      currentModelName="M"
      replyTokens={{ override: null, default: 0 }}
      onOpenConnection={vi.fn()}
      onChanged={vi.fn()}
      published={null}
      publishBlocked={null}
      onOpenPublish={vi.fn()}
      onOpenManage={vi.fn()}
      onZen={vi.fn()}
      onOpenContext={vi.fn()}
      characterName="Sander"
      onOpenSheet={vi.fn()}
      {...over}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Chat menu" }));
}

/** The row immediately before "Delete chat…" in the menu. */
function rowAboveDelete(): string {
  const items = screen.getAllByRole("menuitem");
  const i = items.findIndex((el) => /^Delete chat…/.test(el.textContent ?? ""));
  return items[i - 1]?.textContent ?? "";
}

describe("chat menu — crossing the line", () => {
  it("normal chat, switched on: Make private… directly above Delete", async () => {
    mount({ privateChatsEnabled: true });
    expect(rowAboveDelete()).toBe("Make private…");
    expect(screen.queryByText("Copy to a normal chat…")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Make private…" }));
    await waitFor(() => expect(screen.getByText("make-private-dialog")).toBeInTheDocument());
  });

  it("switched off: no Make private…", () => {
    mount({ privateChatsEnabled: false });
    expect(screen.queryByText("Make private…")).toBeNull();
  });

  it("private chat: Copy to a normal chat… directly above Delete, no Make private…", async () => {
    mount({ privateChat: true, privateChatsEnabled: true });
    expect(rowAboveDelete()).toBe("Copy to a normal chat…");
    expect(screen.queryByText("Make private…")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy to a normal chat…" }));
    await waitFor(() => expect(screen.getByText("copy-dialog")).toBeInTheDocument());
  });

  it("private chat: Publish is enabled once decrypted, disabled (with a reason) while locked", () => {
    mount({ privateChat: true, privateReady: true });
    expect(screen.getByRole("menuitem", { name: /Publish chat/ })).not.toHaveAttribute("aria-disabled", "true");
    cleanup();
    mount({ privateChat: true, privateReady: false });
    const row = screen.getByRole("menuitem", { name: /Publish chat/ });
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveTextContent("Unlock to publish a copy");
  });
});
