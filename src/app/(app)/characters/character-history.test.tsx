// A failed row action (rename / Use / Chat →) shows its reason IN that row,
// next to the control that stays the retry (rule 13) — it used to land below
// the whole list, out of sight on a phone. And a new action clears the old one.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CharacterHistoryEntry } from "@/lib/characters/characters";
import { CharacterHistory } from "./character-history";

const entry = (version: number, cardId: string, isCurrent = false): CharacterHistoryEntry => ({
  seq: version,
  version,
  cardId,
  name: "Sander",
  label: null,
  isCurrent,
  at: Date.UTC(2026, 9, 3, 8, 15),
});

const apiGet = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
  entries: [entry(3, "card-3", true), entry(2, "card-2"), entry(1, "card-1")],
}));
const apiSend = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiGet: (...args: unknown[]) => apiGet(...args),
    apiSend: (...args: unknown[]) => apiSend(...args),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

/** Opens the panel and returns the rows for v2 and v1 (v3 is current). */
async function openList() {
  render(<CharacterHistory lineageRef="abcd2345efgh" />);
  fireEvent.click(screen.getByRole("button", { name: /History & versions/ }));
  const [, v2, v1] = await screen.findAllByRole("listitem");
  if (!v2 || !v1) throw new Error("expected three version rows");
  return { v2, v1 };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("CharacterHistory row errors", () => {
  it("a failed rename shows in the edited row and keeps the box open", async () => {
    apiSend.mockRejectedValueOnce(new Error("Name too long"));
    const { v2 } = await openList();
    fireEvent.click(within(v2).getByTitle("Rename this version"));
    fireEvent.change(within(v2).getByLabelText("Name for version 2"), { target: { value: "x" } });
    fireEvent.click(within(v2).getByRole("button", { name: "Save" }));

    expect(await within(v2).findByRole("alert")).toHaveTextContent("Name too long");
    expect(within(v2).getByLabelText("Name for version 2")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    // Cancel clears it.
    fireEvent.click(within(v2).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed Use shows in its own row; the next action in another row clears it", async () => {
    apiSend.mockRejectedValueOnce(new Error("Version not found"));
    const { v2, v1 } = await openList();
    fireEvent.click(within(v2).getByRole("button", { name: "Use" }));
    expect(await within(v2).findByRole("alert")).toHaveTextContent("Version not found");
    expect(within(v1).queryByRole("alert")).toBeNull();

    fireEvent.click(within(v1).getByRole("button", { name: "Use" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
});

describe("CharacterHistory private start", () => {
  async function openWith(enabled: boolean) {
    render(<CharacterHistory lineageRef="abcd2345efgh" privateChatsEnabled={enabled} />);
    fireEvent.click(screen.getByRole("button", { name: /History & versions/ }));
    const [, v2] = await screen.findAllByRole("listitem");
    if (!v2) throw new Error("expected version rows");
    return v2;
  }

  it("offers no Private choice when the feature is off", async () => {
    const v2 = await openWith(false);
    expect(within(v2).queryByRole("button", { name: /private chat/i })).toBeNull();
  });

  it("starts the version as a private chat; a refusal shows in that row", async () => {
    const { ApiError } = await import("@/lib/api-client");
    apiSend.mockRejectedValueOnce(new ApiError(409, "You’ve reached the limit on private chats.", "private_chat_limit"));
    const v2 = await openWith(true);
    fireEvent.click(within(v2).getByRole("button", { name: "Start a private chat with version 2" }));
    expect(await within(v2).findByRole("alert")).toHaveTextContent("limit on private chats");
    expect(apiSend).toHaveBeenCalledWith(
      "POST",
      expect.any(String),
      { action: "new", cardId: "card-2", private: true },
      expect.anything(),
    );
    // The control stays: it is the retry.
    expect(within(v2).getByRole("button", { name: "Start a private chat with version 2" })).not.toBeDisabled();
  });
});
