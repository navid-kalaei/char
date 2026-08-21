"use client";

// The persona publish FLOW — confirm (IrreversibilityModal) → §10.2 avatar
// gate → inline generation — extracted from the personas-page section (3a) so
// slice 4a's chat-publish persona gate can layer the SAME flow over its modal
// (one component, N mounts). The caller owns the trigger and the success
// treatment: the personas page shows its link card, the chat gate just flips
// its check ✓ and returns to the chat publish step.

import * as React from "react";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { PersonaPublishedSchema, type PersonaPublished } from "@/lib/community/validators";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import { PersonaAvatarModal } from "@/components/images/avatar-generation-modal";
import { communityPersonaPublishApi } from "@/lib/api-urls";

/** What the flow needs to know about the persona being published. */
export interface PersonaPublishTarget {
  /** The internal persona id — still what the avatar-gate sub-flow addresses. */
  id: string;
  /** The persona's humane SHORT ref: what the publish door names it by (§10 A2,
   *  and the body field since publishing is a POST to the collection). */
  ref: string;
  name: string;
  description: string;
  avatarPath: string | null;
}

export interface PersonaPublishFlowProps {
  persona: PersonaPublishTarget;
  /** The signed-in identity the publish will be attributed to. */
  publisher: { name: string; handle: string | null };
  /** 1 = first publish; >1 = republish as that version. */
  nextSeq: number;
  /** Mounting with `active` starts at the confirm step with fresh state. */
  active: boolean;
  /** The user backed out (any step) without publishing. */
  onClose: () => void;
  onPublished: (res: PersonaPublished) => void;
}

export function PersonaPublishFlow(props: PersonaPublishFlowProps) {
  // Mount-per-activation (the IrreversibilityModal pattern): state is fresh
  // every time the flow opens.
  if (!props.active) return null;
  return <Flow {...props} />;
}

type Step = "confirm" | "avatarGate" | "generate";

