// A per-user registry of unique ids, stored as `{ [field]: string[] }` in a
// doc-store table. archive / trash / trust are all this exact shape, so they
// share one implementation — and one place where add/remove are made atomic.
//
// add/remove go through mutateDoc, so the read-modify-write is serialized by a
// transaction-scoped advisory lock: concurrent writers (two tabs, a retry) can't
// each read the same snapshot and drop the other's id. readSet/has are plain
// reads. The `field` name keeps the stored JSON shape identical to the per-store
// originals (archivedIds / deletedIds / importedIds).

import { readDoc, mutateDoc } from "./doc-store";

export interface IdSetStore {
  readSet(userId: string): Promise<Set<string>>;
  has(userId: string, id: string): Promise<boolean>;
  add(userId: string, id: string): Promise<void>;
  remove(userId: string, id: string): Promise<void>;
}

type Shape = Record<string, string[]>;

export function idSetStore(table: string, field: string): IdSetStore {
  const idsOf = (cur: Shape | null): string[] =>
    Array.isArray(cur?.[field]) ? cur![field] : [];

  const read = async (userId: string): Promise<string[]> =>
    idsOf(await readDoc<Shape>(table, userId));

  return {
    async readSet(userId) {
      return new Set(await read(userId));
    },
    async has(userId, id) {
      return (await read(userId)).includes(id);
    },
    async add(userId, id) {
      await mutateDoc<Shape>(table, userId, (cur) => {
        const ids = idsOf(cur);
        return { [field]: ids.includes(id) ? ids : [...ids, id] };
      });
    },
    async remove(userId, id) {
      await mutateDoc<Shape>(table, userId, (cur) => {
        const ids = idsOf(cur);
        return { [field]: ids.filter((x) => x !== id) };
      });
    },
  };
}
