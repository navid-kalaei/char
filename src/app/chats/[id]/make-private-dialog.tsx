"use client";

// "Make this chat private?" (private-encrypted-chats §11.3). One action: an
// encrypted copy, then unpublish and hard-delete the original. The hook owns
// the sequence; this owns the words. While it runs the dialog is `busy`
// (Escape/backdrop locked). A failure stays here with the reason, the original
// untouched, and Confirm turns into the Retry. A preflight that could not load
// is its own state — never "0 images, not published".

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { chatUrl } from "@/lib/app-urls";
import { useMakePrivate, type MakePrivateStep } from "@/lib/private-chat/use-make-private";
import { COPY_MISMATCH_CODE, MAX_PRIVATE_TRANSCRIPT_MESSAGES, type MakePrivateRefusal } from "@/lib/chat/private-chat";
import { usePass } from "@/components/private-chat/pass-client";
import { PRIVATE_PASS_LAPSED_CODE } from "@/lib/privacy/pass-schema";
import { useEnsureUnlocked } from "./ensure-unlocked";

/** What each preflight refusal (bar the pass one, which offers Get/Renew) says. */
const REFUSAL_TEXT: Record<Exclude<MakePrivateRefusal, typeof PRIVATE_PASS_LAPSED_CODE>, string> = {
  not_available: "This chat can’t be made private.",
  already_private: "This chat is already private.",
  unavailable: "Private chats aren’t available yet.",
  too_long: `This chat is too long to make private: past ${MAX_PRIVATE_TRANSCRIPT_MESSAGES.toLocaleString("en-US")} messages a private chat can never be copied back out or published.`,
};

const STEP_LABEL: Record<Exclude<MakePrivateStep, "idle" | "done">, string> = {
  checking: "Checking…",
  encrypting: "Encrypting…",
  saving: "Saving…",
  verifying: "Checking the copy…",
  removing: "Removing the old version…",
};

export interface MakePrivateDialogProps {
  open: boolean;
  chatRef: string;
  characterRef: string;
  onClose: () => void;
  /** Opens the room's purchase/renew dialog (offered when the pass lapsed). */
  onRenew?: () => void;
}

/** Mount-per-open: every open runs a fresh preflight and starts unticked. */
export function MakePrivateDialog(props: MakePrivateDialogProps) {
  return props.open ? <Open {...props} /> : null;
}

const Line = ({ children }: { children: React.ReactNode }) => <li>{children}</li>;

