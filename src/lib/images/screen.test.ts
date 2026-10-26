import { describe, expect, it } from "vitest";
import { tryBackendsInOrder } from "@/lib/images/screen";

describe("tryBackendsInOrder — the image screen's backend failover", () => {
  it("returns the first backend's result without touching the rest", async () => {
    const tried: string[] = [];
    const out = await tryBackendsInOrder(["a", "b"], async (b) => (tried.push(b), `${b}-ok`));
    expect(out).toEqual({ result: "a-ok", backend: "a", index: 0 });
    expect(tried).toEqual(["a"]);
  });

  it("moves to the next backend when an attempt THROWS (parasail 429 / outage)", async () => {
    const failed: number[] = [];
    const out = await tryBackendsInOrder(
      ["a", "b"],
      async (b) => {
        if (b === "a") throw new Error("429");
        return `${b}-ok`;
      },
      (_b, i) => failed.push(i)
    );
    expect(out).toEqual({ result: "b-ok", backend: "b", index: 1 });
    expect(failed).toEqual([0]);
  });

  it("a RETURNED result is final — a no-verdict is never re-asked of a second judge", async () => {
    const tried: string[] = [];
    const out = await tryBackendsInOrder(["a", "b"], async (b) => (tried.push(b), { object: null }));
    expect(out.index).toBe(0);
    expect(tried).toEqual(["a"]);
  });

  it("rethrows the LAST error when every backend fails (fail-closed), and throws on none", async () => {
    await expect(
      tryBackendsInOrder(["a", "b"], async (b) => {
        throw new Error(`${b} down`);
      })
    ).rejects.toThrow("b down");
    await expect(tryBackendsInOrder([], async () => "x")).rejects.toThrow();
  });
});
