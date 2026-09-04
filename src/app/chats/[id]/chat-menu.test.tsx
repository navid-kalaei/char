// The reply-length control is a CEILING picker with exactly the steps that
// exist. Pinned here: the pills come from the one table (never retyped), a saved
// value shows as the step it actually behaves like (a legacy 300 is NOT
// "nothing selected"), one tap commits the exact stored value — including the 0
// = model-max sentinel, which a falsy check would silently drop — and a REJECTED
// save stays visibly unsaved (fragility rule 13: a failed write must never read
// as a successful one).

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatMenu } from "./chat-menu";
import { REPLY_LENGTH_CHOICES } from "@/lib/prompts/composer";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  apiBlob: vi.fn(),
  ApiError: class ApiError extends Error {
    code = "";
    body: unknown = undefined;
  },
}));

afterEach(() => vi.clearAllMocks());

function open(replyTokens: { override: number | null; default: number }) {
  render(
    <ChatMenu
      characterRef="chr1"
      chatRef="cht1"
      currentTitle="A chat"
      currentModel="char-deep"
      replyTokens={replyTokens}
      onOpenConnection={vi.fn()}
      onChanged={vi.fn()}
      published={null}
      onOpenPublish={vi.fn()}
      onOpenManage={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: /chat menu|more|⋯/i }));
  fireEvent.click(screen.getByRole("button", { name: /reply length/i }));
}

const checked = () =>
  screen
    .getAllByRole("radio")
    .filter((el) => el.getAttribute("aria-checked") === "true")
    .map((el) => el.textContent);

describe("the reply-length pills", () => {
  it("offers exactly the steps that exist, plus Default", () => {
    open({ override: null, default: 0 });
    const labels = screen.getAllByRole("radio").map((el) => el.textContent);
    expect(labels).toEqual([
      "Default",
      ...REPLY_LENGTH_CHOICES.map((c) => (c.words > 0 ? String(c.words) : "Max")),
    ]);
  });

  it("checks Default when the chat inherits, and names what it resolves to", () => {
    open({ override: null, default: 512 });
    expect(checked()).toEqual(["Default"]);
    expect(screen.getByText(/Following your default — at most about 300 words/)).toBeTruthy();
  });

  it("checks the step a saved override resolves into", () => {
    open({ override: 768, default: 0 });
    expect(checked()).toEqual(["450"]);
  });

  it("shows a legacy in-between value as the step it BEHAVES like", () => {
    // 300 tokens was the shipped default for months and is not a step. It must
    // read as the 200-word step, never as "nothing selected".
    open({ override: 300, default: 0 });
    expect(checked()).toEqual(["200"]);
  });

  it("commits the exact stored value on one tap", async () => {
    apiSend.mockResolvedValue({});
    open({ override: null, default: 0 });
    fireEvent.click(screen.getByRole("radio", { name: "450" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        replyTokens: 768,
      })
    );
  });

  it("sends 0 for Max — the sentinel must survive a falsy check", async () => {
    apiSend.mockResolvedValue({});
    open({ override: 512, default: 512 });
    fireEvent.click(screen.getByRole("radio", { name: "Max" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        replyTokens: 0,
      })
    );
  });

  it("clears the override with Default", async () => {
    apiSend.mockResolvedValue({});
    open({ override: 512, default: 0 });
    fireEvent.click(screen.getByRole("radio", { name: "Default" }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", expect.stringContaining("cht1"), {
        replyTokens: null,
      })
    );
  });

  it("a rejected save surfaces the error and leaves the old step checked", async () => {
    apiSend.mockRejectedValue(new Error("nope"));
    open({ override: 512, default: 0 });
    expect(checked()).toEqual(["300"]);
    fireEvent.click(screen.getByRole("radio", { name: "700" }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    // The pane stays open on failure, still showing what is actually saved.
    expect(checked()).toEqual(["300"]);
  });
});
