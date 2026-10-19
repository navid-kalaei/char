"use client";

// Publishing a generated image to its character's gallery (community §3.3,
// character wireframe §04 "publish entry points" + §05 "image publish modal").
//
// The IrreversibilityModal's fourth mount, and the SHORTEST instance of it — the
// wireframe is explicit that this one is briefer than the chat/character modals:
// an image is one object. No title field, no persona gate, no anonymous toggle
// (images are always attributed in v1), and the explicit/safe flag is SHOWN, not
// chosen — it was stamped by the classifier at generation.
//
// Two entry points, one component: the studio's just-generated result and the
// private library strip both render `<PublishImageButton>`.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import {
  CharacterPublishFlow,
  type CharacterPublishTarget,
} from "@/components/community/character-publish-flow";
import { ApiError, apiSend } from "@/lib/api-client";
import { ImagePublishedSchema } from "@/lib/community/validators";
import { cn } from "@/lib/utils";
import { COMMUNITY_IMAGES_API } from "@/lib/api-urls";
import { CHARACTERS_PATH } from "@/lib/app-urls";

/**
 * Everything the CHARACTER publish flow needs, when the image's character isn't
 * public yet — the same shape the library's ⋯ menu hands `CharacterPublishFlow`
 * (`communityPublish` in character-actions.tsx). A mount that has it gets ONE
 * combined confirm — character + image, one "I understand", one button, one
 * wait — instead of a wall. A mount that doesn't (the studio's batch modal
 * today) links to the library — never a dead end.
 */
export interface PublishCharacterProps {
  ref: string;
  nextSeq: number;
  allowImageGeneration: boolean;
  publisher: { name: string; handle: string | null };
  target: Omit<CharacterPublishTarget, "ref">;
}

export interface PublishImageProps {
  /** The PRIVATE generated image's id — the only thing the route takes. */
  imageId: string;
  /** The "what becomes visible" preview's src — display only (the route takes
   *  `imageId`). Callers pass the tier their stage already shows (`viewUrl`),
   *  so the preview is a cache hit, never a second fetch of the master. */
  url: string;
  characterName: string;
  explicit: boolean;
  /** False when the character isn't public yet: the button stays VISIBLE and
   *  explains itself rather than vanishing (the studio's posture for every
   *  blocked action — an absent control teaches nothing). */
  characterPublic: boolean;
  /** False when the character IS public but this user may not add to its
   *  gallery — a holder whose creator's studio opt-in is off. Same posture:
   *  the button explains, the server enforces (`images_not_allowed`). */
  imagesAllowed: boolean;
  /** Where the character's public page lives, when it has one. */
  characterUrl?: string;
  /** Lets the wall publish the character IN PLACE (see PublishCharacterProps). */
  publishCharacter?: PublishCharacterProps;
  className?: string;
  /** Called after a successful publish, before the refresh. */
  onPublished?: (publicId: string) => void;
}

/**
 * The "character isn't public yet" wall, for a mount that CAN'T publish the
 * character from here (no `publishCharacter`). It used to end in "then come
 * back" with nowhere to go; now it at least links the way forward. Mounts that
 * can resolve the gate never show this — they open the combined confirm.
 */
function CharacterNotPublicModal({
  title,
  characterName,
  plural,
  onClose,
}: {
  title: string;
  characterName: string;
  plural: boolean;
  onClose: () => void;
}) {
  return (
    <Modal open title={title} onClose={onClose} className="sm:max-w-md">
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">
          Gallery images live on a character’s public page, so{" "}
          <span className="font-medium text-foreground">{characterName}</span> has to be published
          first. Publish the character from your library, then come back —{" "}
          {plural ? "the images are" : "the image is"} saved and waiting.
        </p>
        <Link
          href={CHARACTERS_PATH}
          className="self-start text-sm font-medium text-primary underline-offset-4 hover:underline touch-zone pointer-coarse:leading-[44px]"
        >
          Open your library →
        </Link>
      </div>
    </Modal>
  );
}

