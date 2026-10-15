import { afterEach, describe, expect, it, vi } from "vitest";
import { welcomeCreditNote } from "./welcome-credit";

// The welcome may only mention credit the user actually HAS: the signup grant
// waits on email verification and the campaign's budget, so no live grant =
// no note. A celebration never promises money.

function grantsResponse(grants: { kind: string; expiresAt: string | null }[]) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ grants, totalRemainingUsd: 0 })));
}

afterEach(() => vi.unstubAllGlobals());

const signal = () => new AbortController().signal;

describe("welcomeCreditNote", () => {
  it("says nothing when the user has no live grant (unverified, budget out, paused)", async () => {
    grantsResponse([]);
    expect(await welcomeCreditNote(signal())).toBeUndefined();
  });

  it("ignores other promo grants — only the signup grant is the welcome's to mention", async () => {
    grantsResponse([{ kind: "promo_code", expiresAt: null }, { kind: "studio_first_free", expiresAt: null }]);
    expect(await welcomeCreditNote(signal())).toBeUndefined();
  });

  it("names the real expiry date, never a day count", async () => {
    grantsResponse([{ kind: "signup_grant", expiresAt: "2026-10-29T12:00:00.000Z" }]);
    expect(await welcomeCreditNote(signal())).toBe("Free credit on the house to get you started. Use it by Oct 29.");
  });

  it("drops the date when the grant never expires", async () => {
    grantsResponse([{ kind: "signup_grant", expiresAt: null }]);
    expect(await welcomeCreditNote(signal())).toBe("Free credit on the house to get you started.");
  });

  it("rejects on a failed read (the caller shows the welcome without a note)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    await expect(welcomeCreditNote(signal())).rejects.toThrow();
  });
});