function Flow({ persona, publisher, nextSeq, onClose, onPublished }: PersonaPublishFlowProps) {
  const router = useRouter();
  const [step, setStep] = React.useState<Step>("confirm");
  const [gateBusy, setGateBusy] = React.useState(false);
  const [gateError, setGateError] = React.useState<string | null>(null);
  const isRepublish = nextSeq > 1;

  const publish = React.useCallback(
    async (avatarless: boolean) => {
      const res = await apiSend(
        "POST",
        communityPersonaPublishApi,
        { personaRef: persona.ref, avatarless },
        PersonaPublishedSchema,
      );
      router.refresh();
      onPublished(res);
    },
    [persona.ref, router, onPublished],
  );

  const preview = (
    <>
      {/* The card is EXACTLY what goes public: avatar, name, description, on the
          page plane rather than the modal's, so it reads as a cut-out of the
          public page (§01). */}
      <div className="flex items-start gap-3 rounded-md border border-border bg-background p-3">
        <Avatar className="size-[46px] shrink-0">
          {persona.avatarPath ? <AvatarImage src={persona.avatarPath} alt="" /> : null}
          <AvatarFallback className="text-sm font-semibold">
            {(persona.name || "?").slice(0, 2).toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold">{persona.name}</p>
          <p className="mt-1 line-clamp-3 text-[11.5px] leading-relaxed text-muted-foreground">
            {persona.description || <span className="italic">No description.</span>}
          </p>
        </div>
      </div>
      {/* Attribution rides BELOW the card, not inside it: it is not part of what
          goes on the page, it is who the page will say published it. */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[10.5px] text-muted-foreground/70">published as</span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border py-0.5 pl-1 pr-2.5">
          <Avatar className="size-4 shrink-0">
            {/* DESIGN-DEVIATION: §01 draws the publisher's photo here. The
                profile avatar is a provenance-verified read (attributionUsers)
                and this flow's other mount is the CHAT ROOM, whose server render
                is the app's hottest path — a query per room paint to fill a
                16px circle inside a modal that usually never opens isn't worth
                it. Initials, which is what a handle-less publisher gets anyway. */}
            <AvatarFallback className="text-[8px] font-semibold">
              {(publisher.name || "?").slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <span className="text-[10.5px] text-foreground/85">
            {publisher.name}
            {publisher.handle ? ` · @${publisher.handle}` : ""}
          </span>
        </span>
      </div>
    </>
  );

  return (
    <>
      <IrreversibilityModal
        open={step === "confirm"}
        onClose={onClose}
        title={isRepublish ? "Publish an update — permanently" : "Publish this persona — permanently"}
        preview={preview}
        consequences={[
          { icon: "✕", tone: "danger", text: <>Can <strong>never</strong> be made private again.</> },
          { icon: "✕", tone: "danger", text: "Deleting later leaves a permanent, attributed tombstone." },
          { icon: "◱", text: "Anyone can view it and copy it into their own personas." },
          {
            icon: "⎘",
            text: (
              <>
                {/* Explicit {" — "}: JSX was eating the space after </strong>,
                    so this read "version 1— future edits". */}
                This becomes <strong>version {nextSeq}</strong>{" — "}future edits publish as new
                versions; every version stays frozen &amp; public.
              </>
            ),
          },
        ]}
        // DESIGN-DEVIATION: §01's footer draws a "publish anonymously" switch in
        // the options slot. A published persona has no anonymity: unlike a chat,
        // `published_persona` carries no `anonymous` column, and the whole point
        // of the page is that someone can copy it and see whose it is. Adding
        // the toggle would mean inventing a feature, so the slot stays empty.
        agreeLabel="I understand publishing is permanent."
        confirmLabel={isRepublish ? `Publish v${nextSeq}` : "Publish persona"}
        onConfirm={async () => {
          try {
            await publish(false);
          } catch (err) {
            // The §10.2 gate is a fork in the flow, not an error to display.
            if (err instanceof ApiError && err.code === "avatar_not_generated") {
              setGateError(null);
              setStep("avatarGate");
              return;
            }
            throw err; // screen refusal / outage — shown in place, inputs kept
          }
        }}
      />

      {/* §10.2 avatar gate — two ways forward, never a dead end. */}
      <Modal
        open={step === "avatarGate"}
        onClose={onClose}
        title="This avatar can't go public"
        className="sm:max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Public avatars must be generated on Char — uploaded images can&rsquo;t be published.
            Generate an avatar for <span className="font-medium text-foreground">{persona.name}</span>,
            or publish without one (the page shows a neutral avatar).
          </p>
          {gateError ? (
            <p role="alert" className="text-sm text-destructive">
              {gateError}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose} disabled={gateBusy}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={gateBusy}
              onClick={async () => {
                setGateBusy(true);
                setGateError(null);
                try {
                  await publish(true);
                } catch (err) {
                  setGateError(err instanceof Error ? err.message : "Publishing failed. Try again.");
                } finally {
                  setGateBusy(false);
                }
              }}
            >
              {gateBusy ? "Publishing…" : "Publish without avatar"}
            </Button>
            <Button type="button" onClick={() => setStep("generate")} disabled={gateBusy}>
              Generate an avatar
            </Button>
          </div>
        </div>
      </Modal>

      <PersonaAvatarModal
        open={step === "generate"}
        // The modal calls onApply THEN onClose on success, so a successful
        // apply has already moved us to "confirm" by the time this runs — a
        // plain setStep("avatarGate") here would clobber it back to the gate.
        // Only a real cancel (no apply) returns to the gate.
        onClose={() => setStep((prev) => (prev === "confirm" ? prev : "avatarGate"))}
        personaId={persona.id}
        personaRef={persona.ref}
        name={persona.name}
        description={persona.description}
        reason="Publishing needs a generated avatar."
        onApplied={() => {
          // Applied to the persona (the §10.3 byte copy) — back to the confirm
          // step, whose preview now shows the new avatar. The user re-confirms;
          // the gate will pass.
          router.refresh();
          setStep("confirm");
        }}
      />
    </>
  );
}
