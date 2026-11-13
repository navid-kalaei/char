"use client";

// The UNLOCKED state of private chats in this browser: the user's master key
// and a per-chat cache of opened chat keys (DEKs), plus the lock that drops
// them. No server I/O — callers fetch the `UserCrypto` record, unlock it with
// `crypto.ts`, and hand the resulting key to `unlock()`.
//
// What is held, and where:
//   - memory: the master key and the DEK cache, all NON-extractable CryptoKeys.
//   - IndexedDB (`char-private-keys` / `keys` / "master"): the same
//     non-extractable master key (a structured clone of the handle, which
//     WebCrypto permits and which cannot be exported) + when it was last used,
//     so a reload or a second tab does not re-prompt. `unlock()` REFUSES an
//     extractable key, so no exportable key — and never raw bytes — is stored.
//     DEKs are never persisted (they re-open from the chat's wrapped DEK).
//     IndexedDB unavailable (private window, blocked storage, Node) ⇒ every
//     access resolves `undefined` and the session is memory-only.
//   - localStorage: only the lock-timer PREFERENCE (minutes; 0 = never).
//
// Locking (timer from last USE — `getMasterKey`/`dekFor`/`unlock` — measured
// against the wall clock, so a sleeping laptop is checked on wake and on next
// use; `lockNow()`; `clearOnSignOut()`) drops the master key and every DEK from
// memory AND IndexedDB, and tells other tabs over a BroadcastChannel, which
// drop theirs. The channel is open only while this tab holds a key or a
// component is subscribed, and closed when neither is true.
//
// OWNER BINDING. The stored key is tied to the account it was unlocked under.
// ONE mount point in the signed-in shell must call `bindOwner(userId)` with
// the session user's id whenever it is known or changes, and `bindOwner(null)`
// when signed out (e.g. `useEffect(() => bindOwner(userId), [userId])`).
// Until the first bind, status stays "unknown" (never "unlocked") and
// `unlock()` throws, so nothing is persisted ownerless and a page can never
// render another account's unlocked state. A bind to a different user (or to
// null) drops any key held for someone else exactly like `lockNow()` — memory,
// IndexedDB and other tabs. This is what covers a sign-out that never ran
// `clearOnSignOut()` (an expired session): the next account's bind purges it.
//
// "unknown" is the pre-hydration state: the server snapshot and the first
// client render both say "unknown"; the owner bind + IndexedDB read settle it.

import { useSyncExternalStore } from "react";
import { z } from "zod";
import { openChatKey } from "@/lib/private-chat/crypto";
import { assertNever } from "@/lib/utils";

export type KeyStatus = "unknown" | "locked" | "unlocked";

export const LOCK_MINUTES_DEFAULT = 30;
export const LOCK_MINUTES_MAX = 24 * 60;
export const LOCK_MINUTES_STORAGE_KEY = "char.private-chat.lock-minutes";
const MS_PER_MINUTE = 60_000;
/** A use is persisted / told to other tabs at most this often, so another tab
 *  may lock up to this much early. */
const USE_SYNC_MS = 15_000;
const DB_NAME = "char-private-keys";
const DB_STORE = "keys";
const DB_ENTRY = "master";
const CHANNEL_NAME = "char-private-keys";

/** There is no unlocked master key in this browser right now. */
export class LockedError extends Error {
  constructor() {
    super("Private chats are locked.");
    this.name = "LockedError";
  }
}

const LockMinutesSchema = z.number().int().min(0).max(LOCK_MINUTES_MAX);

const StoredSchema = z.object({
  key: z.custom<CryptoKey>(
    (v) =>
      typeof CryptoKey !== "undefined" &&
      v instanceof CryptoKey &&
      !v.extractable &&
      v.type === "secret" &&
      v.algorithm.name === "AES-GCM" &&
      v.usages.includes("unwrapKey"),
  ),
  /** The user id the key was unlocked under; an entry without one is invalid. */
  owner: z.string().min(1),
  lastUsedAt: z.number().finite(),
});

const MessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("lock") }),
  z.object({ type: z.literal("unlock") }),
  z.object({ type: z.literal("used"), at: z.number().finite() }),
]);
type Message = z.infer<typeof MessageSchema>;

// ── state ──────────────────────────────────────────────────────────────────

let status: KeyStatus = "unknown";
let masterKey: CryptoKey | null = null;
/** Who `masterKey` belongs to. */
let keyOwner: string | null = null;
/** The signed-in user per `bindOwner`; `undefined` = not bound yet. */
let owner: string | null | undefined = undefined;
let lastUsedAt = 0;
let lastSyncedAt = 0;
/** Bumped by every lock/unlock, so a slower IndexedDB read never undoes one. */
let epoch = 0;
let hydration: Promise<void> | null = null;
let lockTimer: ReturnType<typeof setTimeout> | null = null;
let channel: BroadcastChannel | null = null;
const deks = new Map<string, { wrappedDek: string; key: Promise<CryptoKey> }>();
const listeners = new Set<() => void>();

// ── public API ─────────────────────────────────────────────────────────────

/** Tell the session who is signed in (`null` = nobody). Drops any key held
 *  for anyone else, here, in IndexedDB and in other tabs. See the header. */
export function bindOwner(userId: string | null): void {
  const previous = owner;
  owner = userId;
  if (masterKey && keyOwner !== userId) {
    lockNow();
    return;
  }
  // Otherwise re-read the stored entry under the new owner: one held for
  // anyone else (any one, for null) is purged by `hydrate(true)`.
  if (previous !== userId) {
    hydration = null;
    void hydrate(true);
  }
}

/** Hold this (non-extractable) master key for the bound owner. Throws when no
 *  owner is bound (`bindOwner` first). */
export function unlock(key: CryptoKey): void {
  if (key.extractable) throw new TypeError("key-session holds non-extractable keys only");
  if (owner == null) throw new Error("key-session: bindOwner(userId) must run before unlock()");
  const now = Date.now();
  setUnlocked(key, owner, now);
  hydration = Promise.resolve();
  void idbPut({ key, owner, lastUsedAt: now }).then(() => post({ type: "unlock" }));
}

/** The current status, for imperative callers (components use the hook). */
export function getKeyStatus(): KeyStatus {
  return status;
}

/** The master key, or null when locked (or not yet hydrated). Counts as use. */
export function getMasterKey(): CryptoKey | null {
  return touch() ? masterKey : null;
}

/** The chat's key, opened once and cached by `chatRef`. Rejects with
 *  `LockedError` when locked (also if a lock lands while it opens) and with
 *  `DecryptError` when `wrappedDek` is not this master key's. */
export async function dekFor(chatRef: string, wrappedDek: string): Promise<CryptoKey> {
  await hydrate();
  const mk = getMasterKey();
  if (!mk) throw new LockedError();
  const at = epoch;
  let entry = deks.get(chatRef);
  if (!entry || entry.wrappedDek !== wrappedDek) {
    const opened = { wrappedDek, key: openChatKey(mk, wrappedDek) };
    deks.set(chatRef, opened);
    opened.key.catch(() => {
      if (deks.get(chatRef) === opened) deks.delete(chatRef);
    });
    entry = opened;
  }
  const dek = await entry.key;
  if (at !== epoch) throw new LockedError();
  return dek;
}

/** Drop every key here (synchronously), in IndexedDB, and in other tabs. */
export function lockNow(): void {
  void clearOnSignOut();
}

/** `lockNow`, awaitable: resolves once IndexedDB is cleared. Call before the
 *  sign-out redirect. The memory drop and the broadcast happen synchronously,
 *  before the first await. */
export async function clearOnSignOut(): Promise<void> {
  post({ type: "lock" }); // before dropKeys, which may close the channel
  dropKeys();
  await idbDelete();
}

