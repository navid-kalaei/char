import { beforeEach, describe, expect, it, vi } from "vitest";

const { nativeInsert, nativeQuery, nativePurge, reportError } = vi.hoisted(() => ({
  nativeInsert: vi.fn<() => Promise<boolean>>(),
  nativeQuery: vi.fn<() => Promise<{ index: number; text: string }[]>>(),
  nativePurge: vi.fn<() => Promise<void>>(),
  reportError: vi.fn(),
}));
vi.mock("@/lib/memory/vector-store", () => ({ nativeInsert, nativeQuery, nativePurge }));
vi.mock("@/lib/report-error", () => ({ reportError }));

import { insertMessages, purgeChat, queryMemory } from "@/lib/memory/vector-memory";

const loadFailure = new Error("libonnxruntime.so.1: cannot open shared object file");

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("a vector-memory failure stays best-effort but is visible", () => {
  it("query: returns [] and reports, so a dead embedder isn't read as 'no memories'", async () => {
    nativeQuery.mockRejectedValue(loadFailure);
    await expect(queryMemory("u", "c", "hello", 5, 0.2)).resolves.toEqual([]);
    expect(reportError).toHaveBeenCalledWith("vector-memory.query", loadFailure);
  });

  it("insert: returns false and reports", async () => {
    nativeInsert.mockRejectedValue(loadFailure);
    await expect(insertMessages("u", "c", [{ index: 0, text: "hello" }])).resolves.toBe(false);
    expect(reportError).toHaveBeenCalledWith("vector-memory.insert", loadFailure);
  });

  it("purge: resolves and reports", async () => {
    nativePurge.mockRejectedValue(loadFailure);
    await expect(purgeChat("u", "c")).resolves.toBeUndefined();
    expect(reportError).toHaveBeenCalledWith("vector-memory.purge", loadFailure);
  });

  it("never reports a Drizzle wrapper, whose message carries the chat text", async () => {
    const pgError = new Error("connection terminated");
    nativeInsert.mockRejectedValue(
      new Error("Failed query: insert into vector_memory\nparams: my private message", { cause: pgError }),
    );
    await insertMessages("u", "c", [{ index: 0, text: "my private message" }]);
    expect(reportError).toHaveBeenCalledWith("vector-memory.insert", pgError);
    expect(JSON.stringify(reportError.mock.calls)).not.toContain("my private message");
  });

  it("does not report a success", async () => {
    nativeQuery.mockResolvedValue([{ index: 1, text: "hit" }]);
    await expect(queryMemory("u", "c", "hello", 5, 0.2)).resolves.toEqual([{ index: 1, text: "hit" }]);
    expect(reportError).not.toHaveBeenCalled();
  });
});
