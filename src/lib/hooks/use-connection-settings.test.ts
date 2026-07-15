// End-to-end client wiring for the Char panel (audit #26), with REAL SWR and a
// mocked apiGet. Covers the subtle case live-testing surfaced: /api/char-models
// swallows a catalog LOAD failure into 200 `{ models: [], error:
// "catalog_unavailable" }`, so the hook must treat that as an error — not a
// valid empty catalog — or the outage hides behind the "no models" empty state.

import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-client", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api-client")>();
  return { ...actual, apiGet: vi.fn() };
});
import { apiGet } from "@/lib/api-client";
import { useConnectionSettings } from "@/lib/hooks/use-connection-settings";
import type { InitialCharPanel } from "@/lib/connection/connection-types";

const apiGetMock = vi.mocked(apiGet);
afterEach(() => vi.clearAllMocks());

const MODELS = [
  { id: "char-a", name: "Char A", description: "", inputPerMillion: 1, outputPerMillion: 2 },
];

// Fresh SWR cache per render + no dedupe, so tests don't leak state into each other.
function wrapper({ children }: { children: ReactNode }) {
  return createElement(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } }, children);
}

/** Route each SWR fetch by URL to a resolved value or a thrown error. */
function routes(map: { catalog?: unknown; balance?: unknown; catalogThrows?: boolean; balanceThrows?: boolean }) {
  apiGetMock.mockImplementation(async (url: string) => {
    if (url.includes("char-models")) {
      if (map.catalogThrows) throw new Error("500");
      return map.catalog;
    }
    if (map.balanceThrows) throw new Error("500");
    return map.balance;
  });
}

function render(isChar = true, initial?: InitialCharPanel) {
  return renderHook(() => useConnectionSettings(isChar, initial), { wrapper });
}

describe("useConnectionSettings (audit #26, real SWR)", () => {
  it("happy path: catalog + balance load → data, no errors", async () => {
    routes({ catalog: { models: MODELS }, balance: { availableUsd: 5 } });
    const { result } = render();
    await waitFor(() => expect(result.current.charModels).toHaveLength(1));
    expect(result.current.balanceUsd).toBe(5);
    expect(result.current.catalogError).toBe(false);
    expect(result.current.balanceError).toBe(false);
  });

  it("catalog route returns swallowed 200 {models:[], error} → catalogError (NOT empty)", async () => {
    routes({ catalog: { models: [], error: "catalog_unavailable" }, balance: { availableUsd: 5 } });
    const { result } = render();
    await waitFor(() => expect(result.current.catalogError).toBe(true));
    // Balance still fine — one section failing doesn't blank the other.
    expect(result.current.balanceUsd).toBe(5);
    expect(result.current.balanceError).toBe(false);
  });

  it("genuinely-empty catalog (200 {models:[]}, no error) → empty, NOT error", async () => {
    routes({ catalog: { models: [] }, balance: { availableUsd: 0 } });
    const { result } = render();
    await waitFor(() => expect(result.current.balanceUsd).toBe(0));
    expect(result.current.catalogError).toBe(false);
    expect(result.current.charModels).toEqual([]);
  });

  it("balance route 500s → balanceError, catalog still fine", async () => {
    routes({ catalog: { models: MODELS }, balanceThrows: true });
    const { result } = render();
    await waitFor(() => expect(result.current.balanceError).toBe(true));
    expect(result.current.charModels).toHaveLength(1);
    expect(result.current.catalogError).toBe(false);
  });

  it("seed failed but live routes recover → data, error cleared", async () => {
    routes({ catalog: { models: MODELS }, balance: { availableUsd: 3 } });
    const seed: InitialCharPanel = { models: { ok: false }, balanceUsd: { ok: false } };
    const { result } = render(true, seed);
    await waitFor(() => expect(result.current.charModels).toHaveLength(1));
    expect(result.current.catalogError).toBe(false);
    expect(result.current.balanceError).toBe(false);
    expect(result.current.balanceUsd).toBe(3);
  });

  it("non-managed source → no fetch, everything inert", async () => {
    routes({ catalog: { models: MODELS }, balance: { availableUsd: 5 } });
    const { result } = render(false);
    expect(result.current.charModels).toEqual([]);
    expect(result.current.catalogError).toBe(false);
    expect(result.current.balanceError).toBe(false);
    expect(apiGetMock).not.toHaveBeenCalled();
  });
});
