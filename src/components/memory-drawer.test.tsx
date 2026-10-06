// Pins the authored-lore LOAD-ERROR contract of the memory drawer (§11.12, audit
// rule 7): a failed lore fetch must NOT collapse into "this character has no lore".
// The parent (chat-panel) owns the fetch, so it hands the drawer `loreError` +
// `onRetryLore`; the drawer must then render a role="alert" "Couldn’t load…" banner
// with a working Retry — and, on the happy path, the books exactly as before.
// Renders the real component (jsdom + RTL); no DB, no network.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthoredLoreViewDTO } from "@/lib/validators";
import { MemoryDrawer } from "./memory-drawer";

// jsdom has no matchMedia; the drawer reads it via useCoarsePointer (the 4f
// long-press branch). Fine pointer by default — the hover-actions branch.
function stubPointer(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string): MediaQueryList => ({
      matches: query.includes("pointer: coarse") ? coarse : false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })
  );
}
beforeEach(() => stubPointer(false));

// The drawer's own memory fetch is the only mount-time network call — stub the
// api-client so the test never touches it. (ApiError stays a real class: the
// component does `err instanceof ApiError`.)
vi.mock("@/lib/api-client", () => ({
  apiGet: vi.fn(async () => ({
    cast: [],
    places: [],
    facts: [],
    autoExtractionPaused: false,
    memoryEnabled: true,
  })),
  apiSend: vi.fn(),
  ApiError: class ApiError extends Error {
    status = 500;
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
// Only renders on an imported chat, and it fetches on mount — out of scope here.
vi.mock("@/components/memory-backfill-panel", () => ({ MemoryBackfillPanel: () => null }));

const LORE: AuthoredLoreViewDTO = {
  entryCount: 1,
  books: [
    {
      id: "book-1",
      name: "Ashfall canon",
      globallyEnabled: false,
      entries: [
        {
          id: "entry-1",
          title: "The Ember Gate",
          content: "A ruined arch at the city's edge.",
          keys: ["gate", "ember"],
          enabled: true,
          constant: false,
        },
      ],
    },
  ],
};

function renderDrawer(props: Partial<React.ComponentProps<typeof MemoryDrawer>> = {}) {
  return render(
    <MemoryDrawer
      chatRef="chat-1"
      characterRef="lin1short2345"
      open
      onClose={vi.fn()}
      refreshKey={0}
      lore={null}
      loreError={false}
      onRetryLore={vi.fn(async () => undefined)}
      {...props}
    />
  );
}

describe("MemoryDrawer — authored lore", () => {
  it("renders the collapsed footer row, expanding to the books", async () => {
    renderDrawer({ lore: LORE });

    // The 4e footer row names the (single) book with its count…
    const row = await screen.findByRole("button", { name: /Ashfall canon/ });
    expect(row).toHaveTextContent("· 1, from the character");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // …and expanding it reveals the read-only entries.
    fireEvent.click(row);
    expect(screen.getByText("The Ember Gate")).toBeInTheDocument();
  });

  it("shows a retry banner — not a silent empty state — when the lore fetch failed", async () => {
    const onRetryLore = vi.fn(async () => undefined);
    renderDrawer({ lore: null, loreError: true, onRetryLore });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t load authored lore.");

    fireEvent.click(screen.getByRole("button", { name: "Retry loading authored lore" }));
    await waitFor(() => expect(onRetryLore).toHaveBeenCalledTimes(1));
  });

  it("stays silent when the character genuinely has no lore", async () => {
    renderDrawer({ lore: { books: [], entryCount: 0 } });

    // No books, no error → no lore row, no alert, and the honest empty state.
    expect(await screen.findByText(/Nothing remembered yet/)).toBeInTheDocument();
    expect(screen.queryByText(/from the character/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("MemoryDrawer — touch row actions (4f)", () => {
  // The long-press bottom sheet is a coarse-pointer-only branch, unreachable in
  // headless Chromium (same reasoning as reaction-bar.test.tsx) — so it's
  // pinned here: long-press a cast row → the 44px action sheet, with the
  // cast-only promote entry and Forget last.
  it("long-press on a cast entry opens the action sheet", async () => {
    stubPointer(true);
    vi.useFakeTimers();
    try {
      const { apiGet } = await import("@/lib/api-client");
      vi.mocked(apiGet).mockResolvedValueOnce({
        cast: [
          {
            id: "ent-1",
            type: "character",
            name: "Mira",
            description: "student",
            state: "",
            aliases: [],
            pinned: false,
            promotedTo: null,
          },
        ],
        places: [],
        facts: [],
        autoExtractionPaused: false,
        memoryEnabled: true,
        scene: null,
      });
      renderDrawer();
      // Flush the drawer's open-fetch (fake timers, so no findBy* waiting).
      await act(async () => {});

      const row = screen.getByText("Mira").closest("li");
      expect(row).not.toBeNull();
      fireEvent.touchStart(row as HTMLElement, {
        touches: [{ clientX: 10, clientY: 10 }],
      });
      act(() => {
        vi.advanceTimersByTime(500);
      });

      const sheet = screen.getByRole("dialog", { name: "Mira — actions" });
      expect(sheet).toHaveTextContent("Pin — always send");
      expect(sheet).toHaveTextContent("Edit");
      expect(sheet).toHaveTextContent("Save as character");
      expect(sheet).toHaveTextContent("Forget this");
    } finally {
      vi.useRealTimers();
    }
  });

  // Nothing else on a phone says the rows have actions, so touch gets one line
  // naming the gesture — and only where the gesture is armed (coarse + rows).
  const HINT = "Press and hold a memory to pin, edit or forget it.";
  const ONE_FACT = {
    cast: [],
    places: [],
    facts: [
      {
        id: "ent-2",
        type: "fact",
        name: "The lighthouse is dark",
        description: "",
        state: "",
        aliases: [],
        pinned: false,
        promotedTo: null,
      },
    ],
    autoExtractionPaused: false,
    memoryEnabled: true,
    scene: null,
  };

  it("touch shows the long-press hint over the memories", async () => {
    stubPointer(true);
    const { apiGet } = await import("@/lib/api-client");
    vi.mocked(apiGet).mockResolvedValueOnce(ONE_FACT);
    renderDrawer();
    expect(await screen.findByText(HINT)).toBeInTheDocument();
  });

  it("a mouse gets no hint (it has the hover cluster)", async () => {
    const { apiGet } = await import("@/lib/api-client");
    vi.mocked(apiGet).mockResolvedValueOnce(ONE_FACT);
    renderDrawer();
    // Facts starts collapsed: its header (with the count) proves the load landed.
    expect(await screen.findByRole("button", { name: /Facts/ })).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it("touch with nothing remembered gets no hint", async () => {
    stubPointer(true);
    renderDrawer();
    expect(await screen.findByText(/Nothing remembered yet/)).toBeInTheDocument();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});

describe("MemoryDrawer — Remember / Set scene row (audit M4)", () => {
  it("Remember opens the inline form and posts the same fact body as the typed verb", async () => {
    const { apiSend } = await import("@/lib/api-client");
    vi.mocked(apiSend).mockResolvedValueOnce({});
    const onView = vi.fn();
    renderDrawer({ onView });
    await waitFor(() => expect(onView).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Remember" }));
    fireEvent.change(screen.getByRole("textbox", { name: "What to remember" }), {
      target: { value: "  Mira hates the sea  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));

    await waitFor(() =>
      expect(apiSend).toHaveBeenCalledWith("POST", "/api/chats/chat-1/memory", {
        type: "fact",
        name: "Mira hates the sea",
        description: "Mira hates the sea",
      })
    );
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "What to remember" })).not.toBeInTheDocument()
    );
  });

  it("a failed Remember keeps the form and the text, and says so", async () => {
    const { apiSend } = await import("@/lib/api-client");
    vi.mocked(apiSend).mockRejectedValueOnce(new Error("boom"));
    renderDrawer();
    fireEvent.click(await screen.findByRole("button", { name: "Remember" }));
    const box = screen.getByRole("textbox", { name: "What to remember" });
    fireEvent.change(box, { target: { value: "the key is under the mat" } });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));

    expect(await screen.findByText("Couldn’t remember that. Try again.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "What to remember" })).toHaveValue("the key is under the mat");
  });

  it("Set scene opens the scene card's own edit form, seeded from the scene", async () => {
    const { apiGet } = await import("@/lib/api-client");
    vi.mocked(apiGet).mockResolvedValueOnce({
      cast: [],
      places: [],
      facts: [],
      autoExtractionPaused: false,
      memoryEnabled: true,
      scene: { location: "Skerry Point lighthouse", time: "night", present: [] },
    });
    renderDrawer();
    expect(await screen.findByText("Skerry Point lighthouse")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Set scene" }));
    expect(screen.getByRole("textbox", { name: "Scene location" })).toHaveValue("Skerry Point lighthouse");
    expect(screen.getByRole("button", { name: "Save scene" })).toBeInTheDocument();
  });

  it("the row is absent when memory is turned off", async () => {
    const { apiGet } = await import("@/lib/api-client");
    vi.mocked(apiGet).mockResolvedValueOnce({
      cast: [],
      places: [],
      facts: [],
      autoExtractionPaused: false,
      memoryEnabled: false,
      scene: null,
    });
    const onView = vi.fn();
    renderDrawer({ onView });
    await waitFor(() => expect(onView).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "Remember" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Set scene" })).not.toBeInTheDocument();
  });
});
