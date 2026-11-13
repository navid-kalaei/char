"use client";

import { useEffect, useState } from "react";
import type { ChatRow } from "@/lib/chat/chat-list-row";
import { openText } from "@/lib/private-chat/crypto";
import { usePrivateKeys } from "@/lib/private-chat/key-session";

/**
 * A private chat row's title, decrypted in this browser — or null, meaning
 * "show the server's label" ("Private chat"): a normal row, a locked or
 * not-yet-known key session, a chat with no title, or one that did not open.
 * Never a preview. The row's container (`chats-view`) is ph-no-capture.
 */
export function usePrivateRowTitle(row: ChatRow): string | null {
  const { status, dekFor } = usePrivateKeys();
  const envelope = row.private ? (row.encryptedTitle ?? "") : "";
  const wrappedDek = row.wrappedDek ?? "";
  const wanted = status === "unlocked" && envelope !== "" && wrappedDek !== "";
  const [opened, setOpened] = useState<{ envelope: string; title: string } | null>(null);
  // Locked (or the row changed): drop the plaintext, not just stop showing it.
  if (!wanted && opened !== null) setOpened(null);
  useEffect(() => {
    if (!wanted) return;
    let alive = true;
    void (async () => {
      try {
        const dek = await dekFor(row.chatRef, wrappedDek);
        const title = await openText(dek, { chatRef: row.chatRef, kind: "title" }, envelope);
        if (alive) setOpened({ envelope, title });
      } catch {
        // Locked meanwhile, or it did not open: the fixed label stays.
      }
    })();
    return () => {
      alive = false;
    };
  }, [wanted, dekFor, row.chatRef, wrappedDek, envelope]);
  // Shown only while unlocked and only for the envelope it came from — a lock
  // or a rename hides a stale title without waiting for an effect.
  return wanted && opened?.envelope === envelope && opened.title ? opened.title : null;
}
