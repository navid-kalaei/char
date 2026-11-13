// Slice 4 (§11.3) — publishing a PRIVATE chat publishes the plaintext COPY the
// browser decrypted: `transcript` is REQUIRED for a private source (its rows
// are ciphertext) and REFUSED for a normal one (its rows are the truth). Both
// refusals land at gate 1, before any further read. The DB is stubbed.

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const st = { results: [] as unknown[][], reads: 0, db: {} as Record<string, () => unknown> };
  const chain = (): unknown => {
    st.reads += 1;
    const p: unknown = new Proxy(
      {},
      {
        get(_t, key) {
          if (key === "then") {
            return (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
              Promise.resolve(st.results.shift() ?? []).then(ok, ko);
          }
          return () => p;
        },
      },
    );
    return p;
  };
  st.db = { select: chain, insert: chain, update: chain, delete: chain };
  return st;
});

vi.mock("@/db/index", async (orig) => ({ ...(await orig<typeof import("@/db/index")>()), db: h.db }));

import { publishChat } from "@/lib/community/published-chats";

const row = (isPrivate: boolean) => ({
  characterId: "card1",
  lineageId: "lin1",
  forkedFromPublishedChatId: null,
  forkedFromSeq: null,
  private: isPrivate,
});
const input = { title: "T", description: "", anonymous: false };

beforeEach(() => {
  h.results = [];
  h.reads = 0;
});

describe("publishChat — transcript ⇔ private source", () => {
  it("private source without a transcript → transcript_required, nothing past gate 1", async () => {
    h.results = [[row(true)]];
    const out = await publishChat("u1", "c1", input);
    expect(out).toMatchObject({ ok: false, code: "transcript_required" });
    expect(h.reads).toBe(1);
  });

  it("normal source WITH a transcript → transcript_refused, nothing past gate 1", async () => {
    h.results = [[row(false)]];
    const out = await publishChat("u1", "c1", { ...input, transcript: [{ role: "user", content: "hi" }] });
    expect(out).toMatchObject({ ok: false, code: "transcript_refused" });
    expect(h.reads).toBe(1);
  });

  it("private source WITH a transcript passes gate 1 (reaches the one-publication check)", async () => {
    h.results = [[row(true)], [{ publicId: "p", title: "", description: "", anonymous: false, removedAt: 1 }]];
    const out = await publishChat("u1", "c1", { ...input, transcript: [{ role: "user", content: "hi" }] });
    expect(out).toMatchObject({ ok: false, code: "removed" });
  });
});
