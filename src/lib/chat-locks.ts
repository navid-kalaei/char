// Per-key write serialization for chat/pointer mutations.
//
// Every chat/pointer mutation is a read-modify-write against the chat tree.
// Without serialization two concurrent requests for the same chat read the same
// base and then race their writes — the second clobbers the first and a message
// is silently lost. The built-in offender lives in chat/route.ts: the user turn
// is appended (awaited) while the assistant turn is appended fire-and-forget
// from the stream's finally; a second user message arriving mid-stream races the
// assistant append. A per-key async mutex makes each read-modify-write cycle
// atomic. Single-process only, which matches how this app runs (one Next.js node
// instance).
//
// Lock keys are namespaced by userId so user A's lock on chat X never serializes
// against — or worse, is mistaken for — user B's chat X. The map is process
// global; the userId prefix keeps each tenant's locks disjoint.

/** Reserved lock key for the per-character active-chat pointer ops (get-or-create
 * / start-new / set-active races). NUL prefix can't collide with a chat id. */
export const POINTERS_KEY = "\0pointers";

const writeChains = new Map<string, Promise<unknown>>();

/** Namespace a lock key by userId so two tenants' locks never collide. */
export function lockKey(userId: string, key: string): string {
  return `${userId} ${key}`;
}

/** Run `fn` serialized behind any prior holder of `key`, making each
 * read-modify-write cycle atomic per key. */
export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prior = (writeChains.get(key) ?? Promise.resolve()).catch(() => {});
  const run = prior.then(fn);
  const tail = run.catch(() => {});
  writeChains.set(key, tail);
  // Drop the entry once settled so the map can't grow without bound — but only
  // if we're still the latest link (a newer waiter may already own the slot).
  void tail.then(() => {
    if (writeChains.get(key) === tail) writeChains.delete(key);
  });
  return run;
}
