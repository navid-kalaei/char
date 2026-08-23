// The session pill's grammar: inline rename with NO dialog (Enter saves via
// PATCH, Esc cancels clean), delete that promises the thread-only rule in its
// confirm copy, and + New session routing to the fresh session's URL.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPill } from "./session-pill";
import type { StudioSessionListItem } from "@/lib/studio/studio-schema";
import { STUDIO_SESSIONS_API } from "@/lib/api-urls";
import { StudioSessionCreatedSchema } from "@/lib/validators";

const apiSend = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});
const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
}));

const onChanged = vi.fn();

function session(over: Partial<StudioSessionListItem> = {}): StudioSessionListItem {
  return {
    // §10 A2: the wire id IS the short ref — there is no second field.
    id: "sess2345abcd",
    title: "Cliff series",
    titleLocked: false,
    openerText: null,
    createdAt: 1,
    updatedAt: 2,
    turnCount: 3,
    thumbHash: null,
    ...over,
  };
}

function pill(sessions = [session()]) {
  return render(
    <SessionPill
      characterRef="char2345abcd"
      sessions={sessions}
      currentRef="sess2345abcd"
      currentTitle="Cliff series"
      onChanged={onChanged}
    />,
  );
}

function open() {
  fireEvent.click(screen.getByRole("button", { name: /sessions — current/i }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SessionPill", () => {
  it("inline rename: ✎ → input, Enter PATCHes the new title (no dialog)", async () => {
    pill();
    open();
    fireEvent.click(screen.getByRole("button", { name: /rename cliff series/i }));
    const input = screen.getByLabelText(/session title/i);
    fireEvent.change(input, { target: { value: "Rooftop set" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("PATCH", "/api/studio/sessions/sess2345abcd", {
        title: "Rooftop set",
      }),
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it("inline rename: Esc cancels without any request", () => {
    pill();
    open();
    fireEvent.click(screen.getByRole("button", { name: /rename/i }));
    const input = screen.getByLabelText(/session title/i);
    fireEvent.change(input, { target: { value: "abandoned" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(apiSend).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/session title/i)).not.toBeInTheDocument();
  });

  it("an unchanged title saves nothing", async () => {
    pill();
    open();
    fireEvent.click(screen.getByRole("button", { name: /rename/i }));
    fireEvent.keyDown(screen.getByLabelText(/session title/i), { key: "Enter" });
    await waitFor(() => expect(apiSend).not.toHaveBeenCalled());
  });

  it("delete confirms with the thread-only promise, then DELETEs", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    pill();
    open();
    fireEvent.click(screen.getByRole("button", { name: /delete cliff series/i }));
    expect(confirm.mock.calls[0]?.[0]).toMatch(/images stay in the library/i);
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("DELETE", "/api/studio/sessions/sess2345abcd"),
    );
    // Deleting the CURRENT session routes back to the character's studio.
    await waitFor(() => expect(push).toHaveBeenCalledWith("/studio/char2345abcd"));
    confirm.mockRestore();
  });

  it("a declined confirm deletes nothing", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pill();
    open();
    fireEvent.click(screen.getByRole("button", { name: /delete/i }));
    expect(apiSend).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("+ New session POSTs and routes to the fresh session's URL", async () => {
    apiSend.mockResolvedValueOnce({ session: { id: "fresh2345abc" } });
    pill();
    open();
    fireEvent.click(screen.getByRole("button", { name: /\+ new session/i }));
    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith(
        "POST",
        STUDIO_SESSIONS_API,
        { characterRef: "char2345abcd" },
        StudioSessionCreatedSchema,
      ),
    );
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/studio/char2345abcd/fresh2345abc"),
    );
  });
});
