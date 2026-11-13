"use client";

// The unlock form in a dialog, for flows that need the keys before an action
// (starting a private chat). Escape / focus / scroll lock are the app dialog
// primitive's (`ui/modal` → dialog-stack). `onUnlocked` fires once key-session
// has the key (after "Not now" when a recovery key was used, so the prompt to
// set a new passphrase is seen).

import { Modal } from "@/components/ui/modal";
import { UnlockForm } from "@/components/private-chat/unlock-form";

export function PrivateUnlockDialog({
  open,
  onClose,
  onUnlocked,
}: {
  open: boolean;
  onClose: () => void;
  onUnlocked: () => void;
}) {
  return (
    <Modal open={open} title="Unlock private chats" onClose={onClose} className="sm:max-w-sm">
      {/* Mounted only while open, so the form (and any typed secret) is dropped on close. */}
      {open ? (
        <div className="ph-no-capture">
          <UnlockForm onDone={onUnlocked} />
        </div>
      ) : null}
    </Modal>
  );
}
