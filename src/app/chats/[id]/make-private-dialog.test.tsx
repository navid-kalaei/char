// "Make private": the conditional lines, the checkbox → start({deleteImages}),
// preflight failed ≠ zero images, busy locks dismissal and shows the step,
// failure keeps the dialog with Retry ("Your original chat was not changed."
// only when that is known — never after a finalize of unknown outcome),
// success navigates to the private chat. The hook is mocked; the dialog is real.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatUrl } from "@/lib/app-urls";
import { MakePrivateDialog } from "./make-private-dialog";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

// Already unlocked: the unlock sequence has its own tests (private-start).
vi.mock("./ensure-unlocked", () => ({
  useEnsureUnlocked: () => ({
    run: async (action: () => void) => action(),
    dialog: null,
  }),
}));

// The pass view that words the refusal (undefined = not loaded).
const pass = vi.hoisted(() => ({ state: undefined as undefined | "none" | "active" | "lapsed" }));
vi.mock("@/components/private-chat/pass-client", () => ({
  usePass: () => ({ data: pass.state ? { state: pass.state } : undefined }),
}));

const hook = vi.hoisted(() => ({ value: {} }));
vi.mock("@/lib/private-chat/use-make-private", () => ({ useMakePrivate: () => hook.value }));

const start = vi.fn();
const retry = vi.fn();
const reloadPreflight = vi.fn();
const cancel = vi.fn();

function setHook(over: Record<string, unknown> = {}, ready: Record<string, unknown> = {}) {
  hook.value = {
    preflight: { status: "ready", eligible: true, messageCount: 4, imageCount: 0, blockedImageCount: 0, published: false, ...ready },
    step: "idle",
    progress: null,
    failure: null,
    start,
    retry,
    cancel,
    reloadPreflight,
    ...over,
  };
}

const onClose = vi.fn();
const onRenew = vi.fn();
function mount() {
  return render(<MakePrivateDialog open chatRef="c1" characterRef="ch1" onClose={onClose} onRenew={onRenew} />);
}

afterEach(() => {
  cleanup();
  pass.state = undefined;
  vi.clearAllMocks();
});

