// @vitest-environment node
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DecryptError, createChatKey, enrol } from "@/lib/private-chat/crypto";

type Session = typeof import("@/lib/private-chat/key-session");

/** A fresh copy of the module = a page reload / another tab. */
async function load(): Promise<Session> {
  vi.resetModules();
  return import("@/lib/private-chat/key-session");
}

// A minimal in-memory IndexedDB: one database, one store, callbacks on a
// microtask — just the surface key-session uses.
function fakeIndexedDB(data: Map<string, unknown>) {
  const db = {
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction: () => {
      const tx: { oncomplete: (() => void) | null; onerror: (() => void) | null; objectStore: () => unknown } = {
        oncomplete: null,
        onerror: null,
        objectStore: () => ({
          get: (k: string) => ({ result: data.get(k) }),
          put: (v: unknown, k: string) => (data.set(k, v), { result: k }),
          delete: (k: string) => (data.delete(k), { result: undefined }),
        }),
      };
      queueMicrotask(() => tx.oncomplete?.());
      return tx;
    },
  };
  return {
    open: () => {
      const req: { result: typeof db; onsuccess: (() => void) | null } = { result: db, onsuccess: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
}

function fakeLocalStorage(data: Map<string, string>) {
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

let masterKey: CryptoKey;
let wrappedDek: string;

beforeAll(async () => {
  ({ masterKey } = await enrol("a passphrase for the session tests"));
  ({ wrappedDek } = await createChatKey(masterKey));
}, 60_000);

let s: Session;
const A = "user-A";
const B = "user-B";

/** A reload (fresh module) that the signed-in shell then binds to `owner`. */
async function loadAs(owner: string | null): Promise<Session> {
  const fresh = await load();
  fresh.bindOwner(owner);
  return fresh;
}

beforeEach(async () => {
  s = await load();
});
afterEach(() => {
  s.lockNow(); // closes the BroadcastChannel
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("key-session (no IndexedDB: memory only)", () => {
  it("is 'unknown' until hydrated, then locked; unlock holds the key; lockNow drops it and every DEK", async () => {
    s.bindOwner(A);
    expect(s.getKeyStatus()).toBe("unknown");
    await expect(s.dekFor("chat", wrappedDek)).rejects.toBeInstanceOf(s.LockedError);
    expect(s.getKeyStatus()).toBe("locked");

    s.unlock(masterKey);
    expect(s.getKeyStatus()).toBe("unlocked");
    expect(s.getMasterKey()).toBe(masterKey);
    const dek = await s.dekFor("chat", wrappedDek);
    expect(dek.extractable).toBe(false);
    expect(await s.dekFor("chat", wrappedDek)).toBe(dek); // cached

    s.lockNow();
    expect(s.getKeyStatus()).toBe("locked");
    expect(s.getMasterKey()).toBeNull();
    await expect(s.dekFor("chat", wrappedDek)).rejects.toBeInstanceOf(s.LockedError);
  });

  it("refuses to hold an extractable key", async () => {
    s.bindOwner(A);
    const extractable = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
      "wrapKey",
      "unwrapKey",
    ]);
    expect(() => s.unlock(extractable)).toThrow(TypeError);
    expect(s.getMasterKey()).toBeNull();
  });

  it("server render and first client render say 'unknown' even when unlocked", () => {
    s.bindOwner(A);
    s.unlock(masterKey);
    const Probe = () => s.usePrivateKeys().status;
    expect(renderToString(createElement(Probe))).toBe("unknown");
  });
});

describe("owner binding", () => {
  it("unlock() throws while no owner is bound (and after binding null)", () => {
    expect(() => s.unlock(masterKey)).toThrow(/bindOwner/);
    s.bindOwner(null);
    expect(() => s.unlock(masterKey)).toThrow(/bindOwner/);
    expect(s.getMasterKey()).toBeNull();
  });

  it("re-binding the same owner keeps the key", () => {
    s.bindOwner(A);
    s.unlock(masterKey);
    s.bindOwner(A);
    expect(s.getKeyStatus()).toBe("unlocked");
    expect(s.getMasterKey()).toBe(masterKey);
  });

  it.each([
    ["another user", B],
    ["signed out", null],
  ])("a key held for A is dropped when bound to %s", (_, next) => {
    s.bindOwner(A);
    s.unlock(masterKey);
    s.bindOwner(next);
    expect(s.getKeyStatus()).toBe("locked");
    expect(s.getMasterKey()).toBeNull();
  });
});

describe("lock timer", () => {
  beforeEach(() => s.bindOwner(A));

  it("locks after the default 30 idle minutes, measured from last use", () => {
    vi.useFakeTimers();
    s.unlock(masterKey);
    vi.advanceTimersByTime(29 * 60_000);
    expect(s.getMasterKey()).toBe(masterKey); // a use resets the clock
    vi.advanceTimersByTime(29 * 60_000);
    expect(s.getKeyStatus()).toBe("unlocked");
    vi.advanceTimersByTime(2 * 60_000);
    expect(s.getKeyStatus()).toBe("locked");
  });

  it("checks the wall clock on use, even if the timer never fired (sleep)", () => {
    vi.useFakeTimers();
    s.unlock(masterKey);
    vi.setSystemTime(Date.now() + 31 * 60_000); // clock jumps, no timers run
    expect(s.getMasterKey()).toBeNull();
    expect(s.getKeyStatus()).toBe("locked");
  });

  it("honours the stored preference; 0 never locks; garbage falls back to 30", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", fakeLocalStorage(store));
    vi.useFakeTimers();
    s.setLockMinutes(5);
    expect(s.getLockMinutes()).toBe(5);
    s.unlock(masterKey);
    vi.advanceTimersByTime(5 * 60_000);
    expect(s.getKeyStatus()).toBe("locked");

    s.setLockMinutes(0);
    s.unlock(masterKey);
    vi.advanceTimersByTime(7 * 24 * 60 * 60_000);
    expect(s.getKeyStatus()).toBe("unlocked");

    for (const bad of ["-1", "\"5\"", "1.5", "nope", "99999"]) {
      store.set(s.LOCK_MINUTES_STORAGE_KEY, bad);
      expect(s.getLockMinutes()).toBe(s.LOCK_MINUTES_DEFAULT);
    }
    expect(() => s.setLockMinutes(-1)).toThrow(RangeError);
  });
});

describe("IndexedDB persistence", () => {
  const ENTRY = "master";
  let data: Map<string, unknown>;
  beforeEach(() => {
    data = new Map();
    vi.stubGlobal("indexedDB", fakeIndexedDB(data));
  });

  async function settle() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  }
  const entryFor = (owner: string) => ({ key: masterKey, owner, lastUsedAt: Date.now() });

  it("persists only the non-extractable key and its owner; a reload stays unlocked; lock clears it", async () => {
    s.bindOwner(A);
    s.unlock(masterKey);
    await settle();
    const stored = data.get(ENTRY);
    expect(stored).toMatchObject({ key: masterKey, owner: A });
    expect(Object.keys(stored ?? {}).sort()).toEqual(["key", "lastUsedAt", "owner"]);

    const reloaded = await loadAs(A);
    await reloaded.dekFor("chat", wrappedDek);
    expect(reloaded.getKeyStatus()).toBe("unlocked");

    reloaded.lockNow();
    await settle();
    expect(data.has(ENTRY)).toBe(false);
    const again = await loadAs(A);
    await expect(again.dekFor("chat", wrappedDek)).rejects.toBeInstanceOf(again.LockedError);
  });

  it("stays 'unknown' before the first bind even with a valid stored entry", async () => {
    data.set(ENTRY, entryFor(A));
    await expect(s.dekFor("chat", wrappedDek)).rejects.toBeInstanceOf(s.LockedError);
    await settle();
    expect(s.getKeyStatus()).toBe("unknown");
    expect(s.getMasterKey()).toBeNull();
    s.bindOwner(A);
    await s.dekFor("chat", wrappedDek);
    expect(s.getKeyStatus()).toBe("unlocked");
  });

  it.each([
    ["another user", B],
    ["signed out", null],
  ])("a stored key of A's is purged when the next page binds %s", async (_, next) => {
    data.set(ENTRY, entryFor(A));
    s = await loadAs(next);
    await settle();
    expect(data.has(ENTRY)).toBe(false);
    expect(s.getKeyStatus()).toBe("locked");
  });

  it("clearOnSignOut resolves after the stored key is gone", async () => {
    s.bindOwner(A);
    s.unlock(masterKey);
    await settle();
    await s.clearOnSignOut();
    expect(data.has(ENTRY)).toBe(false);
    expect(s.getKeyStatus()).toBe("locked");
  });

  it.each([
    ["a non-key", () => ({ key: "raw-bytes", owner: A, lastUsedAt: Date.now() })],
    ["no timestamp", () => ({ key: masterKey, owner: A })],
    ["no owner", () => ({ key: masterKey, lastUsedAt: Date.now() })],
    ["an expired entry", () => ({ key: masterKey, owner: A, lastUsedAt: Date.now() - 31 * 60_000 })],
    [
      "an extractable key",
      async () => ({
        key: await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["wrapKey", "unwrapKey"]),
        owner: A,
        lastUsedAt: Date.now(),
      }),
    ],
  ])("treats %s as locked and deletes it", async (_, make) => {
    data.set(ENTRY, await make());
    s.bindOwner(A);
    await expect(s.dekFor("chat", wrappedDek)).rejects.toBeInstanceOf(s.LockedError);
    expect(s.getKeyStatus()).toBe("locked");
    await settle();
    expect(data.has(ENTRY)).toBe(false);
  });
});

describe("other tabs (no IndexedDB)", () => {
  const delivered = () => new Promise((r) => setTimeout(r, 50));

  it.each([
    ["lockNow", (t: Session) => t.lockNow()],
    ["clearOnSignOut", (t: Session) => void t.clearOnSignOut()],
  ])("follow %s", async (_, lock) => {
    const other = await loadAs(A);
    other.unlock(masterKey);
    s = await loadAs(A);
    s.unlock(masterKey);
    lock(s);
    await vi.waitFor(() => expect(other.getKeyStatus()).toBe("locked"));
    expect(other.getMasterKey()).toBeNull();
    other.lockNow();
  });

  it("another tab's unlock never leaves this tab 'locked' while it holds a key", async () => {
    const other = await loadAs(A);
    other.unlock(masterKey);
    s = await loadAs(A);
    s.unlock(masterKey); // broadcasts "unlock"; there is nothing in IndexedDB to load
    await delivered();
    expect(other.getKeyStatus() === "locked" && other.getMasterKey() !== null).toBe(false);
    expect(other.getKeyStatus()).toBe("unlocked");
    expect(other.getMasterKey()).toBe(masterKey);
    other.lockNow();
  });
});

describe("what a lock or a new key forgets", () => {
  let otherMaster: CryptoKey;
  beforeAll(async () => {
    otherMaster = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["wrapKey", "unwrapKey"]);
  });

  it.each([
    ["after a lock", true],
    ["on a direct re-unlock", false],
  ])("cached chat keys are dropped %s", async (_, lockFirst) => {
    s.bindOwner(A);
    s.unlock(masterKey);
    await s.dekFor("chat", wrappedDek); // cached under masterKey
    if (lockFirst) s.lockNow();
    s.unlock(otherMaster);
    // A stale cache would hand back the old chat key; a cleared one re-opens
    // under the new master key, which cannot.
    // (by name: the session module, reloaded per test, has its own crypto copy)
    await expect(s.dekFor("chat", wrappedDek)).rejects.toMatchObject({ name: new DecryptError().name });
  });

  it("a lock that lands while a chat key is opening wins", async () => {
    s.bindOwner(A);
    s.unlock(masterKey);
    const opening = s.dekFor("chat-in-flight", wrappedDek);
    for (let i = 0; i < 5; i++) await Promise.resolve(); // past hydrate, into openChatKey
    s.lockNow();
    await expect(opening).rejects.toBeInstanceOf(s.LockedError);
  });
});
