// The chat ⋯ menu. Pinned here:
// - N1: Zen first, then three labelled groups with exactly their rows.
// - N2: the Connection & model hint is the display name it is handed, never an id.
// - A2: the shared DropdownMenu (Base UI) — keyboard opens it, arrows move, Escape
//   closes and returns focus to the trigger.
// - A3: Delete goes through ConfirmDialog (never window.confirm), keeps the
//   published-story warning, and Cancel deletes nothing.
// - The reply-length control is a CEILING picker with exactly the steps that
//   exist: pills from the one table, a saved value shown as the step it behaves
//   like, one tap commits the exact stored value (incl. the 0 = model-max
//   sentinel), and a REJECTED save stays visibly unsaved (fragility rule 13).

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatMenu } from "./chat-menu";
import { REPLY_LENGTH_CHOICES } from "@/lib/prompts/composer";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const apiSend = vi.fn();
const apiBlob = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  apiBlob: (...args: unknown[]) => apiBlob(...args),
  ApiError: class ApiError extends Error {
    code = "";
    body: unknown = undefined;
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

const onZen = vi.fn();
const onOpenContext = vi.fn();
const onOpenSheet = vi.fn();

type Published = { url: string; removed: boolean } | null;

function open(
  replyTokens: { override: number | null; default: number } = { override: null, default: 0 },
  published: Published = null,
  publishBlocked: string | null = null,
  privateChat = false,
  privateHandlers: { onRename?: (t: string) => Promise<void>; onDownload?: () => void } = {},
) {
  render(
    <ChatMenu
      characterRef="chr1"
      chatRef="cht1"
      currentTitle="A chat"
      currentModelName="DeepSeek V4 Pro"
      replyTokens={replyTokens}
      onOpenConnection={vi.fn()}
      onChanged={vi.fn()}
      published={published}
      publishBlocked={publishBlocked}
      onOpenPublish={vi.fn()}
      onOpenManage={vi.fn()}
      onZen={onZen}
      onOpenContext={onOpenContext}
      characterName="Sander Yeo"
      onOpenSheet={onOpenSheet}
      privateChat={privateChat}
      onRename={privateHandlers.onRename}
      onDownload={privateHandlers.onDownload}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "Chat menu" }));
}

const item = (name: string | RegExp) => screen.getByRole("menuitem", { name });

async function openLength(replyTokens: { override: number | null; default: number }) {
  open(replyTokens);
  fireEvent.click(item(/reply length/i));
  await waitFor(() => expect(screen.getAllByRole("radio").length).toBeGreaterThan(0));
}

describe("grouping (audit N1)", () => {
  it("Zen first, then This chat · Character · Share with exactly their rows", () => {
    open();
    const menu = screen.getByRole("menu");
    // The menu portals its content to <body>, out of the room's replay block.
    expect(menu).toHaveClass("ph-no-capture");
    const items = within(menu).getAllByRole("menuitem");
    expect(items[0]).toHaveAttribute("data-attr", "chat:zen");

    const groups = within(menu)
      .getAllByRole("group")
      .map((g) => ({
        label: g.firstElementChild?.textContent,
        rows: within(g)
          .getAllByRole("menuitem")
          .map((r) => r.firstChild?.textContent),
      }));
    expect(groups).toEqual([
      {
        label: "This chat",
        rows: ["Rename…", "Reply length…", "Context…", "Download chat (.jsonl)", "Delete chat…"],
      },
      { label: "Character", rows: ["About Sander Yeo", "Edit character", "Connection & model…"] },
      { label: "Share", rows: ["↗ Publish chat…"] },
    ]);
  });

  it("Share holds View public page + Manage story for a live story", () => {
    open(undefined, { url: "/s/abc", removed: false });
    const share = screen.getAllByRole("group")[2];
    if (!share) throw new Error("no share group");
    expect(within(share).getAllByRole("menuitem").map((r) => r.firstChild?.textContent)).toEqual([
      "View public page ↗",
      "Manage story…",
    ]);
  });

  it("a blocked publish is a DISABLED row carrying the reason — no modal that would refuse", () => {
    open(undefined, null, "This chat is pinned to an older version of Sander Yeo.");
    const row = item(/publish chat/i);
    expect(row).toHaveAttribute("data-disabled");
    expect(row).toHaveTextContent(/pinned to an older version/);
  });

  it("Share holds only the note for a removed story", () => {
    open(undefined, { url: "/s/abc", removed: true });
    const share = screen.getAllByRole("group")[2];
    if (!share) throw new Error("no share group");
    expect(within(share).queryAllByRole("menuitem")).toHaveLength(0);
    expect(share).toHaveTextContent(/can’t be republished/);
  });
});

