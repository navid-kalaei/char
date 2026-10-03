// The guest studio: the composer is real, but a send never generates — it
// carries the draft to /login?next=<the studio door with ?prompt=>. The two
// load-bearing assertions: the draft survives the hop URL-encoded, and an
// over-cap draft shows the composer's inline error WITHOUT navigating.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STUDIO_TURN_TEXT_MAX } from "@/lib/studio/studio-schema";
import { GuestStudio } from "./guest-studio";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
}));
const track = vi.fn();
vi.mock("@/lib/analytics/analytics-client", () => ({
  track: (...args: unknown[]) => track(...args),
}));

// jsdom has no matchMedia (useCoarsePointer in the composer).
vi.stubGlobal(
  "matchMedia",
  (query: string): MediaQueryList => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
);

function guest(images: { publicId: string; tileUrl: string }[] = []) {
  return render(
    <GuestStudio
      character={{ id: "pub1", cardId: "card1", name: "Seraphine", tags: ["fantasy"], tagline: "A knight." }}
      images={images}
      starters={["Portrait at dusk"]}
    />,
  );
}

async function send(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: /send/i }));
}

beforeEach(() => {
  push.mockReset();
  track.mockReset();
});

describe("GuestStudio", () => {
  it("renders the public card, the starter chip and the gallery strip", () => {
    guest([{ publicId: "img1", tileUrl: "/img/h1?tile=1" }]);
    expect(screen.getByRole("heading", { level: 1, name: "Seraphine" })).toBeTruthy();
    expect(screen.getByText("fantasy")).toBeTruthy();
    expect(screen.getByText("Portrait at dusk")).toBeTruthy();
    expect(screen.getByRole("link", { name: "" }).getAttribute("href")).toBe("/i/img1");
  });

  it("hides the strip when the character has no public images", () => {
    guest();
    expect(screen.queryByText(/Images of/)).toBeNull();
  });

  it("a send carries the draft to /login?next=<studio door>, never generates", async () => {
    guest();
    await send("a knight at dawn");
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    const url = String(push.mock.calls[0]?.[0]);
    expect(url.startsWith("/login?next=")).toBe(true);
    expect(decodeURIComponent(url.slice("/login?next=".length))).toBe(
      "/start/pub1?to=images&prompt=a+knight+at+dawn",
    );
    // Metadata only — the prompt text never reaches analytics.
    expect(track).toHaveBeenCalledWith("guest_prompt_submitted", { character: "pub1" });
  });

  it("an over-cap draft shows the inline error and does not navigate", async () => {
    guest();
    await send("x".repeat(STUDIO_TURN_TEXT_MAX + 1));
    await waitFor(() => expect(screen.getByText(/Keep it under/)).toBeTruthy());
    expect(push).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    // The draft is kept, not wiped.
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value.length).toBe(STUDIO_TURN_TEXT_MAX + 1);
  });
});
