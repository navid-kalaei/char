// Pins the backfill panel's job-state contract:
//  1. State is judged by the LATEST memory_backfill job — a chat whose failed run
//     was later rebuilt successfully must NOT keep showing "Memory build stopped"
//     (readJobsForChat returns oldest→newest; matching ANY failed row did exactly
//     that).
//  2. The failed card carries a working RESUME affordance that POSTs {resume:true}
//     (continue-from-pointer), not the full-rebuild plain POST.
// Renders the real component (jsdom + RTL); fetch is stubbed — no network.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryBackfillPanel } from "./memory-backfill-panel";

const ESTIMATE = {
  messageCount: 10,
  extractedThrough: 4,
  unprocessed: 6,
  needsBuild: false,
  estimatedCostUsd: 0.005,
  priceKnown: true,
};

function stubFetch(jobs: Array<{ kind: string; status: string; lastError: string | null }>) {
  const fn = vi.fn(async () => ({
    ok: true,
    json: async () => ({ estimate: ESTIMATE, jobs }),
  }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("MemoryBackfillPanel job-state", () => {
  it("ignores an OLD failed job once a later rebuild succeeded", async () => {
    stubFetch([
      { kind: "memory_backfill", status: "failed", lastError: "It broke." },
      { kind: "memory_backfill", status: "done", lastError: null },
    ]);
    const { container } = render(<MemoryBackfillPanel chatRef="c1" refreshKey={0} />);
    // needsBuild=false + latest job done → the panel renders nothing at all.
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByText(/Memory build stopped/)).toBeNull();
  });

  it("shows the failed card with a Resume button when the LATEST job failed, and resumes via a {resume:true} body", async () => {
    const fetchFn = stubFetch([
      { kind: "memory_backfill", status: "done", lastError: null },
      { kind: "memory_backfill", status: "failed", lastError: "Provider quota." },
    ]);
    render(<MemoryBackfillPanel chatRef="c1" refreshKey={0} />);
    await screen.findByText(/Memory build stopped/);
    expect(screen.getByText(/Provider quota\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Resume build/ }));
    await waitFor(() => {
      // `resume` rides the JSON body since the wire-drift fix (709c506e1): the
      // route reads it via readJsonBody and 400s a bodyless POST — the old
      // `?resume=1` query form never worked.
      const resumeCall = fetchFn.mock.calls.find((c: unknown[]) => {
        const init = c[1] as RequestInit | undefined;
        if (init?.method !== "POST" || typeof init.body !== "string") return false;
        try {
          return (JSON.parse(init.body) as { resume?: boolean }).resume === true;
        } catch {
          return false;
        }
      });
      expect(resumeCall).toBeTruthy();
    });
  });

  it("shows progress (no button) while the latest job is live", async () => {
    stubFetch([
      { kind: "memory_backfill", status: "failed", lastError: "old" },
      { kind: "memory_backfill", status: "running", lastError: null },
    ]);
    render(<MemoryBackfillPanel chatRef="c1" refreshKey={0} />);
    await screen.findByText(/Building memory from this history/);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Memory build stopped/)).toBeNull();
  });
});
