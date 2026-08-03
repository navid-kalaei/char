"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { useIsClient } from "usehooks-ts";
import {
  ChevronLeft,
  ChevronRight,
  CircleDot,
  CircleDashed,
  Eye,
  Pencil,
  RefreshCw,
  Sparkles,
  StepForward,
  Trash2,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MessageContent } from "@/components/message-content";
import { IconButton } from "@/components/ui/icon-button";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import { useLongPress } from "@/lib/hooks/use-long-press";
import { formatRelativeTime } from "@/lib/relative-time";
import type { Message } from "@/lib/chat/chat-message";
import { cn } from "@/lib/utils";

/** ‹ n / N › controls for cycling a reply's alternatives. onNext past the
 * newest alternative generates a fresh one. */
export interface SwipeControl {
  idx: number;
  count: number;
  onPrev: () => void;
  onNext: () => void;
}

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

/** The persistent ‹ n / m › pill (last character reply only). */
function SwipePill({ swipe, disabled }: { swipe: SwipeControl; disabled: boolean }) {
  return (
    <div
      className="flex items-center rounded-full border text-muted-foreground"
      data-testid="swipe-controls"
    >
      <IconButton
        aria-label="Previous version"
        title="Previous version"
        onClick={swipe.onPrev}
        disabled={disabled || swipe.idx === 0}
        className="h-7 w-7 rounded-full pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </IconButton>
      <span
        className="min-w-8 px-0.5 text-center text-[11px] tabular-nums text-foreground/80"
        data-testid="swipe-counter"
      >
        {swipe.idx + 1} / {swipe.count}
      </span>
      <IconButton
        aria-label="Next version"
        title="Next version (past the newest generates a new reply)"
        onClick={swipe.onNext}
        disabled={disabled}
        className="h-7 w-7 rounded-full pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </IconButton>
    </div>
  );
}

interface RowActions {
  onBeginEdit: () => void;
  onRegenerate?: () => void;
  onContinue?: () => void;
  onVisualize?: () => void;
  onToggleHidden: () => void;
  onDeleteFrom: () => void;
  onRemember?: () => void;
}

