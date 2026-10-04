// The header persona menu on the shared DropdownMenu (audit A2): a pick PUTs the
// active persona and closes; a failed switch keeps the menu open on the error
// (rule 13 — a rejected write never reads as done); Escape closes.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PersonaPicker, type PersonaRef } from "./persona-picker";
import { PERSONA_ACTIVE_API } from "@/lib/api-urls";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh, replace: vi.fn() }),
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  ApiError: class ApiError extends Error {},
}));

afterEach(() => vi.clearAllMocks());

const personas: PersonaRef[] = [
  { id: "p1", name: "Mara", title: "", avatarPath: null },
  { id: "p2", name: "Iven", title: "sailor", avatarPath: null },
];

function openPicker() {
  const onSwitched = vi.fn();
  render(<PersonaPicker personas={personas} activeId="p1" onSwitched={onSwitched} />);
  fireEvent.keyDown(screen.getByRole("button", { name: /switch persona/ }), { key: "Enter" });
  return onSwitched;
}

describe("PersonaPicker", () => {
  it("marks the active persona and switches on pick", async () => {
    apiSend.mockResolvedValue({});
    const onSwitched = openPicker();
    expect(screen.getByRole("menuitem", { name: /Mara/ })).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("menuitem", { name: /Iven/ }));
    await waitFor(() => expect(onSwitched).toHaveBeenCalledWith("Iven"));
    expect(apiSend).toHaveBeenCalledWith("PUT", PERSONA_ACTIVE_API, { activeId: "p2" });
    expect(refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("a failed switch stays open on an inline error", async () => {
    apiSend.mockRejectedValue(new Error("nope"));
    const onSwitched = openPicker();
    fireEvent.click(screen.getByRole("menuitem", { name: "No persona" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't switch persona.");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    expect(onSwitched).not.toHaveBeenCalled();
  });

  it("Escape closes", async () => {
    openPicker();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  // VT-099: on the mobile art header the zero-persona door was a 44px text pill
  // that never shrinks, so the collapsed bar truncated the character's name to
  // "Se…". It is an icon there now, the same square as its row-mates.
  it("no personas, mobile scrim: an icon door the size of the row's other buttons", () => {
    render(<PersonaPicker personas={[]} activeId={null} scrim />);
    const door = screen.getByRole("link", { name: "Create a persona" });
    expect(door).toHaveAttribute("href", "/personas/new");
    expect(door).not.toHaveTextContent("persona");
    expect(door).toHaveClass("h-9", "w-9", "pointer-coarse:h-11", "pointer-coarse:w-11", "shrink-0");
  });

  it("no personas, desktop header: keeps the labelled pill (it has the room)", () => {
    render(<PersonaPicker personas={[]} activeId={null} />);
    expect(screen.getByRole("link", { name: "+ persona" })).toHaveAttribute("href", "/personas/new");
  });
});
