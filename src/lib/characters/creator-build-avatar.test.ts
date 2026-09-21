// Audit C-H1 / C-L5: applying a rendered portrait as the avatar must never
// throw out of the build — a `CharacterEditConflict` (the user edited the card
// while the render was in flight) used to strand the member `running` forever
// on the late-attach path. One CAS retry on a fresh read, then "apply lost".
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/images/library", () => ({ applyImageAsAvatar: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn(), postDiscordBilling: vi.fn() }));

import { CharacterEditConflict } from "@/lib/characters/characters";
import { applyPortraitAvatar } from "@/lib/characters/creator-build";
import { applyImageAsAvatar } from "@/lib/images/library";
import { reportError } from "@/lib/report-error";

const apply = vi.mocked(applyImageAsAvatar);
const ok = { ok: true, kind: "character", avatarUrl: "/a", version: 2, changed: true, cardId: "card2" } as const;

afterEach(() => vi.clearAllMocks());

describe("applyPortraitAvatar", () => {
  it("applies on the first try", async () => {
    apply.mockResolvedValueOnce(ok);
    await expect(applyPortraitAvatar("u", "img", "lin")).resolves.toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("a CAS miss is retried ONCE on a fresh read", async () => {
    apply.mockRejectedValueOnce(new CharacterEditConflict()).mockResolvedValueOnce(ok);
    await expect(applyPortraitAvatar("u", "img", "lin")).resolves.toBe(true);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("a second CAS miss is reported and returns false — never throws", async () => {
    apply.mockRejectedValue(new CharacterEditConflict());
    await expect(applyPortraitAvatar("u", "img", "lin")).resolves.toBe(false);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it("any other throw, and a not-ok result, are reported and return false", async () => {
    apply.mockRejectedValueOnce(new Error("db down"));
    await expect(applyPortraitAvatar("u", "img", "lin")).resolves.toBe(false);
    apply.mockResolvedValueOnce({ ok: false, code: "bytes_missing", message: "gone" });
    await expect(applyPortraitAvatar("u", "img", "lin")).resolves.toBe(false);
    expect(reportError).toHaveBeenCalledTimes(2);
  });
});
