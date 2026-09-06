// Fragility audit #26 — proves the picker DOM: a load failure renders an honest
// "Couldn’t load … / Retry" affordance, NOT the "$0.00 / No Char models" empty
// state it used to fake. Renders the real component (jsdom + RTL).

import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharModelPicker } from "./connection-form-sections";

afterEach(cleanup);

const MODELS = [
  { id: "char-a", name: "Char A", description: "Test", pricing: "fixed" as const, inputPerMillion: 1, outputPerMillion: 2 },
];

function props(over: Partial<Parameters<typeof CharModelPicker>[0]> = {}) {
  return {
    balanceUsd: null,
    loading: false,
    models: [] as typeof MODELS,
    catalogError: false,
    balanceError: false,
    onRetryCatalog: vi.fn(),
    onRetryBalance: vi.fn(),
    retryingCatalog: false,
    retryingBalance: false,
    selectedModel: "",
    onSelect: vi.fn(),
    ...over,
  };
}

describe("CharModelPicker — failure path (audit #26)", () => {
  it("balance error renders Retry, NOT '$0'", () => {
    render(<CharModelPicker {...props({ balanceError: true })} />);
    expect(screen.getByText(/couldn’t load your balance/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry loading your balance/i })).toBeEnabled();
    expect(screen.queryByText(/\$0\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/spendable balance/i)).not.toBeInTheDocument();
  });

  it("catalog error renders Retry, NOT the 'no models configured' empty note", () => {
    render(<CharModelPicker {...props({ catalogError: true })} />);
    expect(screen.getByText(/couldn’t load the model catalog/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry loading models/i })).toBeEnabled();
    expect(screen.queryByText(/no char models are available/i)).not.toBeInTheDocument();
  });

  it("retry button is disabled and reads 'Retrying…' while a retry is in flight", () => {
    render(<CharModelPicker {...props({ catalogError: true, retryingCatalog: true })} />);
    const btn = screen.getByRole("button", { name: /retry loading models/i });
    expect(btn).toBeDisabled();
    expect(btn).toHaveTextContent("Retrying…");
  });

  it("errors surface as role=alert (screen-reader announced)", () => {
    render(<CharModelPicker {...props({ catalogError: true, balanceError: true })} />);
    expect(screen.getAllByRole("alert")).toHaveLength(2);
  });

  it("genuine empty (loaded, no error) still shows the 'ask an admin' note", () => {
    render(<CharModelPicker {...props({ models: [] })} />);
    expect(screen.getByText(/no char models are available/i)).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t load/i)).not.toBeInTheDocument();
  });

  it("happy path renders balance + model cards, no error affordance", () => {
    render(<CharModelPicker {...props({ balanceUsd: 12.5, models: MODELS })} />);
    expect(screen.getByText("$12.50")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Char A/ })).toBeInTheDocument();
    expect(screen.queryByText(/couldn’t load/i)).not.toBeInTheDocument();
  });
});
