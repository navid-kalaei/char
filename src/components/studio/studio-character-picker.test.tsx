// The in-room character picker's own-library half: the unsearched sections
// render the bounded rows the room was given (with the SERVER count), a
// search is a request to `GET /api/characters?shape=studio` over the whole
// library (a fake server here), "view all" pages the same endpoint, and a
// failed request is an alert with a retry — never "No matches" (rule 13).

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { SWRConfig } from "swr";
import { StudioCharacterPicker } from "./studio-character-picker";
import type { StudioPickerCharacter, StudioPickerPage } from "@/lib/studio/studio-schema";

const server = vi.hoisted(() => ({
  own: [] as StudioPickerCharacter[],
  fail: false,
  apiGet: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiGet: (url: string) => server.apiGet(url) };
});
// jsdom has no matchMedia (useCoarsePointer); fine pointer.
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

function char(name: string, over: Partial<StudioPickerCharacter> = {}): StudioPickerCharacter {
  return {
    ref: name.toLowerCase().replaceAll(" ", "-"),
    name,
    avatarPath: "/a",
    favorite: false,
    lastUsedAt: 0,
    studioUsedAt: 0,
    imageCount: 0,
    ...over,
  };
}

/** The fake endpoint: a name-substring "search" over `server.own`, 48/page. */
function serve(url: string): StudioPickerPage {
  const u = new URL(url, "http://test");
  const q = (u.searchParams.get("q") ?? "").toLowerCase();
  const offset = Number(u.searchParams.get("offset") ?? 0);
  const hits = server.own.filter((r) => r.name.toLowerCase().includes(q));
  return { items: hits.slice(offset, offset + 48), total: hits.length };
}

beforeEach(() => {
  server.own = Array.from({ length: 60 }, (_, i) => char(`Own ${String(i).padStart(2, "0")}`, { lastUsedAt: 60 - i }));
  server.fail = false;
  server.apiGet.mockReset();
  server.apiGet.mockImplementation((url: string) =>
    server.fail ? Promise.reject(new Error("down")) : Promise.resolve(serve(url)),
  );
});

function Picker() {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <StudioCharacterPicker
        current={{ name: "Own 00", avatarPath: "/a" }}
        characters={{ mine: { items: server.own.slice(0, 5), total: 60 }, favorites: { items: [], total: 0 } }}
        community={{ items: [], total: 0 }}
      />
    </SWRConfig>
  );
}

function open() {
  render(<Picker />);
  fireEvent.click(screen.getByRole("button", { name: /Choose character — current/ }));
}
const search = () => screen.getByRole("textbox", { name: "Search characters" });

describe("StudioCharacterPicker — own characters", () => {
  it("the 24–28 px trigger and row avatars ask for the 160 px derivative", () => {
    open();
    const srcs = [...document.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs.length).toBeGreaterThan(1);
    expect(srcs.every((s) => s === "/a?s=160")).toBe(true);
  });

  it("unsearched: the room's bounded rows, the SERVER count, and no request", () => {
    open();
    expect(screen.getByText("My characters · 60")).toBeTruthy();
    expect(screen.getByText("view all (55 more)")).toBeTruthy();
    expect(screen.getByText("Recent")).toBeTruthy();
    expect(server.apiGet).not.toHaveBeenCalled();
  });

  it("a search asks the server over the whole library and finds a row past the sections", async () => {
    open();
    fireEvent.change(search(), { target: { value: "own 59" } });
    expect(await screen.findByRole("link", { name: "Own 59" })).toBeTruthy();
    expect(server.apiGet).toHaveBeenCalledWith("/api/characters?shape=studio&q=own+59&offset=0");
    expect(screen.getByText("Results · 1")).toBeTruthy();
    expect(screen.queryByText(/^My characters ·/)).toBeNull();
  });

  it("a search with no hit says No matches", async () => {
    open();
    fireEvent.change(search(), { target: { value: "zzz" } });
    expect(await screen.findByText("No matches.")).toBeTruthy();
  });

  it("a FAILED search is an alert with a retry, never 'No matches' (rule 13)", async () => {
    server.fail = true;
    open();
    fireEvent.change(search(), { target: { value: "own" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn’t search your characters/);
    expect(screen.queryByText("No matches.")).toBeNull();
    server.fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Own 00" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("view all pages MY CHARACTERS from the same endpoint", async () => {
    open();
    fireEvent.click(screen.getByText("view all (55 more)"));
    fireEvent.click(await screen.findByRole("button", { name: "Show more (12 more)" }));
    expect(await screen.findByRole("link", { name: "Own 59" })).toBeTruthy();
    expect(server.apiGet.mock.calls.map((c) => c[0])).toEqual([
      "/api/characters?shape=studio&offset=0",
      "/api/characters?shape=studio&offset=48",
    ]);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
  });
});