function Open({ chatRef, characterRef, onClose, onRenew }: MakePrivateDialogProps) {
  const router = useRouter();
  const mp = useMakePrivate({ chatRef, characterRef });
  const unlock = useEnsureUnlocked();
  const [deleteImages, setDeleteImages] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  const [cancelling, setCancelling] = useState(false);

  // The pass view words the refusal (never had one vs lapsed). The purchase
  // dialog updates this SAME SWR entry, so a purchase made from here shows up
  // as an active pass and re-runs the preflight below.
  const { data: passView } = usePass(true);
  const passState = passView?.state;
  const passActive = passState === "active" || passState === "grace";
  const p0 = mp.preflight;
  const passRefused = p0.status === "ready" && !p0.eligible && p0.reason === PRIVATE_PASS_LAPSED_CODE;
  useEffect(() => {
    if (passActive && passRefused) mp.reloadPreflight();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the pass turns active
  }, [passActive]);

  // A lock mid-run: ask for the passphrase, then carry on — the user need not
  // find the unlock themselves.
  useEffect(() => {
    if (mp.failure?.code !== "locked") return;
    void unlock.run(() => void finish(mp.retry()), setCheckError);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per failure; run/finish are re-created each render
  }, [mp.failure]);

  const running = mp.step !== "idle" && mp.step !== "done" && mp.failure === null;
  const pre = mp.preflight;
  // A run has started and not finished: Cancel must remove the half-made copy.
  const started = mp.failure !== null || running;

  async function cancel() {
    if (!started) return onClose();
    setCancelling(true);
    setCheckError(null);
    try {
      await mp.cancel();
      onClose();
    } catch {
      setCheckError("Couldn’t remove the unfinished copy. Try Cancel again.");
      setCancelling(false);
    }
  }

  async function finish(p: Promise<{ ok: true; privateChatRef: string } | { ok: false }>) {
    const res = await p;
    if (res.ok) router.push(chatUrl(characterRef, res.privateChatRef));
  }
  function go(action: () => Promise<{ ok: true; privateChatRef: string } | { ok: false }>) {
    setCheckError(null);
    void unlock.run(() => void finish(action()), setCheckError);
  }

  // What the confirm button is, per state.
  let confirmLabel = "Make private";
  let onConfirm: () => void = () => go(() => mp.start({ deleteImages }));
  let destructive = true;
  if (mp.failure?.code === COPY_MISMATCH_CODE) {
    // The copy is stale: a retry would be refused again. The one way forward
    // is to drop it (what Cancel does) and start over from the menu.
    confirmLabel = "Discard copy";
    destructive = false;
    onConfirm = () => void cancel();
  } else if (mp.failure) {
    confirmLabel = "Retry";
    onConfirm = () => go(() => mp.retry());
  } else if (pre.status === "failed") {
    confirmLabel = "Retry";
    destructive = false;
    onConfirm = mp.reloadPreflight;
  } else if (pre.status === "loading") {
    confirmLabel = "Checking…";
    onConfirm = () => {};
  } else if (!pre.eligible) {
    destructive = false;
    if (pre.reason === PRIVATE_PASS_LAPSED_CODE && onRenew) {
      confirmLabel = passState === "lapsed" ? "Renew" : "Get Private";
      onConfirm = onRenew;
    } else {
      confirmLabel = "Close";
      onConfirm = onClose;
    }
  }

  let body: React.ReactNode = null;
  if (pre.status === "loading") {
    body = <p role="status">Checking this chat…</p>;
  } else if (pre.status === "failed") {
    body = <p role="alert">Couldn’t check this chat. Try again.</p>;
  } else if (!pre.eligible) {
    body =
      pre.reason === PRIVATE_PASS_LAPSED_CODE ? (
        <p>
          {passState === "lapsed"
            ? "Your Private pass has lapsed. Renew it to make this chat private."
            : "Private chats need an active Private pass."}
        </p>
      ) : (
        <p>{(pre.reason && REFUSAL_TEXT[pre.reason]) ?? "This chat can’t be made private."}</p>
      );
  } else {
    const images = pre.imageCount === 1 ? "1 image" : `${pre.imageCount} images`;
    body = (
      <ul className="list-disc space-y-1.5 pl-5">
        <Line>
          This chat’s memory — its summary and remembered facts — is deleted, and it will no longer build long-term
          memory.
        </Line>
        <Line>
          The current version of this chat is removed from our servers. Backups and diagnostic logs made before
          today may still contain it for up to 30 days (backups: until they are rotated).
        </Line>
        {pre.published ? (
          <Line>
            The published copy is taken down. Like any removed publication, a hidden copy of what was published is
            kept on our servers. Anything people already read or forked is not affected.
          </Line>
        ) : null}
        {pre.imageCount > 0 ? (
          <Line>
            {`${images} from this chat and the prompts used to make them stay in My images, unencrypted, unless you tick “Also delete these images”.`}
          </Line>
        ) : null}
        {pre.blockedImageCount > 0 ? (
          <Line>Image requests from this chat that were blocked are kept as a moderation record.</Line>
        ) : null}
      </ul>
    );
  }

  const stepLine =
    running && mp.step !== "idle" && mp.step !== "done" ? (
      <p role="status" className="text-sm text-foreground">
        {STEP_LABEL[mp.step]}
        {mp.step === "saving" && mp.progress
          ? ` ${mp.progress.done} of ${mp.progress.total} messages`
          : ""}
      </p>
    ) : null;

  const error = checkError;
  return (
    <>
      <ConfirmDialog
        open
        size="lg"
        title="Make this chat private?"
        description={body}
        confirmLabel={confirmLabel}
        destructive={destructive}
        busy={running || cancelling}
        onConfirm={onConfirm}
        onCancel={() => void cancel()}
      >
        {pre.status === "ready" && pre.eligible && pre.imageCount > 0 && !mp.failure ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={deleteImages}
              disabled={running}
              onChange={(e) => setDeleteImages(e.target.checked)}
              className="size-4 accent-primary"
            />
            Also delete these images
          </label>
        ) : null}
        {stepLine}
        {mp.failure ? (
          <div role="alert" className="space-y-1 text-sm text-destructive">
            <p>{mp.failure.message}</p>
            {mp.failure.originalKept === true ? <p>Your original chat was not changed.</p> : null}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </ConfirmDialog>
      {unlock.dialog}
    </>
  );
}
