// The key-record version this browser last unlocked (or set) with. A higher
// version on the server means the passphrase or recovery key was changed on
// another device. It is a number, not a secret, so it is per-viewer storage:
// every access is try/catch + zod-parsed, and the UI renders fine without it.
// (Not cleared on sign-out; a different account in the same browser can at
// worst show the notice once, until its first unlock here.)

import { z } from "zod";

export const UNLOCKED_VERSION_STORAGE_KEY = "char.private-chat.unlocked-version";
const VersionSchema = z.number().int().min(1);

export function getLastUnlockedVersion(): number | null {
  try {
    const raw = localStorage.getItem(UNLOCKED_VERSION_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = VersionSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function setLastUnlockedVersion(version: number): void {
  try {
    localStorage.setItem(UNLOCKED_VERSION_STORAGE_KEY, JSON.stringify(version));
  } catch {
    // Storage unavailable: no notice, nothing else.
  }
}

/** The record was changed elsewhere since this browser last unlocked. */
export function changedElsewhere(recordVersion: number): boolean {
  const last = getLastUnlockedVersion();
  return last !== null && recordVersion > last;
}
