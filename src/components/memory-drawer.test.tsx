// Pins the authored-lore LOAD-ERROR contract of the memory drawer (§11.12, audit
// rule 7): a failed lore fetch must NOT collapse into "this character has no lore".
// The parent (chat-panel) owns the fetch, so it hands the drawer `loreError` +
// `onRetryLore`; the drawer must then render a role="alert" "Couldn’t load…" banner
// with a working Retry — and, on the happy path, the books exactly as before.
// Renders the real component (jsdom + RTL); no DB, no network.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AuthoredLoreViewDTO } from "@/lib/validators";
import { MemoryDrawer } from "./memory-drawer";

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
      chatId="chat-1"
      characterId="lin-1"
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
  it("renders the books when the lore loaded", async () => {
    renderDrawer({ lore: LORE });

    expect(await screen.findByText("Ashfall canon")).toBeInTheDocument();
    expect(screen.getByText("The Ember Gate")).toBeInTheDocument();
    // Happy path shows the count, never a failure affordance.
    expect(screen.getByText("1 lore")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a retry banner — not a silent empty state — when the lore fetch failed", async () => {
    const onRetryLore = vi.fn(async () => undefined);
    renderDrawer({ lore: null, loreError: true, onRetryLore });

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn’t load authored lore.");
    // The header must not claim there's nothing to show — that's the bug this guards.
    expect(screen.getByText("lore unavailable")).toBeInTheDocument();
    expect(screen.queryByText("nothing yet")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry loading authored lore" }));
    await waitFor(() => expect(onRetryLore).toHaveBeenCalledTimes(1));
  });

  it("stays silent when the character genuinely has no lore", async () => {
    renderDrawer({ lore: { books: [], entryCount: 0 } });

    // No books, no error → no section, no alert, and the honest "nothing yet".
    expect(await screen.findByText("nothing yet")).toBeInTheDocument();
    expect(screen.queryByText("Authored lore")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