describe("Connection & model hint (audit N2)", () => {
  it("shows the display name it is handed", () => {
    open();
    expect(item(/connection & model/i)).toHaveTextContent("DeepSeek V4 Pro");
  });
});

describe("keyboard (audit A2)", () => {
  it("arrows move between rows and Escape closes back to the trigger", async () => {
    open();
    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    // Roving focus moves on a timer, hence waitFor.
    fireEvent.keyDown(document.activeElement ?? menu, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(items[1]));
    fireEvent.keyDown(document.activeElement ?? menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Chat menu" }))
    );
  });
});

describe("rows that open something", () => {
  it.each([
    ["About Sander Yeo", onOpenSheet],
    [/zen mode/i, onZen],
    ["Context…", onOpenContext],
  ] as const)("%s closes the menu, then fires", async (name, spy) => {
    open();
    fireEvent.click(item(name));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Zen mode names its shortcut", () => {
    open();
    expect(item(/zen mode/i).textContent).toMatch(/Ctrl\/⌘ \./);
  });
});

describe("Delete chat (audit A3)", () => {
  it("asks through ConfirmDialog, never window.confirm, and Cancel deletes nothing", async () => {
    const confirm = vi.spyOn(window, "confirm");
    open();
    fireEvent.click(item("Delete chat…"));
    const dialog = await screen.findByRole("dialog", { name: "Delete this chat entirely?" });
    expect(dialog).not.toHaveTextContent(/published story/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiSend).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps the published-story warning for a live story", async () => {
    open(undefined, { url: "/s/abc", removed: false });
    fireEvent.click(item("Delete chat…"));
    const dialog = await screen.findByRole("dialog", { name: "Delete this chat entirely?" });
    expect(dialog).toHaveTextContent(
      "Its published story is removed too — a permanent tombstone stays at the public link."
    );
  });

  it("Delete sends the DELETE; a failure stays in the dialog", async () => {
    apiSend.mockRejectedValue(new Error("nope"));
    open();
    fireEvent.click(item("Delete chat…"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete chat" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toBeTruthy());
    expect(apiSend).toHaveBeenCalledWith("DELETE", expect.stringContaining("cht1"));
  });
});

describe("Rename", () => {
  it("opens a dialog on the current title and PATCHes the new one", async () => {
    apiSend.mockResolvedValue({});
    open();
    fireEvent.click(item("Rename…"));
    const input = await screen.findByRole("textbox", { name: "Chat title" });
    expect(input).toHaveValue("A chat");
    fireEvent.change(input, { target: { value: "The lighthouse" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        title: "The lighthouse",
      })
    );
  });
});

const checked = () =>
  screen
    .getAllByRole("radio")
    .filter((el) => el.getAttribute("aria-checked") === "true")
    .map((el) => el.textContent);

describe("the reply-length pills", () => {
  it("offers exactly the steps that exist, plus Default", async () => {
    await openLength({ override: null, default: 0 });
    const labels = screen.getAllByRole("radio").map((el) => el.textContent);
    expect(labels).toEqual([
      "Default",
      ...REPLY_LENGTH_CHOICES.map((c) => (c.words > 0 ? String(c.words) : "Max")),
    ]);
  });

  it("checks Default when the chat inherits, and names what it resolves to", async () => {
    await openLength({ override: null, default: 512 });
    expect(checked()).toEqual(["Default"]);
    expect(screen.getByText(/Following your default — at most about 300 words/)).toBeTruthy();
  });

  it("checks the step a saved override resolves into", async () => {
    await openLength({ override: 768, default: 0 });
    expect(checked()).toEqual(["450"]);
  });

  it("shows a legacy in-between value as the step it BEHAVES like", async () => {
    // 300 tokens was the shipped default for months and is not a step. It must
    // read as the 200-word step, never as "nothing selected".
    await openLength({ override: 300, default: 0 });
    expect(checked()).toEqual(["200"]);
  });

  it("commits the exact stored value on one tap", async () => {
    apiSend.mockResolvedValue({});
    await openLength({ override: null, default: 0 });
    fireEvent.click(screen.getByRole("radio", { name: "450" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        replyTokens: 768,
      })
    );
  });

  it("sends 0 for Max — the sentinel must survive a falsy check", async () => {
    apiSend.mockResolvedValue({});
    await openLength({ override: 512, default: 512 });
    fireEvent.click(screen.getByRole("radio", { name: "Max" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        replyTokens: 0,
      })
    );
  });

  it("clears the override with Default", async () => {
    apiSend.mockResolvedValue({});
    await openLength({ override: 512, default: 0 });
    fireEvent.click(screen.getByRole("radio", { name: "Default" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        replyTokens: null,
      })
    );
  });

  it("a rejected save surfaces the error and leaves the old step checked", async () => {
    apiSend.mockRejectedValue(new Error("nope"));
    await openLength({ override: 512, default: 0 });
    expect(checked()).toEqual(["300"]);
    fireEvent.click(screen.getByRole("radio", { name: "700" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    // The dialog stays open on failure, still showing what is actually saved.
    expect(checked()).toEqual(["300"]);
  });
});

describe("a private chat", () => {
  it("disables Publish with the reason, and drops Context…", () => {
    open(undefined, null, null, true);
    const menu = screen.getByRole("menu");
    const publish = within(menu).getByRole("menuitem", { name: /Publish chat/ });
    expect(publish).toHaveAttribute("aria-disabled", "true");
    expect(publish).toHaveTextContent("Available soon for private chats");
    expect(within(menu).queryByRole("menuitem", { name: "Context…" })).toBeNull();
  });

  it("Download is off until the room is open, then builds the file in the browser — no server export", () => {
    open(undefined, null, null, true);
    const closed = item(/Download chat/);
    expect(closed).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(closed);
    expect(apiBlob).not.toHaveBeenCalled();
    cleanup();

    const onDownload = vi.fn();
    open(undefined, null, null, true, { onDownload });
    fireEvent.click(item(/Download chat/));
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(apiBlob).not.toHaveBeenCalled();
  });

  it("Rename goes through the room's sealing rename, never a plaintext PATCH", async () => {
    open(undefined, null, null, true);
    expect(item(/^Rename…/)).toHaveAttribute("aria-disabled", "true");
    cleanup();

    const onRename = vi.fn(async () => {});
    open(undefined, null, null, true, { onRename });
    fireEvent.click(item(/^Rename…/));
    const input = await screen.findByRole("textbox", { name: "Chat title" });
    fireEvent.change(input, { target: { value: "Storm night" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onRename).toHaveBeenCalledWith("Storm night"));
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("a normal chat's Download DOES call apiBlob (so the assertion above can fail)", () => {
    apiBlob.mockRejectedValue(new Error("stop"));
    open();
    fireEvent.click(item(/Download chat/));
    expect(apiBlob).toHaveBeenCalledTimes(1);
  });

  it("a normal chat keeps Context…, Rename and an enabled Download", () => {
    open();
    expect(item("Rename…")).not.toHaveAttribute("aria-disabled", "true");
    expect(item("Context…")).not.toHaveAttribute("aria-disabled", "true");
    expect(item(/Download chat/)).not.toHaveAttribute("aria-disabled", "true");
  });
});
