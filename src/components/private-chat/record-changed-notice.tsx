"use client";

import { changedElsewhere } from "@/lib/private-chat/unlocked-version";

export const RECORD_CHANGED_COPY = "Your private-chat passphrase or recovery key was changed on another device.";

/** One line, only when the loaded record is newer than what this browser last
 *  unlocked with. Rendered after the record loads, so it reads storage client-side. */
export function RecordChangedNotice({ version }: { version: number }) {
  return changedElsewhere(version) ? (
    <p role="status" className="text-sm text-muted-foreground">
      {RECORD_CHANGED_COPY}
    </p>
  ) : null;
}
