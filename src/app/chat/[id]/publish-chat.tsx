"use client";

// Chat publishing (community slice 4a, chat-publishing wireframe §01/§04):
// the publish flow from the chat header ⋯, the persona gate that resolves
// in place (never a dead-end), the anonymous toggle in the shared
// IrreversibilityModal's footer `options` slot, and the owner-side manage/
// delete modals. The server re-derives every gate — everything here is UX.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { ChatPublishedSchema, CHAT_TITLE_MAX, CHAT_DESCRIPTION_MAX, type ChatPublished } from "@/lib/community/validators";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import { PersonaPublishFlow } from "@/components/community/persona-publish-flow";

/** Server-derived publish state, computed in chat-room.tsx (RSC) and refreshed
 *  by router.refresh() — no client effects re-derive any of it. */
export interface ChatPublishInfo {
  chatId: string;
  characterName: string;
  /** Messages that would freeze (visible only — hidden excluded). */
  visibleMessageCount: number;
  /** B1: the chat's pinned card is live in the public catalog. */
  characterPublic: boolean;
  /** The ACTIVE persona — what the publish pins. Null = none selected. */
  persona: {
    id: string;
    name: string;
    description: string;
    avatarPath: string | null;
    /** Live publication's current version; null = not published. */
    publishedSeq: number | null;
    /** The persona's public page was removed — it can never be republished. */
    publishedRemoved: boolean;
  } | null;
  publisher: { name: string; handle: string | null };
  /** This chat's publication (live or tombstoned). */
  published: {
    publicId: string;
    url: string;
    title: string;
    description: string;
    anonymous: boolean;
    removed: boolean;
  } | null;
}

type Step = null | "gate" | "personaFlow" | "confirm" | "done" | "manage" | "deleteConfirm";

export function ChatPublishModals({
  info,
  chatTitle,
  open,
  onClose,
}: {
  info: ChatPublishInfo;
  /** The private chat's title — prefills the story title. */
  chatTitle: string;
  /** Which flow the ⋯ menu asked for; null = closed. */
  open: "publish" | "manage" | null;
  onClose: () => void;
}) {
  // Mount-per-open so every open starts with fresh state (the
  // IrreversibilityModal pattern).
  if (open === null) return null;
  return <Flows info={info} chatTitle={chatTitle} mode={open} onClose={onClose} />;
}