export function PublishImageButton(props: PublishImageProps) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        data-attr="publish:image-entry"
        className={cn(props.className)}
      >
        <Upload className="mr-1.5 h-3.5 w-3.5" aria-hidden />
        Publish
      </Button>
      {open ? <PublishImageModal {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/**
 * Batch publish (Hi-Fi v2 multi-select): ONE irreversibility confirm for the
 * whole selection, then the same single-image POST per image, sequentially.
 * The caller passes only unpublished images — already-published thumbs are
 * skipped upstream, not blocked here.
 */
export function PublishImagesModal({
  images,
  characterName,
  characterPublic,
  imagesAllowed,
  characterUrl,
  onClose,
  onPublished,
}: {
  images: { id: string; url: string; explicit: boolean }[];
  characterName: string;
  characterPublic: boolean;
  /** See PublishImageProps.imagesAllowed. */
  imagesAllowed: boolean;
  characterUrl?: string;
  onClose: () => void;
  /** Called once after ALL images published. */
  onPublished?: () => void;
}) {
  const router = useRouter();
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  if (!characterPublic) {
    return (
      <CharacterNotPublicModal
        title="Publish these images"
        characterName={characterName}
        plural
        onClose={onClose}
        // ponytail: the studio's batch modal has no character target yet, so
        // this is the library link; thread `publishCharacter` through the
        // studio's `publish` prop when the studio wants the combined confirm.
      />
    );
  }

  const n = images.length;
  const anyExplicit = images.some((i) => i.explicit);

  async function publishAll() {
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    let done = 0;
    try {
      for (const image of images) {
        await apiSend(
          "POST",
          COMMUNITY_IMAGES_API,
          { imageRef: image.id },
          ImagePublishedSchema,
          { signal: ctrl.signal },
        );
        done += 1;
      }
      onPublished?.();
      onClose();
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      // Honest partial progress: the published ones ARE published (permanent),
      // so the message says how far it got before failing.
      const base =
        err instanceof ApiError && err.code === "email_unverified"
          ? "Verify your email address to publish images."
          : err instanceof Error && err.message
            ? err.message
            : "Couldn't publish. Try again.";
      throw new Error(done > 0 ? `Published ${done} of ${n} — ${base}` : base);
    }
  }

  return (
    <IrreversibilityModal
      open
      onClose={onClose}
      title={n === 1 ? "Publish this image — permanently" : `Publish ${n} images — permanently`}
      preview={
        <div className="flex items-center gap-3.5 rounded-lg border bg-muted/40 p-3">
          <div className="flex shrink-0 -space-x-3">
            {images.slice(0, 4).map((image) => (
              // eslint-disable-next-line @next/next/no-img-element -- authorizing route.
              <img
                key={image.id}
                src={image.url}
                alt=""
                width={54}
                height={72}
                className="h-[72px] w-[54px] rounded-lg border border-border object-cover shadow-sm"
              />
            ))}
          </div>
          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <span className="truncate font-medium">
              {n === 1 ? "1 image" : `${n} images`} of {characterName}
            </span>
            <span className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
              appear in:
              <span className="rounded border border-border px-1.5 py-px text-foreground/85">
                gallery
              </span>
              <span className="rounded border border-border px-1.5 py-px text-foreground/85">
                your profile
              </span>
            </span>
            {anyExplicit ? (
              <span className="w-fit rounded border border-border px-1.5 py-px font-mono text-[10px] text-foreground/85">
                includes images flagged 18+ at generation
              </span>
            ) : (
              <span className="w-fit rounded border border-success/40 bg-success/10 px-1.5 py-px font-mono text-[10px] text-success">
                all flagged safe at generation
              </span>
            )}
          </div>
        </div>
      }
      consequences={[
        { icon: "✕", tone: "danger", text: "Permanent — an image can't be unpublished." },
        {
          icon: "◱",
          text: "Public and attributed to you; deleting one later leaves an attributed record.",
        },
        {
          icon: "◌",
          text: (
            <>
              {characterName}’s creator can hide them from{" "}
              {characterUrl ? (
                <Link href={characterUrl} className="underline underline-offset-4">
                  their page
                </Link>
              ) : (
                "their page"
              )}
              . They stay on your profile either way.
            </>
          ),
        },
      ]}
      agreeLabel="I understand publishing is permanent."
      confirmLabel={n === 1 ? "Publish" : `Publish ${n}`}
      onConfirm={publishAll}
    />
  );
}

function PublishImageModal({
  imageId,
  url,
  characterName,
  explicit,
  characterPublic,
  imagesAllowed,
  characterUrl,
  publishCharacter,
  onPublished,
  onClose,
}: PublishImageProps & { onClose: () => void }) {
  const router = useRouter();
  const ctrlRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => ctrlRef.current?.abort(), []);

  // The gate the user can actually resolve — resolve it as ONE decision: the
  // character publish flow with this image chained on (one preview of both,
  // one "I understand", one button, one wait). A mount that can't publish the
  // character from here at least points at the fix; never fail at confirm time.
  if (!characterPublic) {
    if (publishCharacter) {
      return (
        <CharacterPublishFlow
          active
          character={{ ...publishCharacter.target, ref: publishCharacter.ref }}
          publisher={publishCharacter.publisher}
          nextSeq={publishCharacter.nextSeq}
          allowImageGeneration={publishCharacter.allowImageGeneration}
          alsoPublishImage={{ id: imageId, url, explicit }}
          onClose={onClose}
          onPublished={(_character, image) => {
            if (image) onPublished?.(image.publicId);
            onClose();
          }}
        />
      );
    }
    return (
      <CharacterNotPublicModal
        title="Publish this image"
        characterName={characterName}
        plural={false}
        onClose={onClose}
      />
    );
  }
  // A gate the user CANNOT resolve — the creator opted out of community image
  // publishing. Honest copy, not the "publish it first" lie.
  if (!imagesAllowed) {
    return (
      <Modal open title="Publish this image" onClose={onClose} className="sm:max-w-md">
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{characterName}</span>’s creator
          hasn’t enabled community image publishing, so images can’t be added to their
          public gallery. Your images stay in your private library.
        </p>
      </Modal>
    );
  }

  async function publish() {
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    try {
      const res = await apiSend(
        "POST",
        COMMUNITY_IMAGES_API,
        { imageRef: imageId },
        ImagePublishedSchema,
        { signal: ctrl.signal },
      );
      onPublished?.(res.publicId);
      onClose();
      router.refresh();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      // Rethrown: the modal keeps itself open and renders the message inline.
      if (err instanceof ApiError && err.code === "email_unverified") {
        throw new Error("Verify your email address to publish an image.");
      }
      throw err instanceof Error ? err : new Error("Couldn't publish the image. Try again.");
    }
  }

  return (
    <IrreversibilityModal
      open
      onClose={onClose}
      title="Publish this image — permanently"
      preview={
        <div className="flex items-center gap-3.5 rounded-lg border bg-muted/40 p-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={url}
            alt=""
            width={72}
            height={96}
            className="h-24 w-[72px] shrink-0 rounded-lg border border-border object-cover"
          />
          <div className="flex min-w-0 flex-col gap-1.5 text-sm">
            <span className="truncate font-medium">of {characterName}</span>
            <span className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
              appears in:
              <span className="rounded border border-border px-1.5 py-px text-foreground/85">
                gallery
              </span>
              <span className="rounded border border-border px-1.5 py-px text-foreground/85">
                your profile
              </span>
            </span>
            {/* Shown, never chosen — stamped at generation (decision 15). The
                safe verdict is the green "all clear"; 18+ is a fact, not a
                warning, so it stays neutral. */}
            {explicit ? (
              <span className="w-fit rounded border border-border px-1.5 py-px font-mono text-[10px] text-foreground/85">
                flagged 18+ at generation
              </span>
            ) : (
              <span className="w-fit rounded border border-success/40 bg-success/10 px-1.5 py-px font-mono text-[10px] text-success">
                flagged safe at generation
              </span>
            )}
          </div>
        </div>
      }
      consequences={[
        { icon: "✕", tone: "danger", text: "Permanent — an image can't be unpublished." },
        {
          icon: "◱",
          text: "Public and attributed to you; deleting it later leaves an attributed record.",
        },
        {
          icon: "◌",
          text: (
            <>
              {characterName}’s creator can hide it from{" "}
              {characterUrl ? (
                <Link href={characterUrl} className="underline underline-offset-4">
                  their page
                </Link>
              ) : (
                "their page"
              )}
              . It stays on your profile either way.
            </>
          ),
        },
      ]}
      agreeLabel="I understand publishing is permanent."
      confirmLabel="Publish"
      onConfirm={publish}
    />
  );
}