describe("MakePrivateDialog", () => {
  it("plain: memory-deleted + removal lines, no published/images/blocked lines", () => {
    setHook();
    mount();
    expect(screen.getByText("Make this chat private?")).toBeInTheDocument();
    expect(screen.getByText(/its summary and remembered facts — is deleted/)).toBeInTheDocument();
    expect(screen.getByText(/up to 30 days \(backups: until they are rotated\)/)).toBeInTheDocument();
    expect(screen.queryByText(/published copy is taken down/)).toBeNull();
    expect(screen.queryByText(/stay in My images/)).toBeNull();
    expect(screen.queryByText(/moderation record/)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("published: taken down, and a hidden copy of what was published is kept (never 'removed')", () => {
    setHook({}, { published: true });
    mount();
    expect(screen.getByText(/published copy is taken down.*hidden copy of what was published is\s+kept on our servers/)).toBeInTheDocument();
  });

  it("blocked image requests are disclosed as a kept moderation record", () => {
    setHook({}, { blockedImageCount: 2 });
    mount();
    expect(screen.getByText(/blocked are kept as a moderation record/)).toBeInTheDocument();
  });

  it("images: singular/plural line + an unticked checkbox whose value reaches start()", async () => {
    setHook({}, { imageCount: 1 });
    const { unmount } = mount();
    expect(
      screen.getByText(
        "1 image from this chat and the prompts used to make them stay in My images, unencrypted, unless you tick “Also delete these images”.",
      ),
    ).toBeInTheDocument();
    unmount();
    setHook({}, { imageCount: 3 });
    start.mockResolvedValue({ ok: false });
    mount();
    expect(screen.getByText(/3 images from this chat/)).toBeInTheDocument();
    const box = screen.getByRole("checkbox", { name: "Also delete these images" });
    expect(box).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Make private" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ deleteImages: false }));
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Make private" }));
    await waitFor(() => expect(start).toHaveBeenLastCalledWith({ deleteImages: true }));
  });

  it("a preflight that failed is its own state with a Retry, not 0 images / not published", () => {
    setHook({ preflight: { status: "failed" } });
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t check this chat");
    expect(screen.queryByText(/no longer build long-term memory/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reloadPreflight).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("loading cannot be confirmed", () => {
    setHook({ preflight: { status: "loading" } });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Checking…" }));
    expect(start).not.toHaveBeenCalled();
  });

  it("a LAPSED pass says lapsed and offers Renew", () => {
    pass.state = "lapsed";
    setHook({}, { eligible: false, reason: "private_pass_lapsed" });
    mount();
    expect(screen.getByText(/pass has lapsed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Renew" }));
    expect(onRenew).toHaveBeenCalled();
  });

  it("NEVER had a pass: no 'lapsed' wording, offers Get Private", () => {
    pass.state = "none";
    setHook({}, { eligible: false, reason: "private_pass_lapsed" });
    mount();
    expect(screen.getByText("Private chats need an active Private pass.")).toBeInTheDocument();
    expect(screen.queryByText(/lapsed/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Get Private" }));
    expect(onRenew).toHaveBeenCalled();
  });

  it("pass view not loaded: the neutral wording", () => {
    pass.state = undefined;
    setHook({}, { eligible: false, reason: "private_pass_lapsed" });
    mount();
    expect(screen.getByText("Private chats need an active Private pass.")).toBeInTheDocument();
  });

  it("a purchase made from here (pass turns active) re-runs the preflight", () => {
    pass.state = "lapsed";
    setHook({}, { eligible: false, reason: "private_pass_lapsed" });
    const { rerender } = mount();
    expect(reloadPreflight).not.toHaveBeenCalled();
    pass.state = "active";
    rerender(<MakePrivateDialog open chatRef="c1" characterRef="ch1" onClose={onClose} onRenew={onRenew} />);
    expect(reloadPreflight).toHaveBeenCalledTimes(1);
  });

  it("another reason is plain and cannot start", () => {
    pass.state = undefined;
    const unmount = () => cleanup();
    setHook({}, { eligible: false, reason: "too_long" });
    mount();
    expect(screen.getByText(/This chat is too long to make private/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(start).not.toHaveBeenCalled();
  });

  it("running: busy (Escape and backdrop locked), shows the step and progress", () => {
    setHook({ step: "saving", progress: { done: 120, total: 480 } });
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("Saving… 120 of 480 messages");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names each step", () => {
    for (const [step, text] of [
      ["encrypting", "Encrypting…"],
      ["verifying", "Checking the copy…"],
      ["removing", "Removing the old version…"],
    ] as const) {
      setHook({ step });
      const { unmount } = mount();
      expect(screen.getByRole("status")).toHaveTextContent(text);
      unmount();
    }
  });

  it("failure stays open with the reason, the original-unchanged line, and Retry → retry()", async () => {
    setHook({ step: "saving", failure: { step: "saving", message: "The server said no.", originalKept: true } });
    retry.mockResolvedValue({ ok: false });
    mount();
    expect(screen.getByText("The server said no.")).toBeInTheDocument();
    expect(screen.getByText("Your original chat was not changed.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(retry).toHaveBeenCalled());
    expect(start).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a finalize with an unknown outcome never claims the original is unchanged", () => {
    setHook({ step: "removing", failure: { step: "removing", message: "Couldn’t confirm.", originalKept: "unknown" } });
    mount();
    expect(screen.getByText("Couldn’t confirm.")).toBeInTheDocument();
    expect(screen.queryByText("Your original chat was not changed.")).toBeNull();
  });

  it("success navigates to the new private chat", async () => {
    setHook();
    start.mockResolvedValue({ ok: true, privateChatRef: "p9" });
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Make private" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(chatUrl("ch1", "p9")));
  });

  it("copy_mismatch: no Retry (the copy is stale) — the button discards the copy and closes", async () => {
    setHook({ step: "removing", failure: { step: "removing", message: "The original chat changed.", code: "copy_mismatch", originalKept: true } });
    cancel.mockResolvedValue(true);
    mount();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Discard copy" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(retry).not.toHaveBeenCalled();
  });

  it("Cancel after a failed run removes the half-made copy, then closes; before any run it does not", async () => {
    setHook();
    const { unmount } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancel).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    setHook({ step: "saving", failure: { step: "saving", message: "x", originalKept: true } });
    cancel.mockResolvedValue(true);
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it("a failed cancel keeps the dialog open with the reason", async () => {
    setHook({ step: "saving", failure: { step: "saving", message: "x", originalKept: true } });
    cancel.mockRejectedValue(new Error("no"));
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByText(/Couldn’t remove the unfinished copy/)).toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("a locked failure asks to unlock then calls retry()", async () => {
    setHook({ failure: { step: "saving", message: "locked", code: "locked", originalKept: true } });
    retry.mockResolvedValue({ ok: false });
    mount();
    await waitFor(() => expect(retry).toHaveBeenCalled());
  });
});
