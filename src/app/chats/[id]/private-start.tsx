"use client";

// The ONE "start a private chat" sequence for the three doors (history
// dropdown, empty chat, character history), so a private start reads — and
// fails — the same everywhere:
//
//   not enrolled → the passphrase setup page, coming back here afterwards
//   locked       → the unlock dialog first, then on
//   unlocked     → a new chat key → create the chat with it → seal and store
//                  the opener (`createPrivateChat`) → go there
//
// A failure at any step is handed to the caller's `onError`, which shows it
// next to the control that stays the retry. An opener that failed to store
// still navigates: the chat exists and is a valid (empty) one.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiSend } from "@/lib/api-client";
import { chatUrl, privateSetupUrl } from "@/lib/app-urls";
import { createChatKey, sealText } from "@/lib/private-chat/crypto";
import { usePrivateKeys } from "@/lib/private-chat/key-session";
import { fetchUserCrypto } from "@/lib/private-chat/user-crypto-client";
import { createPrivateChat } from "@/lib/private-chat/private-turn";
import { PrivateUnlockDialog } from "@/components/private-chat/unlock-dialog";
import { fetchPass } from "@/components/private-chat/pass-client";
import { PassPurchaseDialog } from "@/components/private-chat/pass-purchase-dialog";
import type { PassView } from "@/lib/privacy/pass-schema";
import { uuid } from "@/lib/utils";
import { startChatErrorMessage } from "./start-chat";

export interface PrivateStartArgs {
  characterRef: string;
  /** Pin the new chat to this card version (character history). */
  cardId?: string;
  /** Resolve the opener's `{{char}}`/`{{user}}` before sealing (the room's
   *  doors know them). Absent: sealed as written; the room resolves it when
   *  it renders, like every message. */
  names?: { charName: string; userName: string };
}

type OnError = (message: string) => void;

const CHECK_FAILED = "Couldn’t check your private chat setup. Try again.";

/**
 * `start(args, onError)` resolves once it has navigated, failed (onError has
 * run) or opened the unlock dialog. Render `dialog` once, beside the control.
 */
export function usePrivateStart(): {
  start: (args: PrivateStartArgs, onError: OnError) => Promise<void>;
  dialog: React.ReactNode;
} {
  const router = useRouter();
  const { status, getMasterKey, dekFor } = usePrivateKeys();
  const [asking, setAsking] = useState(false);
  // What the unlock dialog is unlocking FOR — read once it reports success.
  const waiting = useRef<{ args: PrivateStartArgs; onError: OnError } | null>(null);
  // The purchase dialog, and what it is buying FOR (resumed on success).
  const [passView, setPassView] = useState<PassView | null>(null);
  const buying = useRef<{ args: PrivateStartArgs; onError: OnError } | null>(null);

  async function create(args: PrivateStartArgs, onError: OnError) {
    const masterKey = getMasterKey();
    if (!masterKey) {
      waiting.current = { args, onError };
      setAsking(true);
      return;
    }
    try {
      const { chatRef } = await createPrivateChat(
        {
          send: (method, url, body) => apiSend(method, url, body),
          newId: () => uuid(),
          names: args.names,
          newWrappedDek: async () => (await createChatKey(masterKey)).wrappedDek,
          sealerFor: async (ref, wrappedDek) => {
            const dek = await dekFor(ref, wrappedDek);
            return (binding, text) => sealText(dek, binding, text);
          },
        },
        args,
      );
      router.push(chatUrl(args.characterRef, chatRef));
    } catch (err) {
      onError(startChatErrorMessage(err, true));
    }
  }

  // No pass (none / lapsed) → buy first, then carry on with the SAME start.
  async function start(args: PrivateStartArgs, onError: OnError) {
    const pass = await fetchPass();
    if (!pass.ok) return onError(CHECK_FAILED);
    if (pass.view.available && (pass.view.state === "none" || pass.view.state === "lapsed")) {
      buying.current = { args, onError };
      setPassView(pass.view);
      return;
    }
    return proceed(args, onError);
  }

  async function proceed(args: PrivateStartArgs, onError: OnError) {
    if (status === "unlocked") return create(args, onError);
    const load = await fetchUserCrypto();
    if (!load.ok) return onError(CHECK_FAILED);
    if (!load.record) {
      router.push(privateSetupUrl(`${window.location.pathname}${window.location.search}`));
      return;
    }
    waiting.current = { args, onError };
    setAsking(true);
  }

  const dialog = (
    <>
    {passView ? (
      <PassPurchaseDialog
        open
        view={passView}
        onClose={() => {
          buying.current = null;
          setPassView(null);
        }}
        onPurchased={() => {
          const next = buying.current;
          buying.current = null;
          setPassView(null);
          if (next) void proceed(next.args, next.onError);
        }}
        onRefresh={() => {
          void fetchPass().then((p) => {
            if (p.ok) setPassView(p.view);
          });
        }}
      />
    ) : null}
    <PrivateUnlockDialog
      open={asking}
      onClose={() => {
        waiting.current = null;
        setAsking(false);
      }}
      onUnlocked={() => {
        const next = waiting.current;
        waiting.current = null;
        setAsking(false);
        if (next) void create(next.args, next.onError);
      }}
    />
    </>
  );
  return { start, dialog };
}
