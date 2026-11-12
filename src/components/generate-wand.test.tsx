// The wand's autoStart pending window (the image studio's "field arrives
// pre-filled, never empty"): the entitlement probe runs BEFORE the auto-derive,
// and that wait must read as generating to the host — otherwise the studio
// paints an empty, misleading prompt field until the probe answers.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TASK_GENERATIONS_API } from "@/lib/api-urls";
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

function Host({ autoStart, onGeneratingChange, confirmRegenerate, chatRef }: {
  chatRef?: string;
  autoStart: boolean;
  onGeneratingChange: (v: boolean) => void;
  confirmRegenerate?: boolean;
}) {
  const { trigger, panel } = useGenerateWand({
    task: "image_prompt_from_character",
    variables: {},
    ...(chatRef ? { chatRef } : {}),
    label: "Suggest a prompt",
    onAccept: () => {},
    onGeneratingChange,
    autoStart,
    fillOnResult: autoStart,
    ...(confirmRegenerate !== undefined ? { confirmRegenerate } : {}),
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

// Regenerating over a hand-edited prompt asks in the app's ConfirmDialog (never
// window.confirm), and only when the host says there is something to lose.
describe("useGenerateWand — regenerate over an edited prompt", () => {
  const generations = () =>
    apiSend.mock.calls.filter((c) => c[0] === "POST" && c[1] === TASK_GENERATIONS_API).length;

  async function filled(confirmRegenerate: boolean) {
    apiGet.mockResolvedValue({ managed: true });
    apiSend.mockResolvedValue({ runRef: "r1", groupId: "g", attempt: 1, model: "m", output: "a fox" });
    render(<Host autoStart onGeneratingChange={() => {}} confirmRegenerate={confirmRegenerate} />);
    return screen.findByRole("button", { name: /regenerate suggestion/i });
  }

  it("asks first; Keep mine keeps the text, Replace prompt regenerates", async () => {
    const native = vi.spyOn(window, "confirm");
    const regen = await filled(true);
    expect(generations()).toBe(1);

    fireEvent.click(regen);
    let dialog = screen.getByRole("dialog", { name: "Replace your edited prompt?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep mine" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(generations()).toBe(1);

    fireEvent.click(regen);
    dialog = screen.getByRole("dialog", { name: "Replace your edited prompt?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace prompt" }));
    await waitFor(() => expect(generations()).toBe(2));
    expect(native).not.toHaveBeenCalled();
    native.mockRestore();
  });

  it("an unedited prompt regenerates without asking", async () => {
    const regen = await filled(false);
    fireEvent.click(regen);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(generations()).toBe(2));
  });
});

describe("useGenerateWand — chatRef", () => {
  it("rides on the generation request when given, and is absent otherwise", async () => {
    apiGet.mockResolvedValue({ managed: true });
    apiSend.mockReturnValue(new Promise(() => {}));
    render(<Host autoStart onGeneratingChange={() => {}} chatRef="cht1" />);
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    expect(apiSend.mock.calls[0]?.[2]).toMatchObject({ task: "image_prompt_from_character", chatRef: "cht1" });
    cleanup();
    apiSend.mockClear();
    render(<Host autoStart onGeneratingChange={() => {}} />);
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    expect(apiSend.mock.calls[0]?.[2]).not.toHaveProperty("chatRef");
  });
});