export function getLockMinutes(): number {
  try {
    const raw = localStorage.getItem(LOCK_MINUTES_STORAGE_KEY);
    if (raw === null) return LOCK_MINUTES_DEFAULT;
    const parsed = LockMinutesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : LOCK_MINUTES_DEFAULT;
  } catch {
    return LOCK_MINUTES_DEFAULT;
  }
}

export function setLockMinutes(minutes: number): void {
  const parsed = LockMinutesSchema.safeParse(minutes);
  if (!parsed.success) throw new RangeError(`lock minutes must be 0..${LOCK_MINUTES_MAX}`);
  try {
    localStorage.setItem(LOCK_MINUTES_STORAGE_KEY, JSON.stringify(parsed.data));
  } catch {
    // Storage unavailable: the default applies.
  }
  schedule();
}

export function usePrivateKeys(): {
  status: KeyStatus;
  bindOwner: typeof bindOwner;
  unlock: typeof unlock;
  lockNow: typeof lockNow;
  getMasterKey: typeof getMasterKey;
  dekFor: typeof dekFor;
} {
  const current = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return { status: current, bindOwner, unlock, lockNow, getMasterKey, dekFor };
}

// ── internals ──────────────────────────────────────────────────────────────

function getSnapshot(): KeyStatus {
  return status;
}

function getServerSnapshot(): KeyStatus {
  return "unknown";
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  syncChannel();
  void hydrate();
  const onVisible = () => {
    if (document.visibilityState === "visible") touch(false);
  };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
  return () => {
    listeners.delete(onChange);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    syncChannel();
  };
}

/** Called from exactly two places: `setUnlocked` and `dropKeys`. Every
 *  transition to "locked" goes through `dropKeys`, so "locked" never coexists
 *  with a held master key or a cached DEK. */
function setStatus(next: KeyStatus): void {
  if (status === next) return;
  status = next;
  for (const l of listeners) l();
}

/** Forget the master key, its owner, every cached DEK and the lock timer, and
 *  invalidate anything in flight (epoch). The ONE place keys leave memory. */
function forget(): void {
  epoch++;
  masterKey = null;
  keyOwner = null;
  deks.clear();
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = null;
}

function setUnlocked(key: CryptoKey, keyOwnerId: string, usedAt: number): void {
  forget();
  masterKey = key;
  keyOwner = keyOwnerId;
  lastUsedAt = usedAt;
  lastSyncedAt = usedAt;
  setStatus("unlocked");
  schedule();
  syncChannel();
}

function dropKeys(): void {
  forget();
  hydration = Promise.resolve();
  setStatus("locked");
  syncChannel();
}

/** Load the stored key for the bound owner. A no-op (status stays "unknown")
 *  until `bindOwner` has run. `purgeForeign` (a bind) drops another user's
 *  stored key like `lockNow()`; otherwise (a reload, another tab's unlock) it
 *  is merely not ours, so this tab is locked and the entry left alone. */
function hydrate(purgeForeign = false): Promise<void> {
  const who = owner;
  if (who === undefined) return Promise.resolve();
  hydration ??= (async () => {
    const at = epoch;
    const raw = await idbGet();
    if (at !== epoch || who !== owner) return; // a lock/unlock/bind landed meanwhile and wins
    const stored = StoredSchema.safeParse(raw);
    if (stored.success && stored.data.owner !== who) {
      if (purgeForeign) lockNow();
      else dropKeys();
      return;
    }
    if (stored.success && !expired(stored.data.lastUsedAt)) {
      setUnlocked(stored.data.key, stored.data.owner, stored.data.lastUsedAt);
      return;
    }
    // Absent, malformed (incl. an extractable key) or expired: locked, and
    // nothing left behind.
    if (raw !== undefined) void idbDelete();
    dropKeys();
  })();
  return hydration;
}

function expired(usedAt: number): boolean {
  const minutes = getLockMinutes();
  return minutes > 0 && Date.now() - usedAt >= minutes * MS_PER_MINUTE;
}

