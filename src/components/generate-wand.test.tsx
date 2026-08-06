// The wand's autoStart pending window (the image studio's "field arrives
// pre-filled, never empty"): the entitlement probe runs BEFORE the auto-derive,
// and that wait must read as generating to the host — otherwise the studio
// paints an empty, misleading prompt field until the probe answers.

import { render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useGenerateWand } from "./generate-wand";

const apiGet = vi.fn();
const apiSend = vi.fn();

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return {
    ...actual,
    apiGet: (...args: unknown[]) => apiGet(...args),
    apiSend: (...args: unknown[]) => apiSend(...args),
  };
});

vi.mock("@/lib/analytics/analytics-events-client", () => ({ recordEvent: vi.fn() }));

function Host({ autoStart, onGeneratingChange }: {
  autoStart: boolean;
  onGeneratingChange: (v: boolean) => void;
}) {
  const { trigger, panel } = useGenerateWand({
    task: "image_prompt_from_character",
    variables: {},
    label: "Suggest a prompt",
    onAccept: () => {},
    onGeneratingChange,
    autoStart,
    fillOnResult: autoStart,
  });
  return (
    <>
      {trigger}
      {panel}
    </>
  );
}

beforeEach(() => {
  apiGet.mockReset();
  apiSend.mockReset();
});

describe("useGenerateWand — autoStart reports the probe wait as generating", () => {
  it("is generating from first paint while the entitlement probe is in flight", () => {
    apiGet.mockReturnValue(new Promise(() => {})); // probe never answers
    const onGeneratingChange = vi.fn();
    render(<Host autoStart onGeneratingChange={onGeneratingChange} />);
    expect(onGeneratingChange).toHaveBeenLastCalledWith(true);
  });

  it("drops back to not-generating when the probe answers BYOK (no auto-derive)", async () => {
    apiGet.mockResolvedValue({ managed: false });
    const onGeneratingChange = vi.fn();
    render(<Host autoStart onGeneratingChange={onGeneratingChange} />);
    await waitFor(() => expect(onGeneratingChange).toHaveBeenLastCalledWith(false));
    expect(apiSend).not.toHaveBeenCalled(); // BYOK: nothing to spend
  });

  it("stays generating straight through probe → derive for a managed user", async () => {
    apiGet.mockResolvedValue({ managed: true });
    apiSend.mockReturnValue(new Promise(() => {})); // derive in flight
    const onGeneratingChange = vi.fn();
    render(<Host autoStart onGeneratingChange={onGeneratingChange} />);
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    // waitFor the EMIT, don't assert it synchronously off the back of apiSend:
    // reporting `generating` is a SEPARATE effect keyed on `phase`, so apiSend
    // having been called does not mean the re-render that flips phase→"loading"
    // (and emits `true`) has flushed. In between, the effect can emit one
    // transient `false` — managed resolved, phase still stale — which React
    // re-renders past before paint, so it is invisible to users but visible to a
    // synchronous assertion. Locally the DOM settles before waitFor's next poll;
    // a loaded CI runner caught the window and read that `false` as the last call.
    await waitFor(() => expect(onGeneratingChange).toHaveBeenLastCalledWith(true));
  });

  it("a plain (non-autoStart) wand never reports generating on mount", async () => {
    apiGet.mockResolvedValue({ managed: true });
    const onGeneratingChange = vi.fn();
    render(<Host autoStart={false} onGeneratingChange={onGeneratingChange} />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(onGeneratingChange).not.toHaveBeenCalledWith(true);
  });
});
