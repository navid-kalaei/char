"use client";

import {
  Brain,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Pencil,
  RefreshCw,
  StepForward,
  Trash2,
} from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MessageContent } from "@/components/message-content";
import { IconButton } from "@/components/ui/icon-button";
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

/** The action row under a message: swipe controls, the always-visible
 * hidden-from-prompt marker, and the hover group (edit/regenerate/continue/
 * toggle-hidden/delete). Shown only when the row isn't being edited. */
function MessageActions({
  message,
  isUser,
  swipe,
  disabled,
  onBeginEdit,
  onRegenerate,
  onContinue,
  onToggleHidden,
  onDeleteFrom,
  onRemember,
}: {
  message: Message;
  isUser: boolean;
  swipe?: SwipeControl;
  disabled: boolean;
  onBeginEdit: () => void;
  onRegenerate?: () => void;
  onContinue?: () => void;
  onToggleHidden: () => void;
  onDeleteFrom: () => void;
  onRemember?: () => void;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-1 text-muted-foreground",
        isUser && "flex-row-reverse"
      )}
    >
      {swipe ? (
        <div className="flex items-center" data-testid="swipe-controls">
          <IconButton
            aria-label="Previous version"
            title="Previous version"
            onClick={swipe.onPrev}
            disabled={disabled || swipe.idx === 0}
          >
            <ChevronLeft className="h-4 w-4" />
          </IconButton>
          <span
            className="min-w-9 px-0.5 text-center text-[11px] tabular-nums"
            data-testid="swipe-counter"
          >
            {swipe.idx + 1} / {swipe.count}
          </span>
          <IconButton
            aria-label="Next version"
            title="Next version"
            onClick={swipe.onNext}
            disabled={disabled}
          >
            <ChevronRight className="h-4 w-4" />
          </IconButton>
        </div>
      ) : null}
      {message.hidden ? (
        // Always-visible state marker — the toggle itself lives in the
        // hover group, but "this message is invisible to the model"
        // shouldn't require a hover to discover.
        <span
          className="flex items-center gap-1 px-1 text-[11px] italic"
          data-testid="hidden-indicator"
        >
          <EyeOff className="h-3 w-3" /> hidden from prompt
        </span>
      ) : null}
      <div
        className={cn(
          "flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
          isUser && "flex-row-reverse"
        )}
      >
        <IconButton aria-label="Edit" title="Edit" onClick={onBeginEdit} disabled={disabled}>
          <Pencil className="h-3.5 w-3.5" />
        </IconButton>
        {onRemember ? (
          <IconButton
            aria-label="Remember this message"
            title="Remember this message"
            onClick={onRemember}
            disabled={disabled}
          >
            <Brain className="h-3.5 w-3.5" />
          </IconButton>
        ) : null}
        {onRegenerate ? (
          <IconButton
            aria-label="Regenerate"
            title="Regenerate"
            onClick={onRegenerate}
            disabled={disabled}
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </IconButton>
        ) : null}
        {onContinue ? (
          <IconButton
            aria-label="Continue"
            title="Continue the reply"
            onClick={onContinue}
            disabled={disabled}
            data-testid="continue-reply"
          >
            <StepForward className="h-3.5 w-3.5" />
          </IconButton>
        ) : null}
        <IconButton
          aria-label={message.hidden ? "Include in prompt" : "Exclude from prompt"}
          title={
            message.hidden
              ? "Include in prompt again"
              : "Exclude from prompt (the model won't see this message)"
          }
          onClick={onToggleHidden}
          disabled={disabled}
          data-testid="toggle-hidden"
        >
          {message.hidden ? (
            <Eye className="h-3.5 w-3.5" />
          ) : (
            <EyeOff className="h-3.5 w-3.5" />
          )}
        </IconButton>
        <IconButton
          aria-label="Delete from here"
          title="Delete from here"
          className="hover:bg-destructive/10 hover:text-destructive"
          onClick={onDeleteFrom}
          disabled={disabled}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </IconButton>
      </div>
    </div>
  );
}

export function MessageRow({
  message,
  avatarPath,
  characterName,
  personaName,
  personaAvatarPath,
  editing,
  editDraft,
  onEditDraftChange,
  onBeginEdit,
  onSaveEdit,
  onCancelEdit,
  onDeleteFrom,
  onRegenerate,
  onContinue,
  onToggleHidden,
  onRemember,
  swipe,
  disabled,
}: {
  message: Message;
  avatarPath: string;
  characterName: string;
  personaName: string | null;
  personaAvatarPath: string | null;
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
  /** Toggle hidden-from-prompt (ST's "exclude message from prompt"). */
  onToggleHidden: () => void;
  /** Capture this message's text into the chat's Memory store. */
  onRemember?: () => void;
  /** ‹ n / N › controls for cycling the reply's alternatives (last character
   * message only). onNext past the newest alternative generates a fresh one. */
  swipe?: SwipeControl;
  disabled: boolean;
}) {
  const isUser = message.role === "user";
  const userInitials = (personaName ?? "You").slice(0, 2).toUpperCase();
  return (
    <div
      className={cn("group flex items-start gap-3", isUser && "flex-row-reverse")}
    >
      <Avatar className="h-8 w-8">
        {isUser ? (
          <>
            {personaAvatarPath ? (
              <AvatarImage src={personaAvatarPath} alt={personaName ?? "You"} />
            ) : null}
            <AvatarFallback>{userInitials}</AvatarFallback>
          </>
        ) : (
          <>
            <AvatarImage src={avatarPath} alt={characterName} />
            <AvatarFallback>
              {characterName.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </>
        )}
      </Avatar>
      <div className={cn("flex max-w-[75%] flex-col gap-1", isUser && "items-end")}>
        <div
          className={cn(
            "rounded-2xl border px-4 py-2 shadow-xs",
            isUser
              ? "border-chat-user-border bg-chat-user-bg text-chat-user-fg"
              : "border-chat-char-border bg-chat-char-bg text-chat-char-fg",
            // Hidden from the prompt: still readable, visibly "ghosted".
            message.hidden && "border-dashed opacity-50"
          )}
        >
          {editing ? (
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
          ) : (
            <MessageContent text={message.content} variant={isUser ? "user" : "character"} />
          )}
        </div>
        {!editing ? (
          <MessageActions
            message={message}
            isUser={isUser}
            swipe={swipe}
            disabled={disabled}
            onBeginEdit={onBeginEdit}
            onRegenerate={onRegenerate}
            onContinue={onContinue}
            onToggleHidden={onToggleHidden}
            onDeleteFrom={onDeleteFrom}
            onRemember={onRemember}
          />
        ) : null}
      </div>
    </div>
  );
}