/** Lock if idle too long; otherwise (when `use`) record a use. False = locked. */
function touch(use = true): boolean {
  if (!masterKey) return false;
  if (expired(lastUsedAt)) {
    lockNow();
    return false;
  }
  if (!use) return true;
  const now = Date.now();
  lastUsedAt = now;
  if (now - lastSyncedAt >= USE_SYNC_MS) {
    lastSyncedAt = now;
    if (keyOwner) void idbPut({ key: masterKey, owner: keyOwner, lastUsedAt: now });
    post({ type: "used", at: now });
  }
  schedule();
  return true;
}

function schedule(): void {
  if (lockTimer) clearTimeout(lockTimer);
  lockTimer = null;
  const minutes = getLockMinutes();
  if (!masterKey || minutes === 0) return;
  const remaining = lastUsedAt + minutes * MS_PER_MINUTE - Date.now();
  lockTimer = setTimeout(() => {
    if (expired(lastUsedAt)) lockNow();
    else schedule();
  }, Math.max(remaining, 0));
}

// ── other tabs ─────────────────────────────────────────────────────────────

function syncChannel(): void {
  const wanted = masterKey !== null || listeners.size > 0;
  if (wanted && !channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (e: MessageEvent<unknown>) => onMessage(e.data);
  } else if (!wanted && channel) {
    channel.close();
    channel = null;
  }
}

/** Tell the other tabs. Works whether or not this tab's channel is open (a
 *  sign-out from a page that never subscribed must still reach them). */
function post(message: Message): void {
  if (typeof BroadcastChannel === "undefined") return;
  const ch = channel ?? new BroadcastChannel(CHANNEL_NAME);
  try {
    ch.postMessage(message);
  } finally {
    if (ch !== channel) ch.close();
  }
}

function onMessage(data: unknown): void {
  const parsed = MessageSchema.safeParse(data);
  if (!parsed.success) return;
  const m = parsed.data;
  switch (m.type) {
    case "lock":
      dropKeys();
      return;
    case "unlock":
      // Another tab unlocked. Holding a key already: nothing to load (and with
      // IndexedDB unavailable a re-read would find nothing). Otherwise pick up
      // the key it stored.
      if (masterKey) return;
      hydration = null;
      void hydrate();
      return;
    case "used":
      if (!masterKey) return;
      lastUsedAt = Math.max(lastUsedAt, m.at);
      schedule();
      return;
    default:
      return assertNever(m);
  }
}

// ── IndexedDB (every failure resolves `undefined`) ──────────────────────────

function idbGet(): Promise<unknown> {
  return idb("readonly", (s) => s.get(DB_ENTRY));
}

function idbPut(value: z.infer<typeof StoredSchema>): Promise<unknown> {
  return idb("readwrite", (s) => s.put(value, DB_ENTRY));
}

function idbDelete(): Promise<unknown> {
  return idb("readwrite", (s) => s.delete(DB_ENTRY));
}

/** Every IndexedDB operation runs strictly after the previous one finished, so
 *  a lock's delete can never be overtaken by an earlier unlock's put. */
let idbQueue: Promise<unknown> = Promise.resolve();

function idb(mode: IDBTransactionMode, op: (store: IDBObjectStore) => { readonly result: unknown }): Promise<unknown> {
  const run = idbQueue.then(() => idbOnce(mode, op));
  idbQueue = run;
  return run;
}

function idbOnce(mode: IDBTransactionMode, op: (store: IDBObjectStore) => { readonly result: unknown }): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(DB_STORE);
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const db = open.result;
        try {
          const tx = db.transaction(DB_STORE, mode);
          const req = op(tx.objectStore(DB_STORE));
          tx.oncomplete = () => {
            db.close();
            resolve(req.result);
          };
          tx.onerror = tx.onabort = () => {
            db.close();
            resolve(undefined);
          };
        } catch {
          db.close();
          resolve(undefined);
        }
      };
    } catch {
      resolve(undefined); // no indexedDB at all, or it refused to open
    }
  });
}
