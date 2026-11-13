// The ONE vector insert (live turn + backfill both go through it) writes only
// while the chat exists, is this user's and is not private — and locks that
// row, so a hard delete committing mid-embed cannot leave the deleted chat's
// text behind. The SQL was executed once against Postgres (db:explain, a temp
// clone of vector_memory); here it is rendered and its guard asserted.

// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";

const h = vi.hoisted(() => ({ executed: [] as unknown[] }));
vi.mock("@/db/index", async (orig) => ({
  ...(await orig<typeof import("@/db/index")>()),
  db: { execute: (q: unknown) => (h.executed.push(q), Promise.resolve({ rows: [] })) },
}));
vi.mock("@/lib/memory/embedder", () => ({
  embedMany: (texts: string[]) => Promise.resolve(texts.map(() => [0.5, 0.25])),
  embed: () => Promise.resolve([0.5, 0.25]),
}));

import { PgDialect } from "drizzle-orm/pg-core";
import { nativeInsert } from "@/lib/memory/vector-store";

describe("nativeInsert", () => {
  it("inserts only WHERE EXISTS a live, non-private chat of this user, row-locked", async () => {
    await nativeInsert("u1", "c1", [{ hash: 7, text: "Ann: hello", index: 3 }]);
    const q = new PgDialect().sqlToQuery(h.executed[0] as SQL);
    const flat = q.sql.replace(/\s+/g, " ");
    expect(flat).toMatch(/^INSERT INTO vector_memory .* SELECT .* FROM \(VALUES .*\) AS v/);
    expect(flat).toMatch(/WHERE EXISTS \(SELECT 1 FROM chat c WHERE c\.id = \$\d+ AND c\.user_id = \$\d+ AND NOT c\.private FOR KEY SHARE\)/);
    expect(q.params).toEqual(expect.arrayContaining(["u1", "c1", 3, 7, "Ann: hello", "[0.5,0.25]"]));
  });
});
