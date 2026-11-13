"use client";

import * as React from "react";
import { MESSAGE_BODY_TEXT, MESSAGE_META_TEXT, MESSAGE_SPEAKER_TEXT } from "@/components/message-type";
import { useIsClient } from "usehooks-ts";
import {
  CircleDot,
  CircleDashed,
  Eye,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Sparkles,
  StepForward,
  Trash2,
} from "lucide-react";
import { SwipePill } from "@/components/ui/swipe-pill";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { MessageContent } from "@/components/message-content";
import { IconButton } from "@/components/ui/icon-button";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useAfterMenuClose } from "@/lib/hooks/use-after-menu-close";
import { useLongPress } from "@/lib/hooks/use-long-press";
import { formatRelativeTime } from "@/lib/relative-time";
import type { Message } from "@/lib/chat/chat-message";
import { cn } from "@/lib/utils";
import { BottomSheet, DrawerHandle } from "@/components/ui/drawer";
import { avatarSized } from "@/lib/api-urls";
import { AVATAR_PEEK_WIDTH } from "@/lib/images/avatar-sizes";

/** ‹ n / N › controls for cycling a reply's alternatives. onNext past the
 * newest alternative generates a fresh one. */
export interface SwipeControl {
  idx: number;
  count: number;
  onPrev: () => void;
  onNext: () => void;
  /** Set when › may only page EXISTING versions (a lapsed Private pass): the
   *  last version's › is disabled and carries this reason. */
  nextDisabledReason?: string;
}

/** Zen fades the speaker label, timestamp and avatar (Z2) until the row is
 *  hovered or holds focus — the text is the surface, the attribution is not. */
const ZEN_FADE_LABEL =
  "zen:opacity-45 zen:transition-opacity zen:group-hover:opacity-100 zen:group-focus-within:opacity-100 motion-reduce:transition-none";

/** Finger travel (px) that commits a horizontal swipe. */
const SWIPE_COMMIT_PX = 48;

/** Horizontal swipe on the reply block cycles alternatives (touch only).
 * `touch-pan-y` on the block keeps vertical scrolling native; a mostly-
 * horizontal drag past the threshold commits prev/next. */
function useSwipeGesture(swipe: SwipeControl | undefined, disabled: boolean) {
  const start = React.useRef<{ x: number; y: number } | null>(null);
  if (!swipe) return {};
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (t) start.current = { x: t.clientX, y: t.clientY };
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const s = start.current;
      start.current = null;
      const t = e.changedTouches[0];
      if (!s || !t || disabled) return;
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Math.abs(dx) < SWIPE_COMMIT_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      // Swipe left advances (past the newest = generate in place); right goes back.
      if (dx < 0) swipe.onNext();
      else if (swipe.idx > 0) swipe.onPrev();
    },
  };
}

/** The persistent ‹ n / m › pill (last character reply only) — the shared
 *  pager, with chat's "past the newest generates" next button. */
function ReplySwipePill({ swipe, disabled }: { swipe: SwipeControl; disabled: boolean }) {
  return (
    <SwipePill
      idx={swipe.idx}
      count={swipe.count}
      onPrev={swipe.onPrev}
      onNext={swipe.onNext}
      disabled={disabled}
      nextDisabled={swipe.nextDisabledReason !== undefined}
      nextTitle={swipe.nextDisabledReason ?? "Next version (past the newest generates a new reply)"}
    />
  );
}

interface RowActions {
  onBeginEdit: () => void;
  /** Editing is refused (a lapsed Private pass): Edit stays visible, disabled. */
  editLocked?: boolean;
  onRegenerate?: () => void;
  onContinue?: () => void;
  onVisualize?: () => void;
  onToggleHidden: () => void;
  onDeleteFrom: () => void;
  onRemember?: () => void;
}

/** Desktop hover bar (audit T1): the primary actions that apply, labelled, then
 *  a per-message ⋯ for the rest — the same order as the long-press sheet. */
