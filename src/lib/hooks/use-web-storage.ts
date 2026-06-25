"use client";

import { useCallback, useSyncExternalStore } from "react";

// A Web Storage (localStorage / sessionStorage) value exposed as React state via
// useSyncExternalStore — the storage IS the source of truth. This is the proper
// replacement for the "read storage in a mount effect and setState" pattern
// (which trips react-hooks/set-state-in-effect): the server and first client
// render see `serverValue` (so there's no hydration mismatch), then React reads
// the live value after hydration with no synchronous effect setState.
//
// Writes go through the returned setter, which persists and then notifies every
// hook reading the same store — same-tab (a custom event) and cross-tab (the
// native `storage` event) — so multiple readers of one key stay in sync.

type StorageKind = "local" | "session";

const SAME_TAB_EVENT = "char:web-storage";

function getStore(kind: StorageKind): Storage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    // Private mode / storage disabled — callers degrade to the server default.
    return null;
  }
}

function subscribe(callback: () => void): () => void {
  window.addEventListener("storage", callback); // other tabs
  window.addEventListener(SAME_TAB_EVENT, callback); // this tab, via the setter
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(SAME_TAB_EVENT, callback);
  };
}

function notify() {
  window.dispatchEvent(new Event(SAME_TAB_EVENT));
}

/**
 * A storage-backed string value (or `null` when absent). `serverValue` is what
 * the server and first client render observe — pick the value that keeps SSR
 * output stable (usually the "absent" default).
 */
export function useStorageString(
  kind: StorageKind,
  key: string,
  serverValue: string | null = null,
): readonly [string | null, (next: string | null) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => getStore(kind)?.getItem(key) ?? null,
    () => serverValue,
  );

  const setValue = useCallback(
    (next: string | null) => {
      const store = getStore(kind);
      if (store) {
        try {
          if (next == null) store.removeItem(key);
          else store.setItem(key, next);
        } catch {
          /* storage disabled — the in-session read below still reflects nothing */
        }
      }
      notify();
    },
    [kind, key],
  );

  return [value, setValue] as const;
}
