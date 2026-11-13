import { X } from "lucide-react";
import type { TrimSource, TruncationNotice } from "@/lib/inference/protocol";
import { cn } from "@/lib/utils";
import { ZEN_DIM_NOTICE } from "./notice-stack";

/** The private chat's edge line (§11.1): its history has started to be trimmed. */
export const PRIVATE_EDGE_TEXT = "Earlier messages no longer fit and aren’t being sent.";

// What each shortened source is called in the copy. A Record over the closed
// TrimSource union (fragility rule 5) — a new source is a compile error here,
// not a silent gap in the notice.
const SOURCE_LABEL: Record<TrimSource, string> = {
  message: "your message",
  card: "the character's details",
  notes: "your author's and character's notes",
};

// Grammatical number of each label, so the verb agrees when a SINGLE source is
// shortened ("your message WAS" vs "the character's details WERE"). A list of
// two or more sources is always plural regardless.
const SOURCE_PLURAL: Record<TrimSource, boolean> = {
  message: false,
  card: true,
  notes: true,
};

/** "a" · "a and b" · "a, b and c" — for the human list of shortened sources. */
function joinAnd(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  const last = parts[parts.length - 1] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${last}`;
}

/**
 * Per-turn advisory (§11.19): the composer had to SHORTEN one or more
 * non-droppable prompt sources — the newest turn (the user's own message,
 * §11.21), the character card's must-send block (§11.22), or the at-depth notes
 * (§11.3) — to fit the model's context window. Amber like ChatCreditNotice
 * (advisory), never the destructive ChatErrorBanner: the user did nothing wrong,
 * they've outgrown this model's window. Dismissible; PER-TURN, so switching to a
 * larger-window model clears it on the next send (the parent replaces the notice
 * object each turn — see chat-panel).
 */
export function ChatTruncationNotice({
  notice,
  historyEdge = false,
  onDismiss,
  onUseLargerModel,
}: {
  /** The server's per-turn notice; null when only the private edge applies. */
  notice: TruncationNotice | null;
  /** PRIVATE chats (§11.1 "show the edge"): the last turn did not send the
   *  oldest history — the browser dropped what could not fit, or the composer
   *  left it out (`omittedMessages`). Only the browser can tell, so it says so. */
  historyEdge?: boolean;
  onDismiss: () => void;
  /** Opens the in-chat connection/model switcher dialog. */
  onUseLargerModel: () => void;
}) {
  const trimmed = notice?.trimmed ?? [];
  const list = joinAnd(trimmed.map((s) => SOURCE_LABEL[s]));
  const sentence = list.charAt(0).toUpperCase() + list.slice(1);
  const [firstSource] = trimmed;
  const plural =
    trimmed.length > 1 ||
    (firstSource !== undefined && SOURCE_PLURAL[firstSource]);
  const verb = plural ? "were" : "was";
  // The loudest case: the user watched the model answer a truncated copy of
  // their own message. Reassure them the full text is still stored.
  const messageTrimmed = trimmed.includes("message");
  // The other half of the advisory: nothing was trimmed going IN, the model ran
  // past the reply length coming OUT. Same chip, its own sentence — the fix is
  // the reply-length picker, not a larger model.
  const replyCut = notice?.replyCut === true;
  const trimmedAnything = trimmed.length > 0;
  return (
    <div
      role="status"
      className={cn(
        "mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-warning/30 bg-warning/5 px-3.5 py-2.5 text-xs text-warning",
        ZEN_DIM_NOTICE,
      )}
    >
      <span>
        {trimmedAnything ? (
          <>
            {sentence} {verb} shortened to fit{" "}
            <span className="font-medium">{notice?.model}</span>’s context window.
            {messageTrimmed ? " Your full message is saved in the chat." : ""}{" "}
          </>
        ) : null}
        {replyCut ? "The reply was cut short at your reply-length setting — raise it in the ⋯ menu for longer answers. " : ""}
        {historyEdge ? <span data-testid="private-history-edge">{PRIVATE_EDGE_TEXT}</span> : null}
      </span>
      {/* Blue, not amber: the one next-step action reads as a link (Nav Hi-Fi 4b).
          Only for a context trim — a larger model is no answer to a reply cut. */}
      {trimmedAnything || historyEdge ? (
        <button
          type="button"
          onClick={onUseLargerModel}
          className="font-medium text-primary underline-offset-2 hover:underline"
        >
          Use a larger model →
        </button>
      ) : null}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="ml-auto rounded p-0.5 text-warning/70 transition-colors hover:text-warning"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
