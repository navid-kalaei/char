import { EventEmitter } from "node:events";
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

  it("gives every new client an 'error' listener, so a CHECKED-OUT client's dead socket never throws", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // pg-pool emits 'connect' once per new physical client; a checked-out client
      // otherwise has ZERO 'error' listeners (pg-pool removes its idle one on acquire).
      const client = new EventEmitter();
      pgPool.emit("connect", client);
      expect(client.listenerCount("error")).toBe(1);
      expect(() => client.emit("error", new Error("Connection terminated unexpectedly"))).not.toThrow();
      expect(quiet).toHaveBeenCalledOnce();
    } finally {
      quiet.mockRestore();
    }
  });
});
