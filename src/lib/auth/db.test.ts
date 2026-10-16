import { describe, expect, it, vi } from "vitest";
import { pgPool } from "./db";

describe("pgPool", () => {
  it("handles an idle-client 'error' so a dropped socket is never an uncaught exception", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(pgPool.listenerCount("error")).toBe(1);
      expect(() => pgPool.emit("error", new Error("Connection terminated unexpectedly"))).not.toThrow();
      expect(quiet).toHaveBeenCalledOnce();
    } finally {
      quiet.mockRestore();
    }
  });
});