function HoverActionBar({
  message,
  actions,
  disabled,
}: {
  message: Message;
  actions: RowActions;
  disabled: boolean;
}) {
  const label = "flex items-center gap-1 rounded-md px-2 py-1 text-[12px] transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
  // The ⋯ rows run once the menu has handed focus back to ⋯, so the delete
  // confirm (and the edit box) keep focus instead of losing it to ⋯ (M-4).
  const afterClose = useAfterMenuClose();
  const remember = actions.onRemember;
  return (
    // delay-300 / group-hover:delay-0: appears instantly, lingers on exit — the
    // bar sits flush with the row's bottom edge, so an instant fade made it
    // vanish the moment the pointer overshot into the gap between messages.
    // has-data-popup-open: the ⋯ menu portals out of the row, so hover and
    // focus-within both leave it; the open trigger keeps the bar up.
    <div
      data-testid="hover-action-bar"
      className="flex items-center gap-0.5 rounded-9 border bg-card p-0.5 text-muted-foreground opacity-0 transition-opacity delay-300 focus-within:opacity-100 focus-within:delay-0 group-hover:opacity-100 group-hover:delay-0 has-data-popup-open:opacity-100 has-data-popup-open:delay-0 pointer-coarse:hidden"
    >
      {actions.onRegenerate ? (
        <button type="button" className={label} onClick={actions.onRegenerate} disabled={disabled}>
          <RefreshCw className="h-3 w-3" /> regenerate
        </button>
      ) : null}
      {actions.onContinue ? (
        <button
          type="button"
          className={label}
          onClick={actions.onContinue}
          disabled={disabled}
          data-testid="continue-reply"
        >
          <StepForward className="h-3 w-3" /> continue
        </button>
      ) : null}
      {actions.onVisualize ? (
        <button
          type="button"
          className={label}
          onClick={actions.onVisualize}
          disabled={disabled}
          data-testid="visualize-scene"
        >
          <Sparkles className="h-3 w-3 text-remix" /> image
        </button>
      ) : null}
      <DropdownMenu modal={false} onOpenChangeComplete={afterClose.onOpenChangeComplete}>
        <DropdownMenuTrigger
          render={
            <IconButton
              aria-label="More actions"
              title="More actions"
              disabled={disabled}
              className="h-6 w-6"
              data-testid="message-overflow"
            />
          }
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </DropdownMenuTrigger>
        {/* ph-no-capture: the content portals past the room's replay block. */}
        <DropdownMenuContent align="start" className="ph-no-capture min-w-44">
          <DropdownMenuItem
            disabled={actions.editLocked}
            title={actions.editLocked ? "Renew Private to edit" : undefined}
            onClick={() => afterClose.queue(actions.onBeginEdit)}
          >
            <Pencil className="h-3.5 w-3.5" /> Edit
          </DropdownMenuItem>
          {remember ? (
            <DropdownMenuItem onClick={() => afterClose.queue(remember)}>
              <CircleDot className="h-3.5 w-3.5" /> Remember
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onClick={() => afterClose.queue(actions.onToggleHidden)}
            title={message.hidden ? undefined : "The model won't see this message"}
            data-testid="toggle-hidden"
          >
            {message.hidden ? <Eye className="h-3.5 w-3.5" /> : <CircleDashed className="h-3.5 w-3.5" />}
            {message.hidden ? "Show in story" : "Hide from story"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => afterClose.queue(actions.onDeleteFrom)}>
            <Trash2 className="h-3.5 w-3.5" /> Delete from here
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Mobile long-press bottom sheet: every action, 44px labeled targets. */
function ActionSheet({
  open,
  onClose,
  message,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  message: Message;
  actions: RowActions;
}) {
  const mounted = useIsClient();
  if (!mounted || !open) return null;
  const row =
    "flex min-h-11 w-full items-center gap-3 rounded-md px-3 py-2.5 text-left text-sm";
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    // ph-no-capture: portals past the chat room's replay block and shows message text.
    <BottomSheet
      open
      onClose={onClose}
      aria-label="Message actions"
      backdropClassName="bg-black/60"
      className="ph-no-capture rounded-t-2xl border-t bg-card p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-xl"
    >
        <DrawerHandle className="mb-1 mt-1 bg-muted" />
        {actions.onRegenerate ? (
          <button type="button" className={row} onClick={run(actions.onRegenerate)}>
            <RefreshCw className="h-4 w-4" /> Regenerate reply
          </button>
        ) : null}
        {actions.onContinue ? (
          <button type="button" className={row} onClick={run(actions.onContinue)}>
            <StepForward className="h-4 w-4" /> Continue reply
          </button>
        ) : null}
        {actions.onVisualize ? (
          <button type="button" className={row} onClick={run(actions.onVisualize)}>
            <Sparkles className="h-4 w-4 text-remix" /> Make an image of this scene
          </button>
        ) : null}
        {/* Primary first, then the desktop ⋯ overflow's rows, in its order (T1). */}
        <button
          type="button"
          className={`${row} disabled:opacity-40`}
          disabled={actions.editLocked}
          onClick={run(actions.onBeginEdit)}
        >
          <Pencil className="h-4 w-4" /> Edit message
        </button>
        {actions.onRemember ? (
          <button type="button" className={row} onClick={run(actions.onRemember)}>
            <CircleDot className="h-4 w-4" /> Remember this
          </button>
        ) : null}
        <button type="button" className={row} onClick={run(actions.onToggleHidden)}>
          {message.hidden ? (
            <>
              <Eye className="h-4 w-4" /> Show in story
            </>
          ) : (
            <>
              <CircleDashed className="h-4 w-4" /> Hide from story
            </>
          )}
        </button>
        <div className="my-1 border-t" />
        <button
          type="button"
          className={cn(row, "text-destructive")}
          onClick={run(actions.onDeleteFrom)}
        >
          <Trash2 className="h-4 w-4" /> Delete from here
        </button>
    </BottomSheet>
  );
}

export function MessageRow({
  message,
  avatarPath,
  characterName,
  editing,
  editDraft,
  onEditDraftChange,
  onBeginEdit,
  editLocked,
  onSaveEdit,
  onCancelEdit,
  onDeleteFrom,
  onRegenerate,
  onContinue,
  onVisualize,
  onToggleHidden,
  onRemember,
  onOpenSheet,
  swipe,
  disabled,
}: {
  message: Message;
  /** Null = no avatar; the initials fallback shows. */
  avatarPath: string | null;
  characterName: string;
  editing: boolean;
  editDraft: string;
  onEditDraftChange: (v: string) => void;
  onBeginEdit: () => void;
  /** A lapsed Private pass: Edit is shown disabled (Hide and reading stay). */
  editLocked?: boolean;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onDeleteFrom: () => void;
  onRegenerate?: () => void;
  /** Extend the reply in place (ST continue) — last character message only. */
  onContinue?: () => void;
  /** Open image mode on this moment — last character message only. */
  onVisualize?: () => void;
  /** Toggle hidden-from-prompt ("Hide from story"). */
  onToggleHidden: () => void;
  /** Capture this message's text into the chat's Memory store. */
  onRemember?: () => void;
  /** Open the character sheet — the reply avatar is a door to it. */
  onOpenSheet?: () => void;
  /** ‹ n / N › controls for cycling the reply's alternatives (last character
   * message only). onNext past the newest alternative generates a fresh one. */
  swipe?: SwipeControl;
  disabled: boolean;
}) {
  const isUser = message.role === "user";
  const coarse = useCoarsePointer();
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const actions: RowActions = {
    onBeginEdit,
    editLocked,
    onRegenerate,
    onContinue,
    onVisualize,
    onToggleHidden,
    onDeleteFrom,
    onRemember,
  };
  const longPress = useLongPress(() => setSheetOpen(true), coarse && !editing && !disabled);
  const swipeGesture = useSwipeGesture(swipe, disabled);

  const editBlock = (
    <div className="flex w-full flex-col gap-2">
      <Textarea
        value={editDraft}
        onChange={(e) => onEditDraftChange(e.target.value)}
        rows={Math.min(12, Math.max(3, editDraft.split("\n").length + 1))}
        className="w-full min-w-0 resize-none bg-background/60 sm:min-w-[260px]"
        autoFocus
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancelEdit}>
          Cancel
        </Button>
        <Button size="sm" onClick={onSaveEdit}>
          Save
        </Button>
      </div>
    </div>
  );

  const hiddenMarker = message.hidden ? (
    <span
      className={cn("flex items-center gap-1 italic text-muted-foreground", MESSAGE_META_TEXT)}
      data-testid="hidden-indicator"
    >
      <CircleDashed className="h-3 w-3" /> hidden from story
    </span>
  ) : null;

  if (isUser) {
    return (
      <div
        className="group flex flex-col items-end gap-1 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none]"
        {...longPress}
      >
        {editing ? (
          editBlock
        ) : (
          <div
            className={cn(
              "max-w-[72%] rounded-2xl rounded-br-4 bg-chat-user-bg px-3.5 py-2 text-chat-user-fg lg:max-w-[78%]",
              message.hidden && "opacity-50"
            )}
          >
            <MessageContent text={message.content} className={MESSAGE_BODY_TEXT} />
          </div>
        )}
        {!editing ? (
          <div className="flex items-center gap-2">
            {hiddenMarker}
            {/* delay: see HoverActionBar — linger on exit so the icons stay
                aimable when the pointer overshoots the row. */}
            <div className="flex items-center rounded-9 text-muted-foreground opacity-0 transition-opacity delay-300 focus-within:opacity-100 focus-within:delay-0 group-hover:opacity-100 group-hover:delay-0 pointer-coarse:hidden">
              <IconButton aria-label="Edit" title="Edit" onClick={onBeginEdit} disabled={disabled || editLocked} className="h-6 w-6">
                <Pencil className="h-3 w-3" />
              </IconButton>
              <IconButton
                aria-label={message.hidden ? "Show in story" : "Hide from story"}
                title={message.hidden ? "Show in story" : "Hide from story"}
                onClick={onToggleHidden}
                disabled={disabled}
                className="h-6 w-6"
                data-testid="toggle-hidden"
              >
                {message.hidden ? <Eye className="h-3 w-3" /> : <CircleDashed className="h-3 w-3" />}
              </IconButton>
              <IconButton
                aria-label="Delete from here"
                title="Delete from here"
                className="h-6 w-6 hover:bg-destructive/10 hover:text-destructive"
                onClick={onDeleteFrom}
                disabled={disabled}
              >
                <Trash2 className="h-3 w-3" />
              </IconButton>
            </div>
          </div>
        ) : null}
        <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} message={message} actions={actions} />
      </div>
    );
  }

  return (
    <div
      // No width cap: the room's column IS the measure (chat-panel MEASURE),
      // so the reply fills it and ends where the user bubbles and composer do.
      className="group flex items-start gap-2.5 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] lg:gap-3"
      {...longPress}
    >
      {/* T3: at lg+ the portrait column already shows this face; name only.
          Zen hides that column, so the face returns to the row there. */}
      <button
        type="button"
        onClick={onOpenSheet}
        disabled={!onOpenSheet}
        aria-label={`${characterName} — view character sheet`}
        data-testid="row-avatar"
        className={cn("mt-0.5 shrink-0 rounded-full lg:hidden zen:lg:flex", ZEN_FADE_LABEL)}
      >
        <Avatar className="h-6 w-6">
          {/* 24 px, once per reply — the highest-volume avatar box: the peek tier. */}
          {avatarPath ? <AvatarImage src={avatarSized(avatarPath, AVATAR_PEEK_WIDTH)} alt={characterName} /> : null}
          <AvatarFallback>{characterName.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
      </button>
      <div
        className={cn(
          "min-w-0 flex-1 touch-pan-y border-l-2 border-border/60 pl-3 lg:pl-3.5",
          message.hidden && !editing && "opacity-50"
        )}
        {...swipeGesture}
      >
        <div className={cn("flex items-baseline gap-2", ZEN_FADE_LABEL)}>
          <button
            type="button"
            onClick={onOpenSheet}
            disabled={!onOpenSheet}
            aria-label={`${characterName} — view character sheet`}
            data-testid="row-name"
            className={cn(MESSAGE_SPEAKER_TEXT, "text-left enabled:hover:underline pointer-coarse:min-h-6")}
          >
            {characterName}
          </button>
          {/* suppressHydrationWarning: relative time drifts between SSR and hydration */}
          {message.at ? (
            <span suppressHydrationWarning className={cn("text-muted-foreground", MESSAGE_META_TEXT)}>
              {formatRelativeTime(message.at, { suffix: false })}
            </span>
          ) : null}
        </div>
        {editing ? (
          <div className="mt-1">{editBlock}</div>
        ) : (
          <MessageContent text={message.content} className={MESSAGE_BODY_TEXT} />
        )}
        {!editing ? (
          <div className="mt-1.5 flex min-h-7 flex-wrap items-center gap-2">
            {swipe ? <ReplySwipePill swipe={swipe} disabled={disabled} /> : null}
            {onRegenerate ? (
              <IconButton
                aria-label="Regenerate"
                title="Regenerate"
                onClick={onRegenerate}
                disabled={disabled}
                className="hidden h-11 w-11 rounded-full border pointer-coarse:flex"
              >
                {/* Touch-only, 44px: a 20px glyph, not 16 (M-20). */}
                <RefreshCw className="h-5 w-5" />
              </IconButton>
            ) : null}
            {hiddenMarker}
            <HoverActionBar message={message} actions={actions} disabled={disabled} />
          </div>
        ) : null}
      </div>
      <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} message={message} actions={actions} />
    </div>
  );
}