function Flows({
  info,
  chatTitle,
  mode,
  onClose,
}: {
  info: ChatPublishInfo;
  chatTitle: string;
  mode: "publish" | "manage";
  onClose: () => void;
}) {
  const router = useRouter();
  // The gate only appears when something is private (wireframe §01); the
  // persona check flips ✓ in place when the inline flow publishes it.
  const [personaPublished, setPersonaPublished] = React.useState(
    info.persona !== null && info.persona.publishedSeq !== null && !info.persona.publishedRemoved,
  );
  const gateNeeded = !info.characterPublic || !personaPublished;
  const [step, setStep] = React.useState<Step>(
    mode === "manage" ? "manage" : gateNeeded ? "gate" : "confirm",
  );

  // Publish inputs live at this level so the gate → confirm transition and an
  // in-modal error never lose them.
  const [title, setTitle] = React.useState(chatTitle.trim());
  const [description, setDescription] = React.useState("");
  const [anonymous, setAnonymous] = React.useState(false);
  const [done, setDone] = React.useState<ChatPublished | null>(null);
  const [copied, setCopied] = React.useState(false);

  // Manage inputs (prefilled from the live publication).
  const [editTitle, setEditTitle] = React.useState(info.published?.title ?? "");
  const [editDescription, setEditDescription] = React.useState(info.published?.description ?? "");
  const [manageBusy, setManageBusy] = React.useState(false);
  const [manageError, setManageError] = React.useState<string | null>(null);
  const [manageSaved, setManageSaved] = React.useState(false);

  const personaName = info.persona?.name ?? "your persona";

  // ── Persona gate (wireframe §01 "step 1 of 2") ──────────────────────────────
  const gate = (
    <Modal
      open={step === "gate"}
      onClose={onClose}
      title="Publish this chat"
      className="sm:max-w-md"
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          A chat can only be published once its pieces are public. Two quick checks:
        </p>

        <div
          className={
            info.characterPublic
              ? "flex items-center gap-3 rounded-lg border bg-muted/30 px-3 py-2.5"
              : "flex items-center gap-3 rounded-lg border border-foreground/30 bg-muted/50 px-3 py-2.5"
          }
        >
          <span aria-hidden className="text-sm">{info.characterPublic ? "✓" : "!"}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">
              {info.characterPublic ? "Character is public" : "Character isn't public"}
            </p>
            <p className="text-xs text-muted-foreground">
              {info.characterPublic
                ? `${info.characterName} · in the public catalog`
                : `${info.characterName} isn't in the public catalog, so this chat can't be published yet.`}
            </p>
          </div>
        </div>

        <div
          className={
            personaPublished
              ? "flex items-center gap-3 rounded-lg border bg-muted/30 px-3 py-2.5"
              : "flex items-center gap-3 rounded-lg border border-foreground/30 bg-muted/50 px-3 py-2.5"
          }
        >
          <span aria-hidden className="text-sm">{personaPublished ? "✓" : "!"}</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">
              {personaPublished ? "Persona is published" : "Persona isn't published"}
            </p>
            <p className="text-xs text-muted-foreground">
              {info.persona === null
                ? "Pick a persona in the chat header first — the story shows who you spoke as."
                : info.persona.publishedRemoved
                  ? `${personaName}'s public page was removed — switch to another persona to publish.`
                  : personaPublished
                    ? `${personaName} has a public page`
                    : `${personaName} is still private`}
            </p>
          </div>
          {info.persona !== null && !personaPublished && !info.persona.publishedRemoved ? (
            <Button type="button" size="sm" onClick={() => setStep("personaFlow")}>
              Publish it
            </Button>
          ) : null}
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!info.characterPublic || !personaPublished}
            onClick={() => setStep("confirm")}
          >
            Continue →
          </Button>
        </div>
      </div>
    </Modal>
  );

  // ── The inline persona publish (layered over the gate, wireframe §01) ──────
  const personaFlow =
    info.persona !== null ? (
      <PersonaPublishFlow
        persona={{
          id: info.persona.id,
          name: info.persona.name,
          description: info.persona.description,
          avatarPath: info.persona.avatarPath,
        }}
        publisher={info.publisher}
        nextSeq={1}
        active={step === "personaFlow"}
        onClose={() => setStep("gate")}
        onPublished={() => {
          // Back to the gate with the check flipped ✓ — never a dead-end.
          setPersonaPublished(true);
          setStep("gate");
        }}
      />
    ) : null;

  // ── Confirm (the IrreversibilityModal instance) ─────────────────────────────
  const publishPreview = (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label htmlFor="publish-title" className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Title
        </label>
        <Input
          id="publish-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={CHAT_TITLE_MAX}
          placeholder="Name your story"
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="publish-description" className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Description <span className="normal-case text-muted-foreground/60">(optional)</span>
        </label>
        <Textarea
          id="publish-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={CHAT_DESCRIPTION_MAX}
          rows={2}
          placeholder="A line about where this one goes…"
        />
        <p className="text-[11px] text-muted-foreground/70">
          ✎ Title &amp; description stay editable after publishing — the transcript does not.
        </p>
      </div>

      <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
        <p className="text-xs text-muted-foreground">
          Full visible transcript · {info.visibleMessageCount}{" "}
          {info.visibleMessageCount === 1 ? "message" : "messages"}, including yours. Hidden
          messages and unpicked swipes stay private.
        </p>
        <p className="text-xs text-muted-foreground">
          {anonymous ? (
            <>
              Shown as <span className="font-semibold text-foreground">Anonymous</span> · persona{" "}
              <span className="font-medium">{personaName}</span> appears as an{" "}
              <span className="font-medium">unlinked snapshot</span> — its name and avatar show, but
              nothing links back to you.
            </>
          ) : (
            <>
              Published by{" "}
              <span className="font-medium text-foreground">
                {info.publisher.name}
                {info.publisher.handle ? ` · @${info.publisher.handle}` : ""}
              </span>{" "}
              as <span className="font-medium">{personaName}</span> (linked persona chip).
            </>
          )}
        </p>
        {anonymous ? (
          // The §11-decided disclosure. Its promise must match /terms §5
          // ("Anonymous means anonymous to the public, not to Char") — 3c wrote
          // that paragraph, this copy is its inline echo.
          <p className="rounded-md border border-border bg-background px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
            <span className="font-semibold text-foreground">
              Anonymous hides your identity from the public — not from moderation.
            </span>{" "}
            The story stays linked to your account on our side, is screened and moderated like any
            attributed post, and we can identify the publisher when moderating or when the law
            requires it.
          </p>
        ) : null}
      </div>
    </div>
  );

  const confirm = (
    <IrreversibilityModal
      open={step === "confirm"}
      onClose={onClose}
      title={anonymous ? "Publish this chat — anonymously" : "Publish this chat — permanently"}
      preview={publishPreview}
      consequences={[
        { icon: "✕", tone: "danger", text: <>Can <strong>never</strong> be made private again.</> },
        {
          icon: "✕",
          tone: "danger",
          text: anonymous
            ? "Deleting later leaves a permanent tombstone (kept anonymous)."
            : "Deleting later leaves a permanent, attributed tombstone.",
        },
        { icon: "◱", text: "Anyone — including logged-out visitors — can read and react to it." },
      ]}
      agreeLabel="I understand publishing is permanent."
      confirmLabel="Publish"
      options={
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={anonymous}
            onChange={(e) => setAnonymous(e.target.checked)}
            className="h-4 w-4 accent-primary"
          />
          Publish anonymously
        </label>
      }
      onConfirm={async () => {
        if (!title.trim()) throw new Error("Give your story a title first.");
        const res = await apiSend(
          "POST",
          "/api/community/chats",
          { chatId: info.chatId, title: title.trim(), description: description.trim(), anonymous },
          ChatPublishedSchema,
        );
        setDone(res);
        setCopied(false);
        setStep("done");
        router.refresh();
      }}
    />
  );

  // ── Success ─────────────────────────────────────────────────────────────────
  const doneModal = (
    <Modal
      open={step === "done" && done !== null}
      onClose={onClose}
      title="Your story is live"
      className="sm:max-w-md"
    >
      {done ? (
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Anyone with the link can read it{anonymous ? " — you're not named" : ""}.
          </p>
          <p className="rounded-lg border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
            {done.url}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(new URL(done.url, window.location.origin).href);
                  setCopied(true);
                } catch {
                  // Clipboard denied — the URL is visible above to copy by hand.
                }
              }}
            >
              {copied ? "Copied ✓" : "Copy link"}
            </Button>
            <Link href={done.url}>
              <Button type="button">View story</Button>
            </Link>
          </div>
        </div>
      ) : null}
    </Modal>
  );

  // ── Manage (wireframe §04): edit title/description, delete → tombstone ─────
  // Captured into a const so the async closures below keep the narrowing
  // (no non-null assertions past `noUncheckedIndexedAccess`'s spirit).
  const published = info.published;
  const manage = published ? (
    <Modal
      open={step === "manage"}
      onClose={onClose}
      title="Manage published story"
      className="sm:max-w-md"
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="manage-title" className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Title · editable
          </label>
          <Input
            id="manage-title"
            value={editTitle}
            onChange={(e) => setEditTitle(e.target.value)}
            maxLength={CHAT_TITLE_MAX}
            disabled={manageBusy}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="manage-description" className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            Description · editable
          </label>
          <Textarea
            id="manage-description"
            value={editDescription}
            onChange={(e) => setEditDescription(e.target.value)}
            maxLength={CHAT_DESCRIPTION_MAX}
            rows={3}
            disabled={manageBusy}
          />
        </div>
        <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          🔒 The <strong>transcript is frozen</strong> — it can&rsquo;t be edited or added to. Only
          the title &amp; description above change.
        </p>
        {manageError ? (
          <p role="alert" className="text-sm text-destructive">
            {manageError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className="mr-auto text-destructive"
            disabled={manageBusy}
            onClick={() => setStep("deleteConfirm")}
          >
            Delete story…
          </Button>
          <Button type="button" variant="ghost" onClick={onClose} disabled={manageBusy}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={manageBusy || !editTitle.trim()}
            onClick={async () => {
              setManageBusy(true);
              setManageError(null);
              try {
                await apiSend("PATCH", `/api/community/chats/${encodeURIComponent(published.publicId)}`, {
                  title: editTitle.trim(),
                  description: editDescription.trim(),
                });
                setManageSaved(true);
                router.refresh();
              } catch (err) {
                setManageError(err instanceof ApiError ? err.message : "Saving failed. Try again.");
              } finally {
                setManageBusy(false);
              }
            }}
          >
            {manageBusy ? "Saving…" : manageSaved ? "Saved ✓" : "Save"}
          </Button>
        </div>
      </div>
    </Modal>
  ) : null;

  const deleteConfirm = published ? (
    <IrreversibilityModal
      open={step === "deleteConfirm"}
      onClose={() => setStep("manage")}
      title="Delete this published story?"
      previewLabel="What remains"
      preview={
        <div className="flex flex-col items-center gap-2.5 rounded-lg border bg-muted/30 p-4 text-center">
          <span
            aria-hidden
            className="flex h-10 w-10 items-center justify-center rounded-lg border-[1.5px] border-dashed border-border text-lg text-muted-foreground/60"
          >
            ⌀
          </span>
          <p className="text-sm font-semibold text-muted-foreground">
            This story was deleted by its author
          </p>
          <p className="text-xs text-muted-foreground/70">
            {published.anonymous
              ? "The record stays anonymous — you're still not named."
              : `Attributed to ${info.publisher.name}${info.publisher.handle ? ` · @${info.publisher.handle}` : ""}.`}
          </p>
        </div>
      }
      consequences={[
        { icon: "✕", tone: "danger", text: <>The transcript is <strong>gone for good</strong> — readers lose access.</> },
        { icon: "◱", text: "A permanent record stays at the same link, so nothing that pointed here breaks." },
      ]}
      agreeLabel="I understand the record stays."
      confirmLabel="Delete story"
      busyLabel="Deleting…"
      onConfirm={async () => {
        await apiSend("DELETE", `/api/community/chats/${encodeURIComponent(published.publicId)}`);
        router.refresh();
        onClose();
      }}
    />
  ) : null;

  return (
    <>
      {gate}
      {personaFlow}
      {confirm}
      {doneModal}
      {manage}
      {deleteConfirm}
    </>
  );
}
