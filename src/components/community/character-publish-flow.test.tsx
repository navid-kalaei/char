// The studio opt-in checkbox's default: a FIRST publish pre-checks it (the
// discovery nudge — the stored DB default stays false, so nothing is opted in
// without a human seeing this box), while a REPUBLISH mirrors the creator's
// current catalog choice. The pinned behavior is the `nextSeq` branch in
// `Flow`'s allowGen state — a regression here silently flips consent defaults.

import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CharacterPublishFlow,
  type CharacterPublishFlowProps,
} from "@/components/community/character-publish-flow";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

afterEach(() => vi.clearAllMocks());

function flow(over: Partial<CharacterPublishFlowProps> = {}) {
  return render(
    <CharacterPublishFlow
      active
      character={{
        id: "lineage-1",
        ref: "mrl3kx9qte2f",
        name: "Mirelle",
        description: "desc",
        personality: "p",
        tags: [],
        avatarPath: "/a",
      }}
      publisher={{ name: "Nav", handle: "nav" }}
      nextSeq={1}
      allowImageGeneration={false}
      onClose={vi.fn()}
      onPublished={vi.fn()}
      {...over}
    />,
  );
}

function optInBox(): HTMLInputElement {
  return screen.getByRole("checkbox", {
    name: /generate images of .* in the Studio/i,
  });
}

describe("CharacterPublishFlow — studio opt-in default", () => {
  it("FIRST publish: pre-checked, whatever the (unset) catalog value is", () => {
    flow({ nextSeq: 1, allowImageGeneration: false });
    expect(optInBox().checked).toBe(true);
  });

  it("republish mirrors the creator's current choice — off stays off", () => {
    flow({ nextSeq: 2, allowImageGeneration: false });
    expect(optInBox().checked).toBe(false);
  });

  it("republish mirrors the creator's current choice — on stays on", () => {
    flow({ nextSeq: 3, allowImageGeneration: true });
    expect(optInBox().checked).toBe(true);
  });
});
