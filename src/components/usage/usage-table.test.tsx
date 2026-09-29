// VT-058 (rule 13): a failed usage load shows its error and NOT the
// "No usage recorded" empty state beside it.

import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { USAGE_API } from "@/lib/api-urls";
import { UsageTable } from "./usage-table";

let response: { data?: unknown; error?: Error } = {};

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({ ...response, isLoading: false, isValidating: false }),
}));

const EMPTY = "No usage recorded for these filters yet.";

beforeEach(() => {
  response = {};
});

function mount() {
  render(<UsageTable mode="user" endpoint={USAGE_API} basePath="/settings/usage" providers={[]} models={[]} />);
}

describe("UsageTable load states", () => {
  it("shows the error without the empty state when the load fails", () => {
    response = { error: new Error("boom") };
    mount();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load usage.");
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("shows the empty state for a loaded, empty log", () => {
    response = {
      data: { rows: [], total: 0, limit: 50, offset: 0, totals: { requests: 0, tokens: 0, costUsd: 0 } },
    };
    mount();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
