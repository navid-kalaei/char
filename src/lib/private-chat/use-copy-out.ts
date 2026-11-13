"use client";

// "Copy into a normal chat": wires WebCrypto + the network into `copyToNormal`
// (copy-out.ts holds the rules). Pass the room's decrypted state when the room
// has it (nothing is re-fetched or re-opened); otherwise the chat is read and
// opened here, which needs the key session unlocked.

import { useEffect, useRef, useState } from "react";
import { apiGet, apiSend } from "@/lib/api-client";
import { openText } from "@/lib/private-chat/crypto";
import { dekFor } from "@/lib/private-chat/key-session";
import { copyToNormal, type DecryptedChat } from "@/lib/private-chat/copy-out";

export type { DecryptedChat } from "@/lib/private-chat/copy-out";

export function useCopyToNormal({ chatRef, decrypted }: { chatRef: string; decrypted?: DecryptedChat }): {
  state: "idle" | "working" | "failed" | "done";
  error: string | null;
  /** Set when the last attempt was refused for undecryptable messages: their
   *  count. `start({ skipUnreadable: true })` copies without them. */
  unreadable: number | null;
  start(opts?: { skipUnreadable?: boolean }): Promise<{ ok: true; chatRef: string } | { ok: false }>;
} {
  const [state, setState] = useState<"idle" | "working" | "failed" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const [unreadable, setUnreadable] = useState<number | null>(null);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => () => inflight.current?.abort(), []);

  async function start({ skipUnreadable = false }: { skipUnreadable?: boolean } = {}) {
    if (inflight.current) return { ok: false as const };
    const ctrl = new AbortController();
    inflight.current = ctrl;
    setState("working");
    setError(null);
    setUnreadable(null);
    try {
      const result = await copyToNormal(
        {
          get: (url) => apiGet(url, undefined, { cache: "no-store", signal: ctrl.signal }),
          send: (method, url, body) => apiSend(method, url, body, undefined, { signal: ctrl.signal }),
          openerFor: async (ref, wrappedDek) => {
            const dek = await dekFor(ref, wrappedDek);
            return (b, e) => openText(dek, b, e);
          },
          signal: ctrl.signal,
        },
        { chatRef, skipUnreadable, ...(decrypted ? { decrypted } : {}) },
      );
      if (ctrl.signal.aborted) return { ok: false as const };
      if (!result.ok) {
        setState("failed");
        setError(result.message);
        setUnreadable(result.unreadable ?? null);
        return { ok: false as const };
      }
      setState("done");
      return { ok: true as const, chatRef: result.chatRef };
    } finally {
      inflight.current = null;
    }
  }

  return { state, error, unreadable, start };
}