/** Desktop hover bar: labeled primary actions + icon-only hide/delete. */
function HoverActionBar({
  message,
  actions,
  disabled,
}: {
  message: Message;
  actions: RowActions;
  disabled: boolean;
}) {
  const label = "flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
  return (
    // delay-300 / group-hover:delay-0: appears instantly, lingers on exit — the
    // bar sits flush with the row's bottom edge, so an instant fade made it
    // vanish the moment the pointer overshot into the gap between messages.
    <div className="flex items-center gap-0.5 rounded-9 border bg-card p-0.5 text-muted-foreground opacity-0 transition-opacity delay-300 focus-within:opacity-100 focus-within:delay-0 group-hover:opacity-100 group-hover:delay-0 pointer-coarse:hidden">
      {actions.onRegenerate ? (
        <button type="button" className={label} onClick={actions.onRegenerate} disabled={disabled}>
          <RefreshCw className="h-3 w-3" /> regenerate
        </button>
      ) : null}
      <button type="button" className={label} onClick={actions.onBeginEdit} disabled={disabled}>
        <Pencil className="h-3 w-3" /> edit
      </button>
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
      {actions.onRemember ? (
        <button type="button" className={label} onClick={actions.onRemember} disabled={disabled}>
          <CircleDot className="h-3 w-3" /> remember
        </button>
      ) : null}
      <IconButton
        aria-label={message.hidden ? "Show in story" : "Hide from story"}
        title={message.hidden ? "Show in story" : "Hide from story (the model won't see this message)"}
        onClick={actions.onToggleHidden}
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
        onClick={actions.onDeleteFrom}
        disabled={disabled}
      >
        <Trash2 className="h-3 w-3" />
      </IconButton>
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
  return createPortal(
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Message actions">
      {/* stopPropagation: a portal escapes the DOM tree but not the React tree,
          so a backdrop click still bubbles to the message row that rendered it. */}
      <div
        className="absolute inset-0 bg-black/60"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        aria-hidden
      />
      <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t bg-card p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-xl">
        <div className="mx-auto mb-1 mt-1 h-1 w-9 rounded-full bg-muted" aria-hidden />
        {actions.onRegenerate ? (
          <button type="button" className={row} onClick={run(actions.onRegenerate)}>
            <RefreshCw className="h-4 w-4" /> Regenerate reply
          </button>
        ) : null}
        <button type="button" className={row} onClick={run(actions.onBeginEdit)}>
          <Pencil className="h-4 w-4" /> Edit message
        </button>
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
      </div>
    </div>,
    document.body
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
  onSaveEdit,
  onCancelEdit,
  onDeleteFrom,
  onRegenerate,
  onContinue,
  onVisualize,
  onToggleHidden,
  onRemember,
  swipe,
  disabled,
}: {
  message: Message;
  avatarPath: string;
  characterName: string;
  editing: boolean;
  editDraft: string;
  onEditDraftChange: (v: string) => void;
  onBeginEdit: () => void;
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
      className="flex items-center gap-1 text-[11px] italic text-muted-foreground"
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
            <MessageContent
              text={message.content}
              variant="user"
              className="text-[12.5px] leading-[1.6] lg:text-[13.5px] lg:leading-[1.7]"
            />
          </div>
        )}
        {!editing ? (
          <div className="flex items-center gap-2">
            {hiddenMarker}
            {/* delay: see HoverActionBar — linger on exit so the icons stay
                aimable when the pointer overshoots the row. */}
            <div className="flex items-center rounded-9 text-muted-foreground opacity-0 transition-opacity delay-300 focus-within:opacity-100 focus-within:delay-0 group-hover:opacity-100 group-hover:delay-0 pointer-coarse:hidden">
              <IconButton aria-label="Edit" title="Edit" onClick={onBeginEdit} disabled={disabled} className="h-6 w-6">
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
      className="group flex max-w-[92%] items-start gap-2.5 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] lg:max-w-[88%] lg:gap-3"
      {...longPress}
    >
      <Avatar className="mt-0.5 h-6 w-6 lg:h-[30px] lg:w-[30px]">
        <AvatarImage src={avatarPath} alt={characterName} />
        <AvatarFallback>{characterName.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div
        className={cn(
          "min-w-0 flex-1 touch-pan-y border-l-2 border-border/60 pl-3 lg:pl-3.5",
          message.hidden && !editing && "opacity-50"
        )}
        {...swipeGesture}
      >
        <div className="flex items-baseline gap-2">
          <span className="text-[11.5px] font-semibold text-foreground lg:text-[13px]">
            {characterName}
          </span>
          {/* suppressHydrationWarning: relative time drifts between SSR and hydration */}
          {message.at ? (
            <span suppressHydrationWarning className="text-[10.5px] text-muted-foreground">
              {formatRelativeTime(message.at, { suffix: false })}
            </span>
          ) : null}
        </div>
        {editing ? (
          <div className="mt-1">{editBlock}</div>
        ) : (
          <MessageContent
            text={message.content}
            variant="character"
            className="text-[12.5px] leading-[1.6] lg:text-[13.5px] lg:leading-[1.7]"
          />
        )}
        {!editing ? (
          <div className="mt-1.5 flex min-h-7 flex-wrap items-center gap-2">
            {swipe ? <SwipePill swipe={swipe} disabled={disabled} /> : null}
            {onRegenerate ? (
              <IconButton
                aria-label="Regenerate"
                title="Regenerate"
                onClick={onRegenerate}
                disabled={disabled}
                className="hidden h-11 w-11 rounded-full border pointer-coarse:flex"
              >
                <RefreshCw className="h-4 w-4" />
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
