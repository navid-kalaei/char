// The persona row's actions never use a native popup: delete asks in the app's
// ConfirmDialog, and a failed action is an inline line whose button stays the
// retry (rule 13) — where these used to be window.confirm + alert().

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PersonaListActions } from "./persona-list-actions";

const apiSend = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function row(over: Partial<React.ComponentProps<typeof PersonaListActions>> = {}) {
  render(<PersonaListActions personaRef="pers2345abcd" isActive={false} isDefault={false} {...over} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PersonaListActions", () => {
  it("a failed Make active shows why under the row, and the button retries", async () => {
    const native = vi.spyOn(window, "alert");
    apiSend.mockRejectedValueOnce(new Error("Persona not found"));
    row();
    fireEvent.click(screen.getByRole("button", { name: "Make active" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t make this persona active: Persona not found",
    );
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Make active" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(native).not.toHaveBeenCalled();
    native.mockRestore();
  });

  it("Delete asks first; Cancel deletes nothing, Delete persona deletes", async () => {
    row();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(apiSend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete this persona?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete persona" }));
    await waitFor(() => expect(apiSend).toHaveBeenCalledWith("DELETE", "/api/personas/pers2345abcd"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a published persona's delete names the permanent tombstone", () => {
    row({ isPublished: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog", { name: "Delete this persona?" })).toHaveTextContent(
      /permanent, attributed tombstone/,
    );
  });
});
