"use client";

// "Copy to a normal chat" (private-encrypted-chats §11.2/§11.3): the browser
// decrypts and uploads a NEW plaintext chat; the private original stays. It
// needs the keys, so Copy asks to unlock first. Available when the pass has
// lapsed. A failure stays in the dialog and Copy is the retry.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { chatUrl } from "@/lib/app-urls";
import { useCopyToNormal } from "@/lib/private-chat/use-copy-out";
import { useEnsureUnlocked } from "./ensure-unlocked";

export interface CopyToNormalDialogProps {
  open: boolean;
  chatRef: string;
  characterRef: string;
  onClose: () => void;
}

/** Mount-per-open, so every open starts from a fresh hook state. */
export function CopyToNormalDialog(props: CopyToNormalDialogProps) {
  return props.open ? <Open {...props} /> : null;
}

function Open({ chatRef, characterRef, onClose }: CopyToNormalDialogProps) {
  const router = useRouter();
  const copy = useCopyToNormal({ chatRef });
  const unlock = useEnsureUnlocked();
  const [checkError, setCheckError] = useState<string | null>(null);
  const working = copy.state === "working";

  async function go(skipUnreadable = false) {
    setCheckError(null);
    await unlock.run(async () => {
      const res = await copy.start(skipUnreadable ? { skipUnreadable: true } : undefined);
      if (res.ok) router.push(chatUrl(characterRef, res.chatRef));
    }, setCheckError);
  }

  const error = checkError ?? (copy.state === "failed" ? (copy.error ?? "Couldn’t copy the chat.") : null);
  return (
    <>
      <ConfirmDialog
        open
        title="Copy to a normal chat?"
        description="This makes a normal, unencrypted copy of this chat on our servers. It will build memory like any other chat. Your private chat stays as it is."
        confirmLabel="Copy"
        busy={working}
        onConfirm={() => void go()}
        onCancel={onClose}
      >
        {copy.unreadable ? (
          <div role="alert" className="mb-2 space-y-2 text-xs text-destructive">
            <p>
              {`${copy.unreadable} ${copy.unreadable === 1 ? "message" : "messages"} in this chat couldn’t be decrypted and would be left out.`}
            </p>
            <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => void go(true)}>
              Copy the rest
            </Button>
          </div>
        ) : null}
        {error && !copy.unreadable ? (
          <p className="ph-no-capture text-xs text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </ConfirmDialog>
      {unlock.dialog}
    </>
  );
}
