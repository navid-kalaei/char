// The limiter's failure posture (image-flows audit CH-M1): a DB error is
// fail-open for a user's own-data brake and fail-CLOSED for a bucket whose hit
// costs the platform money. Only the posture is unit-tested here — the atomic
// burst behaviour needs a real Postgres and lives in scripts/image-tests.ts.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/index", () => ({
  db: { transaction: vi.fn(() => Promise.reject(new Error("connection refused"))) },
  chatRateHit: {},
}));

import { checkRateLimit } from "./rate-limit";

describe("checkRateLimit on a DB error", () => {
  it("fails OPEN for a user's own-data brake (chat)", async () => {
    const r = await checkRateLimit({ bucket: "chat", subject: "u1", perMin: 5, perDay: 50 });
    expect(r.ok).toBe(true);
  });

  it("fails CLOSED for a platform-paid bucket (image_generate), with a Retry-After", async () => {
    const r = await checkRateLimit({ bucket: "image_generate", subject: "u1", perMin: 5, perDay: 50 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.retryAfterSec).toBeGreaterThan(0);
  });

  it("a disabled bucket never touches the DB", async () => {
    const r = await checkRateLimit({ bucket: "promo_redeem", subject: "u1", perMin: 0, perDay: 0 });
    expect(r.ok).toBe(true);
  });
});
