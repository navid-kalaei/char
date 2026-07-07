// Per-key write serialization for chat/pointer mutations — cross-process.
//
// Every chat/pointer mutation is a read-modify-write against the chat tree.
// Without serialization two concurrent requests for the same chat read the same
// base and then race their writes — the second clobbers the first and a message
// is silently lost. The built-in offender lives in chat/route.ts: the user turn
// is appended (awaited) while the assistant turn is appended fire-and-forget
// from the stream's finally; a second user message arriving mid-stream races the
// assistant append.
//
// This used to be an in-process async mutex (a Map<key, Promise>), which is only
// correct on ONE Next.js instance — the day a second replica exists it evaporates
// and the races above corrupt user data. It is now a transaction-scoped Postgres
// advisory lock, the exact pattern proven in db/doc-store.ts `mutateDoc`: the
// lock is acquired at the TOP of the same db.transaction that does the
// read-modify-write, so lock + read + write are one atomic unit across ALL
// instances, and the lock releases automatically at COMMIT/ROLLBACK. Unlike
// `SELECT … FOR UPDATE` it also serializes the create-create race (there's no row
// to lock yet when two writers both create the same chat/pointer).
//
// Lock keys are namespaced by userId so user A's lock on chat X never serializes
// against — or worse, is mistaken for — user B's chat X. The key string is hashed
// into Postgres's 64-bit advisory-lock space (hashtextextended), exactly as
// mutateDoc hashes `table:key`; the userId prefix keeps each tenant's locks
// disjoint.

import { sql } from "drizzle-orm";
// Relative + explicit /index (not "@/db"): this module is loaded by the
// strip-only script loader (scripts/ts-register.mjs), which honours neither the
// "@/" alias nor a bare directory import.
import { db } from "../db/index";

/** Drizzle transaction handle — same query-builder surface as `db`, scoped to the
 *  open transaction. Derived from db.transaction's callback so we don't depend on
 *  drizzle-orm's internal generic types. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Reserved lock key for the per-character active-chat pointer ops (get-or-create
 * / start-new / set-active races). The SOH (\x01) control-char prefix can't
 * collide with a chat id (UUIDs are `[0-9a-f-]`). NOT NUL (\0): this key is hashed
 * as a Postgres text parameter, and text cannot contain a NUL byte. */
export const POINTERS_KEY = "\x01pointers";

/** Namespace a lock key by userId so two tenants' locks never collide. */
export function lockKey(userId: string, key: string): string {
  return `${userId} ${key}`;
}

/**
 * Run `fn` inside a db.transaction that holds the transaction-scoped advisory
 * lock for `key`, making each read-modify-write cycle atomic per key across ALL
 * instances. `fn` receives the transaction handle and MUST do its read AND its
 * write through it (never open its own db.transaction) so the whole cycle is one
 * lock-protected unit. The lock releases at COMMIT/ROLLBACK.
 *
 * Model: db/doc-store.ts `mutateDoc`.
 */
export async function withChatTx<T>(key: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    return fn(tx);
  });
}
