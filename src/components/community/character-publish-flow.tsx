"use client";

// The character publish FLOW (community slice 5a — architecture §3.1/§10.1/§10.2),
// built to the same shape as `persona-publish-flow.tsx`: confirm
// (IrreversibilityModal) → §10.2 avatar gate → inline generation. One component,
// N mounts — the library ⋯ menu mounts it today, and the editor / studio can
// mount the same thing later without re-implementing the gate.
//
// Two things are specific to characters and load-bearing:
//   • the REMIXABLE-FOREVER notice (decision 7) is a consequence line, not fine
//     print: "anyone can make their own version" is the thing a creator most
//     needs to have understood before the button, and it can never be walked back;
//   • the §10.2 gate has NO "publish without an avatar" escape (personas do).
//     §10.2 is explicit that an imported character MUST get a generated avatar
//     first, and a character page without a portrait is not a product. So the
//     gate offers exactly one way forward — generate or pick one, in place.

import * as React from "react";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { CharacterPublishedSchema, type CharacterPublished } from "@/lib/community/validators";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import { AvatarGenerationModal } from "@/components/images/avatar-generation-modal";

/** What the flow needs to know about the character being published. */
export interface CharacterPublishTarget {
  /** The LINEAGE id — a character's identity across edits (what the API takes). */
  id: string;
  name: string;
  description: string;
  personality: string;
  tags: string[];
  avatarPath: string;
}

export interface CharacterPublishFlowProps {
  character: CharacterPublishTarget;
  /** The signed-in identity the publish will be attributed to. */
  publisher: { name: string; handle: string | null };
  /** 1 = first publish; >1 = publishing an update as that version. */
  nextSeq: number;
  /** Mounting with `active` starts at the confirm step with fresh state. */
  active: boolean;
  onClose: () => void;
  onPublished: (res: CharacterPublished) => void;
}

export function CharacterPublishFlow(props: CharacterPublishFlowProps) {
  // Mount-per-activation (the IrreversibilityModal pattern): state is fresh
  // every time the flow opens.
  if (!props.active) return null;
  return <Flow {...props} />;
}

type Step = "confirm" | "avatarGate" | "generate";

function Flow({ character, publisher, nextSeq, onClose, onPublished }: CharacterPublishFlowProps) {
  const router = useRouter();
  const [step, setStep] = React.useState<Step>("confirm");
  const isRepublish = nextSeq > 1;

  const publish = React.useCallback(async () => {
    const res = await apiSend(
      "POST",
      `/api/community/characters/${encodeURIComponent(character.id)}/publish`,
      {},
      CharacterPublishedSchema,
    );
    router.refresh();
    onPublished(res);
  }, [character.id, router, onPublished]);

  const preview = (
    <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={character.avatarPath}
        alt=""
        width={48}
        height={64}
        className="h-16 w-12 shrink-0 rounded-md border border-border object-cover"
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{character.name}</p>
        <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
          {character.description || <span className="italic">No description.</span>}
        </p>
        <p className="mt-1.5 text-[11px] text-muted-foreground/70">
          published as{" "}
          <span className="font-medium text-muted-foreground">
            {publisher.name}
            {publisher.handle ? ` · @${publisher.handle}` : ""}
          </span>
        </p>
      </div>
    </div>
  );

  return (
    <>
      <IrreversibilityModal
        open={step === "confirm"}
        onClose={onClose}
        title={
          isRepublish ? "Publish an update — permanently" : "Publish this character — permanently"
        }
        preview={preview}
        consequences={[
          { icon: "✕", text: <>Can <strong>never</strong> be made private again.</> },
          {
            icon: "↗",
            text: (
              <>
                <strong>Anyone can remix it</strong> — make their own version, keeping a permanent
                &ldquo;remixed from {character.name}&rdquo; credit back to you.
              </>
            ),
          },
          { icon: "✕", text: "Deleting later leaves a permanent, attributed tombstone." },
          {
            icon: "⎘",
            text: (
              <>
                This becomes <strong>version {nextSeq}</strong> — future edits publish as new
                versions. Every version stays public and chattable, and updating never changes
                anyone&rsquo;s existing chats.
              </>
            ),
          },
        ]}
        agreeLabel="I understand publishing is permanent."
        confirmLabel={isRepublish ? `Publish v${nextSeq}` : "Publish character"}
        onConfirm={async () => {
          try {
            await publish();
          } catch (err) {
            // The §10.2 gate is a fork in the flow, not an error to display.
            if (err instanceof ApiError && err.code === "avatar_not_generated") {
              setStep("avatarGate");
              return;
            }
            throw err; // screen refusal / already public / outage — shown in place
          }
        }}
      />

      {/* §10.2 avatar gate. One way forward, and it is never a dead end: the
          shared 2c modal generates in place OR picks from images the user
          already has of this character. */}
      <Modal
        open={step === "avatarGate"}
        onClose={onClose}
        title="This character needs a generated avatar"
        className="sm:max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Public character art has to be generated on Char — uploaded or imported images
            can&rsquo;t be published. Generate one of{" "}
            <span className="font-medium text-foreground">{character.name}</span>, or pick one you
            already made.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" onClick={() => setStep("generate")}>
              Generate or pick an avatar
            </Button>
          </div>
        </div>
      </Modal>

      <AvatarGenerationModal
        open={step === "generate"}
        // The modal calls onApply THEN onClose on success, so a successful apply
        // has already moved us to "confirm" — a plain setStep("avatarGate") here
        // would clobber it back. Only a real cancel returns to the gate.
        onClose={() => setStep((prev) => (prev === "confirm" ? prev : "avatarGate"))}
        subject={{
          kind: "character",
          lineageId: character.id,
          name: character.name,
          description: character.description,
          personality: character.personality,
          tags: character.tags.join(", "),
        }}
        reason="Publishing needs a generated avatar."
        onApply={async (image) => {
          // The §10.3 crossover: this COPIES the bytes into the avatar store as a
          // new card snapshot, which is what makes the provenance hash match on
          // the next attempt (and what keeps the avatar alive if the generated
          // image is later deleted).
          await apiSend("POST", `/api/images/${encodeURIComponent(image.id)}/avatar`, {
            characterLineageId: character.id,
          });
          router.refresh();
          setStep("confirm");
        }}
      />
    </>
  );
}
