// Fragility audit #26 — the failure path IS the feature.
//
// Two layers, both DB-free:
//   1. loadInitialChar  — the SERVER discriminant: a thrown loader must produce
//      { ok: false }, NOT a swallowed empty ([] / null). Deps are injected so we
//      simulate a Postgres outage without a live DB.
//   2. resolveCharPanel — the CLIENT render decision: a failed load surfaces as
//      an *error* (so the picker shows Retry), a successful-but-empty load stays
//      *empty*, and a seed that succeeded keeps rendering through a later blip.

import { describe, it, expect } from "vitest";
import { loadInitialChar, type CharPanelDeps } from "@/lib/connection/char-panel";
import { resolveCharPanel, type InitialCharPanel } from "@/lib/connection/connection-types";

const MODELS = [
  { id: "char-a", name: "Char A", description: "", pricing: "fixed" as const, inputPerMillion: 1, outputPerMillion: 2 },
];

function deps(over: Partial<CharPanelDeps>): CharPanelDeps {
  return {
    isManaged: () => true,
    getModels: async () => MODELS,
    getBalanceUsd: async () => 12.5,
    ...over,
  };
}

describe("loadInitialChar (server discriminant)", () => {
  it("returns undefined for a non-managed source (panel not shown)", async () => {
    const out = await loadInitialChar("u1", "openrouter", deps({ isManaged: () => false }));
    expect(out).toBeUndefined();
  });

  it("happy path: both sources loaded → ok with values", async () => {
    const out = await loadInitialChar("u1", "char", deps({}));
    expect(out).toEqual({
      models: { ok: true, value: MODELS },
      balanceUsd: { ok: true, value: 12.5 },
    });
  });

  it("genuinely-empty catalog / zero balance stays ok (not an error)", async () => {
    const out = await loadInitialChar(
      "u1",
      "char",
      deps({ getModels: async () => [], getBalanceUsd: async () => 0 }),
    );
    expect(out).toEqual({
      models: { ok: true, value: [] },
      balanceUsd: { ok: true, value: 0 },
    });
  });

  it("catalog load throws → models { ok:false }, balance still ok (no cross-blanking)", async () => {
    const out = await loadInitialChar(
      "u1",
      "char",
      deps({
        getModels: async () => {
          throw new Error("db down");
        },
      }),
    );
    expect(out?.models).toEqual({ ok: false });
    expect(out?.balanceUsd).toEqual({ ok: true, value: 12.5 });
  });

  it("balance load throws → balance { ok:false }, catalog still ok", async () => {
    const out = await loadInitialChar(
      "u1",
      "char",
      deps({
        getBalanceUsd: async () => {
          throw new Error("db down");
        },
      }),
    );
    expect(out?.balanceUsd).toEqual({ ok: false });
    expect(out?.models).toEqual({ ok: true, value: MODELS });
  });

  it("both throw → neither is swallowed into an empty product state", async () => {
    const boom = async () => {
      throw new Error("db down");
    };
    const out = await loadInitialChar(
      "u1",
      "char",
      deps({ getModels: boom, getBalanceUsd: boom }),
    );
    expect(out).toEqual({ models: { ok: false }, balanceUsd: { ok: false } });
  });
});

// The client-render decision. `live` mirrors what the SWR hook derives.
const NO_LIVE = {
  models: undefined,
  balanceUsd: undefined,
  modelsFetchError: false,
  balanceFetchError: false,
  modelsLoading: false,
  balanceLoading: false,
};

describe("resolveCharPanel (render decision)", () => {
  it("seed failed + no live data → ERROR, not a fake empty '$0 / no models'", () => {
    const seed: InitialCharPanel = { models: { ok: false }, balanceUsd: { ok: false } };
    const v = resolveCharPanel(seed, NO_LIVE);
    expect(v.catalogError).toBe(true);
    expect(v.balanceError).toBe(true);
    // Not masquerading as a legitimate empty state:
    expect(v.loadingChar).toBe(false);
    expect(v.charModels).toEqual([]); // guarded by catalogError in the UI
    expect(v.balanceUsd).toBeNull();
  });

  it("seed succeeded-but-empty → EMPTY, never error", () => {
    const seed: InitialCharPanel = { models: { ok: true, value: [] }, balanceUsd: { ok: true, value: 0 } };
    const v = resolveCharPanel(seed, { ...NO_LIVE, models: [], balanceUsd: 0 });
    expect(v.catalogError).toBe(false);
    expect(v.balanceError).toBe(false);
    expect(v.charModels).toEqual([]);
    expect(v.balanceUsd).toBe(0);
  });

  it("seed succeeded with data → renders it", () => {
    const seed: InitialCharPanel = {
      models: { ok: true, value: MODELS },
      balanceUsd: { ok: true, value: 12.5 },
    };
    const v = resolveCharPanel(seed, { ...NO_LIVE, models: MODELS, balanceUsd: 12.5 });
    expect(v.catalogError).toBe(false);
    expect(v.charModels).toEqual(MODELS);
    expect(v.balanceUsd).toBe(12.5);
  });

  it("one section fails, the other succeeds → independent (no cross-blanking)", () => {
    const seed: InitialCharPanel = {
      models: { ok: true, value: MODELS },
      balanceUsd: { ok: false },
    };
    const v = resolveCharPanel(seed, { ...NO_LIVE, models: MODELS });
    expect(v.catalogError).toBe(false);
    expect(v.charModels).toEqual(MODELS);
    expect(v.balanceError).toBe(true);
  });

  it("recovery: seed failed but live fetch then succeeds → data, error cleared", () => {
    const seed: InitialCharPanel = { models: { ok: false }, balanceUsd: { ok: false } };
    const v = resolveCharPanel(seed, { ...NO_LIVE, models: MODELS, balanceUsd: 3 });
    expect(v.catalogError).toBe(false);
    expect(v.charModels).toEqual(MODELS);
    expect(v.balanceError).toBe(false);
    expect(v.balanceUsd).toBe(3);
  });

  it("stale-but-honest: seed succeeded, a later background revalidation errors → keep showing data", () => {
    const seed: InitialCharPanel = {
      models: { ok: true, value: MODELS },
      balanceUsd: { ok: true, value: 5 },
    };
    const v = resolveCharPanel(seed, {
      ...NO_LIVE,
      models: MODELS,
      balanceUsd: 5,
      modelsFetchError: true,
      balanceFetchError: true,
    });
    expect(v.catalogError).toBe(false); // we still have data → no scary error over good data
    expect(v.balanceError).toBe(false);
    expect(v.charModels).toEqual(MODELS);
  });

  it("live fetch errors with nothing seeded → error", () => {
    const v = resolveCharPanel(undefined, { ...NO_LIVE, modelsFetchError: true, balanceFetchError: true });
    expect(v.catalogError).toBe(true);
    expect(v.balanceError).toBe(true);
  });
});
