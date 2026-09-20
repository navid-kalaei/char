"use client";

// Chat publishing (community slice 4a, chat-publishing wireframe §01/§04):
// the publish flow from the chat header ⋯, the anonymous toggle in the shared
// IrreversibilityModal's footer `options` slot, and the owner-side manage/
// delete modals. The server re-derives every gate — everything here is UX.
//
// ONE modal, one button (2026-09-18). There are no prerequisites the user has
// to go publish elsewhere first: a persona is optional (the story freezes a
// speaker label; a published persona is linked when attributed), and a
// still-private character is published IN THE SAME REQUEST — listed as a
// consequence line with its own studio opt-in, never as a second
// irreversibility modal. The only extra step is a real gate the server can
// refuse on: the character needs a generated avatar (§10.2) or fails remix
// distinctness (H2). That opens the shared character flow AT THE GATE (it
// generates, publishes the character itself, and returns here with the row
// flipped ✓), so the user never sees two "permanently" confirmations for one
// intent. A chat that cannot be published at all (older snapshot, deleted
// character) never gets this far: the ⋯ row is disabled with the reason.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { StoredRole } from "@/lib/inference/message-roles";
import { ApiError, apiSend } from "@/lib/api-client";
import {
  ChatPublishedSchema,
  ChatPublishCharacterFailureSchema,
  CHAT_TITLE_MAX,
  CHAT_DESCRIPTION_MAX,
  type ChatPublished,
} from "@/lib/community/validators";
import { ANONYMOUS_SPEAKER } from "@/lib/prompts/speaker-names";
import { Button, buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import {
  CharacterPublishFlow,
  type CharacterPublishFlowProps,
  type CharacterPublishTarget,
} from "@/components/community/character-publish-flow";
import { SharePanel } from "@/components/community/share-sheet";
import type { EntityViewProps } from "@/lib/community/analytics";
import { ogImageUrl } from "@/lib/community/urls";
import { COMMUNITY_CHATS_API, communityChatApi } from "@/lib/api-urls";
import { cn } from "@/lib/utils";

/** Server-derived publish state, computed in chat-room.tsx (RSC) and refreshed
 *  by router.refresh() — no client effects re-derive any of it. */
export interface ChatPublishInfo {
  chatId: string;
  characterName: string;
  /** Card art — the mini transcript preview (§01) shows who is speaking. */
  characterAvatar: string;
  /** The first visible turns, exactly as they'd freeze (§01's preview card). */
  previewMessages: Array<{ role: StoredRole; content: string }>;
  /** Messages that would freeze (visible only — hidden excluded). */
  visibleMessageCount: number;
  /** The label an ATTRIBUTED story freezes for the user's turns — persona
   *  name, else account first name (the room's own `resolveUserName`). The
   *  anonymous no-persona case swaps in `ANONYMOUS_SPEAKER` here, live with
   *  the toggle; the server derives the same answer. */
  speakerName: string;
  /** B1: the chat's pinned card is live in the public catalog. */
  characterPublic: boolean;
  /** When it isn't: how that gate can be resolved from here — the character
   *  publish flow's props (the chat is pinned to the lineage's current card, so
   *  publishing it is what unlocks this chat), or the plain reason it can't be
   *  (an older snapshot, a deleted character). Null when already public. */
  characterPublish:
    | {
        kind: "flow";
        ref: string;
        nextSeq: number;
        allowImageGeneration: boolean;
        target: Omit<CharacterPublishTarget, "ref">;
      }
    | { kind: "blocked"; reason: string }
    | null;
  /** The ACTIVE persona — names the user's turns and, when it has a live
   *  public page, is pinned + linked on an attributed story. Null = none
   *  selected, which is fine: the story then speaks as `speakerName`. */
  persona: {
    /** The persona's humane SHORT ref — §10 A2's one id, and what the publish
     *  door names it by. */
    ref: string;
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

type Step =
  | null
  | "characterFlow"
  | "confirm"
  | "done"
  | "manage"
  | "deleteConfirm";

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
  const characterDoor = info.characterPublish;
  // Flips ✓ when the gate sub-flow publishes the character on our behalf; the
  // confirm then re-posts the chat alone.
  const [characterPublished, setCharacterPublished] = React.useState(info.characterPublic);
  // The one thing that can keep the CTA dark: a character that cannot be
  // published from here at all. (The ⋯ row is already disabled for it; this is
  // the belt for a modal opened before the room refreshed.)
  const blocked = !characterPublished && characterDoor?.kind === "blocked";
  // Publish the character in the same request (the consequence line + opt-in).
  const willPublishCharacter = !characterPublished && characterDoor?.kind === "flow";
  const [step, setStep] = React.useState<Step>(mode === "manage" ? "manage" : "confirm");
  // The gate the server sent us to, when it refused the character half.
  const [characterEntry, setCharacterEntry] = React.useState<CharacterPublishFlowProps["entry"]>();
  // The studio opt-in rides the character publish (its own consent checkbox,
  // same default rule as the character flow: first publish pre-checked, a
  // republish keeps the catalog's current value).
  const [allowGen, setAllowGen] = React.useState(
    characterDoor?.kind === "flow" && characterDoor.nextSeq > 1
      ? characterDoor.allowImageGeneration
      : true,
  );

  // Publish inputs live at this level so the gate → confirm transition and an
  // in-modal error never lose them.
  const [title, setTitle] = React.useState(chatTitle.trim());
  const [description, setDescription] = React.useState("");
  const [anonymous, setAnonymous] = React.useState(false);
  const [done, setDone] = React.useState<ChatPublished | null>(null);

  // Manage inputs (prefilled from the live publication).
  const [editTitle, setEditTitle] = React.useState(info.published?.title ?? "");
  const [editDescription, setEditDescription] = React.useState(info.published?.description ?? "");
  const [manageBusy, setManageBusy] = React.useState(false);
  const [manageError, setManageError] = React.useState<string | null>(null);
  const [manageSaved, setManageSaved] = React.useState(false);

  // The speaker label as the story will freeze it: the persona (or account
  // first name) when attributed; the generic label when anonymous with no
  // persona — the account name is exactly what anonymity hides.
  const speakerName = anonymous && info.persona === null ? ANONYMOUS_SPEAKER : info.speakerName;
  // The chip links to the persona page only when the persona has a LIVE
  // public page and the story is attributed; otherwise it's a plain snapshot.
  const personaLinked =
    !anonymous &&
    info.persona !== null &&
    info.persona.publishedSeq !== null &&
    !info.persona.publishedRemoved;

  // ── The character gate sub-flow (only when the server refused the character
  // half on a resolvable gate — avatar / distinctness). It opens AT the gate,
  // publishes the character itself, and returns here with the row flipped ✓.
  const characterFlow =
    characterDoor?.kind === "flow" && characterEntry ? (
      <CharacterPublishFlow
        active={step === "characterFlow"}
        entry={characterEntry}
        character={{ ...characterDoor.target, ref: characterDoor.ref }}
        publisher={info.publisher}
        nextSeq={characterDoor.nextSeq}
        allowImageGeneration={allowGen}
        onClose={() => setStep("confirm")}
        onPublished={() => {
          // Back to the confirm with the check flipped ✓ — never a dead-end.
          setCharacterPublished(true);
          setStep("confirm");
        }}
      />
    ) : null;

  // The status row above the fields: only when something about the character
  // is worth saying — it's blocked, or it just went public from the gate flow.
  const characterRow = blocked && characterDoor?.kind === "blocked" ? (
    <GateRow ok={false} title="This chat can't be published yet" detail={characterDoor.reason} />
  ) : characterPublished && !info.characterPublic ? (
    <GateRow ok title="Character is public" detail={`${info.characterName} · published`} />
  ) : null;

  // ── Confirm (the IrreversibilityModal instance) ─────────────────────────────
  // §01: the editable fields, then a "What becomes visible" card showing the
  // REAL first turns, the frozen length, and the speaker as it will appear —
  // linked when attributed + published, a grayed unlinked snapshot otherwise.
  const personaChip = (
    <span
      className={
        personaLinked
          ? "inline-flex items-center gap-1.5 rounded-full border border-border py-[3px] pl-1 pr-2.5"
          : "inline-flex items-center gap-1.5 rounded-full border border-dashed border-border bg-secondary/40 py-[3px] pl-1 pr-2.5"
      }
    >
      <PreviewAvatar
        src={info.persona?.avatarPath ?? null}
        name={speakerName}
        className={personaLinked ? "size-4" : "size-4 grayscale-[0.5]"}
      />
      <span
        className={
          personaLinked
            ? "text-[10.5px] text-primary underline decoration-primary/40 underline-offset-2"
            : "text-[10.5px] text-muted-foreground"
        }
      >
        {speakerName}
      </span>
    </span>
  );

  const publishPreview = (
    <div className="space-y-3.5">
      {characterRow}
      <div className="space-y-1.5">
        <label htmlFor="publish-title" className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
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
        <label htmlFor="publish-description" className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
          Description
          <span className="rounded border border-border px-1.5 py-px text-[9.5px] font-normal normal-case tracking-normal">
            optional
          </span>
        </label>
        <Textarea
          id="publish-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={CHAT_DESCRIPTION_MAX}
          rows={2}
          placeholder="A line about where this one goes…"
        />
        <p className="text-[10.5px] text-muted-foreground/70">
          ✎ Title & description stay editable after publishing — the transcript does not.
        </p>
      </div>

      <div className="space-y-2">
        <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
          What becomes visible
        </p>
        <div className="space-y-2.5 rounded-md border bg-background p-3">
          {info.previewMessages.length > 0 ? (
            <div className="space-y-1.5">
              {info.previewMessages.map((m, i) =>
                m.role === "user" ? (
                  <div key={i} className="flex flex-row-reverse items-start gap-1.5">
                    <PreviewAvatar
                      src={info.persona?.avatarPath ?? null}
                      name={speakerName}
                      className="size-[22px]"
                    />
                    <span className="max-w-[70%] rounded-md rounded-br-3 bg-chat-user-bg px-2.5 py-1.5 text-[11px] leading-snug text-chat-user-fg">
                      {m.content}
                    </span>
                  </div>
                ) : (
                  <div key={i} className="flex items-start gap-1.5">
                    <PreviewAvatar
                      src={info.characterAvatar}
                      name={info.characterName}
                      className="size-[22px]"
                    />
                    <span className="min-w-0 flex-1 text-[11px] italic leading-relaxed text-chat-body">
                      {m.content}
                    </span>
                  </div>
                ),
              )}
            </div>
          ) : null}
          <p className="border-t pt-2 text-[10.5px] text-muted-foreground">
            {`Full transcript (${info.visibleMessageCount} ${
              info.visibleMessageCount === 1 ? "msg" : "msgs"
            }, incl. your messages) — hidden messages and unpicked swipes stay private.`}
          </p>
          {anonymous ? (
            <div className="flex items-center gap-2">
              <span className="text-[10.5px] text-muted-foreground">shown as</span>
              <span className="inline-flex items-center gap-2 rounded-9 border border-border bg-secondary/40 py-1 pl-1.5 pr-2.5">
                <span
                  aria-hidden
                  className="flex size-6 items-center justify-center rounded-full border border-dashed border-border bg-secondary text-[13px] text-muted-foreground"
                >
                  ?
                </span>
                <span className="text-xs font-semibold text-muted-foreground">Anonymous</span>
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10.5px] text-muted-foreground">published by</span>
              <span className="text-[11px] font-medium text-foreground">
                {`${info.publisher.name}${info.publisher.handle ? ` · @${info.publisher.handle}` : ""}`}
              </span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10.5px] text-muted-foreground">you appear as</span>
            {personaChip}
            <span className="text-[9.5px] text-muted-foreground/70">
              {personaLinked ? "↳ linked to your persona page" : "↳ not linked"}
            </span>
          </div>
        </div>
        {anonymous ? (
          <>
            {/* Short and literal, the owner's ask: what anonymous protects
                and what it does NOT. */}
            <p className="flex items-start gap-2.5 rounded-9 border border-border bg-secondary/40 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
              <span
                aria-hidden
                className="flex size-[18px] shrink-0 items-center justify-center rounded-5 border border-border text-[11px]"
              >
                i
              </span>
              <span>
                <strong className="font-medium text-foreground">
                  Anonymous hides your name and @handle as the publisher.
                </strong>{" "}
                It does not change the messages: everything you wrote is published as-is and may
                reveal who you are.
              </span>
            </p>
            {/* The §11-decided disclosure. Its promise must match /terms §5
                ("Anonymous means anonymous to the public, not to Char") — 3c wrote
                that paragraph, this copy is its inline echo. */}
            <p className="rounded-md border border-border bg-background px-2.5 py-2 text-[11px] leading-relaxed text-muted-foreground">
              <span className="font-semibold text-foreground">
                Anonymous hides your identity from the public — not from moderation.
              </span>{" "}
              The story stays linked to your account on our side, is screened and moderated like any
              attributed post, and we can identify the publisher when moderating or when the law
              requires it.
            </p>
          </>
        ) : null}
      </div>

      {willPublishCharacter && characterDoor?.kind === "flow" ? (
        // The second thing this ONE decision publishes — said in the body with
        // its own opt-in (the character flow's consent checkbox), and again in
        // the consequences list. Not a door to another modal.
        <div className="space-y-2.5 rounded-md border border-warning/35 bg-warning/8 p-3">
          <div className="flex items-center gap-2.5">
            <PreviewAvatar src={info.characterAvatar} name={info.characterName} className="size-7" />
            <div className="min-w-0 flex-1">
              <p className="text-[12.5px] font-semibold">{info.characterName} goes public too</p>
              <p className="text-[10.5px] text-muted-foreground">
                Stories live on their character’s public page, so publishing this chat publishes{" "}
                {info.characterName} — permanently, remixable by anyone, with a public page of its own.
              </p>
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <input
              type="checkbox"
              checked={allowGen}
              onChange={(e) => setAllowGen(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
            />
            <span>
              <span className="font-medium text-foreground">
                Let anyone generate images of {info.characterName} in the Studio.
              </span>{" "}
              Reversible: publish the character again to turn it off.
            </span>
          </label>
        </div>
      ) : null}
    </div>
  );

  const confirm = (
    <IrreversibilityModal
      open={step === "confirm"}
      onClose={onClose}
      title={anonymous ? "Publish this chat — anonymously" : "Publish this chat — permanently"}
      preview={publishPreview}
      previewLabel={null}
      consequences={[
        { icon: "✕", tone: "danger", text: <>Can <strong>never</strong> be made private again.</> },
        ...(willPublishCharacter
          ? [
              {
                icon: "✕",
                tone: "danger" as const,
                text: (
                  <>
                    Also makes <strong>{info.characterName}</strong> public — permanent, and anyone
                    can remix it.
                  </>
                ),
              },
            ]
          : []),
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
      confirmLabel={willPublishCharacter ? "Publish both" : "Publish"}
      confirmDisabled={blocked}
      options={
        // §01 draws the anonymous option as a switch, and its label goes from
        // muted to foreground when it's on — the state has to read at a glance
        // from the footer, since it retitles the whole modal.
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[11.5px] text-muted-foreground has-checked:font-medium has-checked:text-foreground">
          <input
            type="checkbox"
            checked={anonymous}
            onChange={(e) => setAnonymous(e.target.checked)}
            className="peer sr-only"
          />
          <span
            aria-hidden
            className="relative h-[18px] w-8 shrink-0 rounded-full bg-secondary transition-colors before:absolute before:left-0.5 before:top-0.5 before:size-3.5 before:rounded-full before:bg-muted-foreground before:transition-all before:content-[''] peer-checked:bg-primary peer-checked:before:left-4 peer-checked:before:bg-primary-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring"
          />
          {anonymous ? "anonymous" : "publish anonymously"}
        </label>
      }
      onConfirm={async () => {
        if (!title.trim()) throw new Error("Give your story a title first.");
        let res: ChatPublished;
        try {
          res = await apiSend(
            "POST",
            COMMUNITY_CHATS_API,
            {
              chatId: info.chatId,
              title: title.trim(),
              description: description.trim(),
              anonymous,
              ...(willPublishCharacter ? { publishCharacter: { allowImageGeneration: allowGen } } : {}),
            },
            ChatPublishedSchema,
          );
        } catch (err) {
          // The character half refused on a gate the user can RESOLVE: open the
          // shared flow at that gate (a fork in the flow, not an error). The
          // body is safeParsed, never trusted by shape (rule 4). Anything else
          // — screen refusal, outage — is shown in place by the modal.
          if (err instanceof ApiError && err.code === "character_publish_failed") {
            const parsed = ChatPublishCharacterFailureSchema.safeParse(err.body);
            if (parsed.success && parsed.data.inner === "avatar_not_generated") {
              setCharacterEntry({ step: "avatarGate" });
              setStep("characterFlow");
              return;
            }
            if (parsed.success && parsed.data.inner === "remix_not_distinct" && parsed.data.distinctness) {
              setCharacterEntry({ step: "distinctness", hit: parsed.data.distinctness });
              setStep("characterFlow");
              return;
            }
          }
          throw err;
        }
        setDone(res);
        setStep("done");
        router.refresh();
      }}
    />
  );

  // ── Success ─────────────────────────────────────────────────────────────────
  // Publishing IS the share intent — so the success step is the share sheet,
  // not a bare path in a mono box. It used to print `done.url` raw, which is a
  // site-relative path (`/s/<id>/<slug>`): a link that reads half-built and
  // can't be pasted anywhere. `SharePanel` is the SAME component the story's
  // own page mounts (rule 3, one declaration), so it shows the absolute URL,
  // previews the exact OG card that will unfurl, and carries the five
  // destinations — and `entity_shared` aggregates on the same §9 key a later
  // share from the public page does.
  const doneEntity: EntityViewProps | null = done
    ? {
        entity_kind: "chat",
        entity_id: done.publicId,
        entity_name: title.trim() || chatTitle,
        // Anonymity is the whole point of the toggle: it must not leak into an
        // analytics property either.
        creator_handle: anonymous ? null : info.publisher.handle,
      }
    : null;

  const doneModal = (
    <Modal
      open={step === "done" && done !== null}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex size-6.5 shrink-0 items-center justify-center rounded-7 bg-success/20 text-[13px] text-success"
          >
            ✓
          </span>
          Your story is live
        </span>
      }
      className="sm:max-w-md"
      footer={
        done ? (
          <Link
            href={done.url}
            onClick={onClose}
            className={cn(buttonVariants(), "w-full sm:w-auto")}
          >
            View story
          </Link>
        ) : null
      }
    >
      {done && doneEntity ? (
        // ph-no-capture: the OG card renders the character art and the link
        // slug carries the story title (replay masks text, never attributes).
        <div className="ph-no-capture space-y-3">
          <p aria-live="polite" className="text-sm text-muted-foreground">
            Anyone with the link can read it{anonymous ? " — you're not named" : ""}.
          </p>
          {/* Negative inset + hairline frame: the panel's rows are edge-to-edge
              by design, and Modal's body carries its own padding. */}
          <div className="-mx-1.5 overflow-hidden rounded-xl border">
            <SharePanel
              path={done.url}
              ogPath={ogImageUrl("s", done.publicId)}
              title={doneEntity.entity_name}
              entity={doneEntity}
            />
          </div>
        </div>
      ) : null}
    </Modal>
  );

  // ── Manage (wireframe §04): edit title/description, delete → tombstone ─────
  // Captured into a const so the async closures below keep the narrowing
  // (no non-null assertions past `noUncheckedIndexedAccess`'s spirit).
  const published = info.published;
  const manageFooter = published ? (
    <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:items-center sm:gap-3">
      <Button
        type="button"
        variant="outline"
        className="w-full border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto sm:w-auto"
        disabled={manageBusy}
        onClick={() => setStep("deleteConfirm")}
      >
        Delete story…
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={onClose}
        disabled={manageBusy}
        className="w-full sm:w-auto"
      >
        Cancel
      </Button>
      <Button
        type="button"
        className="w-full sm:w-auto"
        disabled={manageBusy || !editTitle.trim()}
        onClick={async () => {
              setManageBusy(true);
              setManageError(null);
              try {
                await apiSend("PATCH", communityChatApi(published.publicId), {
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
  ) : null;

  const manage = published ? (
    <Modal
      open={step === "manage"}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          Manage published story
          <span className="rounded border border-primary/35 bg-primary/15 px-1.5 py-0.5 text-[8.5px] font-semibold uppercase tracking-[0.04em] text-primary">
            Published
          </span>
        </span>
      }
      className="sm:max-w-md"
      footer={manageFooter}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="manage-title" className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
            Title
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
          <label htmlFor="manage-description" className="text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/70">
            Description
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
        <p className="flex items-start gap-2.5 rounded-9 border border-border bg-secondary/40 px-3 py-2.5 text-[10.5px] leading-relaxed text-muted-foreground">
          <span aria-hidden className="shrink-0">🔒</span>
          <span>
            The <strong className="font-medium text-foreground">transcript is frozen</strong> — it
            can’t be edited or added to. Only the title & description above change.
          </span>
        </p>
        {manageError ? (
          <p role="alert" className="text-sm text-destructive">
            {manageError}
          </p>
        ) : null}
      </div>
    </Modal>
  ) : null;

  const deleteConfirm = published ? (
    <IrreversibilityModal
      open={step === "deleteConfirm"}
      onClose={() => setStep("manage")}
      title="Delete this published story?"
      tone="destructive"
      previewLabel="What remains"
      preview={
        <div className="flex flex-col items-center gap-2.5 rounded-md border bg-background p-3.5 text-center">
          <span
            aria-hidden
            className="flex size-10 items-center justify-center rounded-md border-[1.5px] border-dashed border-border bg-secondary/40 text-lg text-muted-foreground/60"
          >
            ⌀
          </span>
          <p className="text-[12.5px] font-semibold text-muted-foreground">
            This story was deleted by its author
          </p>
          <p className="rounded-lg border border-border bg-secondary/60 px-2.5 py-1.5 text-[10.5px] text-foreground/85">
            {published.anonymous
              ? "The record stays anonymous — you're still not named."
              : `${info.publisher.name}${info.publisher.handle ? ` · @${info.publisher.handle}` : ""}`}
          </p>
          <p className="text-[9.5px] text-muted-foreground/70">forks & lineage keep their trail</p>
        </div>
      }
      consequences={[
        { icon: "✕", tone: "danger", text: <>The transcript is <strong>gone for good</strong> — readers lose access.</> },
        { icon: "◱", text: "A permanent record stays at the same link, so nothing that pointed here breaks." },
      ]}
      agreeLabel="I understand the record stays."
      confirmLabel="Delete story"
      cancelLabel="Keep it"
      busyLabel="Deleting…"
      onConfirm={async () => {
        await apiSend("DELETE", communityChatApi(published.publicId));
        router.refresh();
        onClose();
      }}
    />
  ) : null;

  return (
    <>
      {characterFlow}
      {confirm}
      {doneModal}
      {manage}
      {deleteConfirm}
    </>
  );
}

/** One check in the §01 gate: green ✓ when it's already public, amber ! (plus
 *  the action that fixes it) when it isn't. Amber, not red — nothing is wrong,
 *  a step is simply outstanding. */
function GateRow({
  ok,
  title,
  detail,
  action,
}: {
  ok: boolean;
  title: string;
  detail: string;
  action?: React.ReactNode;
}) {
  return (
    <div
      className={
        ok
          ? "flex items-center gap-3 rounded-md border border-success/40 bg-success/8 px-3 py-2.5"
          : "flex items-center gap-3 rounded-md border border-warning/35 bg-warning/8 px-3 py-2.5"
      }
    >
      <span
        aria-hidden
        className={
          ok
            ? "flex size-6 shrink-0 items-center justify-center rounded-7 bg-success/20 text-[13px] text-success"
            : "flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] border-warning/60 text-sm text-warning"
        }
      >
        {ok ? "✓" : "!"}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-semibold">{title}</p>
        <p className="text-[10.5px] text-muted-foreground">{detail}</p>
      </div>
      {action}
    </div>
  );
}

/** A round avatar for the preview card. Plain <img> over an initials layer that
 *  stays mounted underneath, so a 404 shows initials rather than a hole
 *  (the step-1.5 rule for every avatar in this pack). */
function PreviewAvatar({
  src,
  name,
  className,
}: {
  src: string | null;
  name: string;
  className: string;
}) {
  return (
    <span
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-secondary text-[9px] font-semibold text-muted-foreground ${className}`}
    >
      {name.slice(0, 1).toUpperCase()}
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
      ) : null}
    </span>
  );
}
