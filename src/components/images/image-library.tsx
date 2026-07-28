"use client";

// The subject's PRIVATE image library (Prompt 8 §03) — the grid, the one-image
// viewer, and the empty state that teaches the studio.
//
// "private · only you" is the literal truth here, not a promise: `/api/images`
// scopes every row to the session user, and `/img/<hash>` 404s for anyone else.
// Publishing an image later (slice 5) never MOVES it out of here — the library is
// the private source, and a published image is an additional row elsewhere.

import { useCallback, useState } from "react";
import Link from "next/link";
import { Images, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { ImageListResponseSchema, type GeneratedImageView } from "@/lib/validators";
import { ExplicitBadge } from "@/components/images/image-states";
import { usdFromMicro } from "@/components/images/price";
import { PublishImageButton } from "@/components/community/publish-image";
import { cn } from "@/lib/utils";

/** `GET /api/images` query for one subject — built here so the library, the
 *  pickers and the studio can't drift on the parameter names. */
export function imageListKey(
  scope:
    | { kind: "character"; lineageId: string }
    | { kind: "persona"; personaId: string }
    | { kind: "all" },
): string {
  if (scope.kind === "character")
    return `/api/images?characterLineageId=${encodeURIComponent(scope.lineageId)}`;
  if (scope.kind === "persona") return `/api/images?personaId=${encodeURIComponent(scope.personaId)}`;
  return "/api/images?scope=all";
}

function ImageTile({
  image,
  selected = false,
  onClick,
}: {
  image: GeneratedImageView;
  selected?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Image generated from: ${image.prompt.slice(0, 80)}`}
      className={cn(
        // `w-full` is load-bearing: a <button> is inline-block, so `aspect-[3/4]`
        // with no width collapses the tile to the intrinsic image size instead of
        // filling its track. The parent (strip cell or grid column) sets the width.
        "relative aspect-[3/4] w-full shrink-0 overflow-hidden rounded-lg border bg-muted/30 transition-shadow",
        selected ? "ring-2 ring-primary ring-offset-2 ring-offset-background" : "hover:shadow-md",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an
          authorizing route, not an optimizable static asset. */}
      <img src={image.url} alt="" className="h-full w-full object-cover" loading="lazy" />
      {image.explicit ? (
        <span className="absolute left-1.5 top-1.5">
          <ExplicitBadge />
        </span>
      ) : null}
    </button>
  );
}

/**
 * The strip mounted on the character editor. Horizontally scrolling on mobile,
 * a grid from `sm` up — the wireframe's two shapes are one flex row with
 * different wrapping, not two components.
 */
export function CharacterImageLibrary({
  lineageId,
  characterName,
  studioHref,
  publish,
}: {
  lineageId: string;
  characterName: string;
  studioHref: string;
  /** Slice 5c: mount the Publish action in the viewer. See ImageStudioProps. */
  publish?: { characterPublic: boolean; characterUrl?: string };
}) {
  const key = imageListKey({ kind: "character", lineageId });
  const { data, error, isLoading, mutate } = useApiQuery(key, ImageListResponseSchema);
  const [viewing, setViewing] = useState<GeneratedImageView | null>(null);

  const images = data?.images ?? [];

  const remove = useCallback(
    async (image: GeneratedImageView) => {
      if (!window.confirm("Delete this image? This can't be undone.")) return;
      await apiSend("DELETE", `/api/images/${encodeURIComponent(image.id)}`);
      setViewing(null);
      await mutate();
    },
    [mutate],
  );

  return (
    <section className="space-y-3 rounded-xl border bg-background/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Images className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          Images
          <span className="text-xs font-normal text-muted-foreground">private · only you</span>
        </h2>
        <Link href={studioHref}>
          <Button type="button" variant="outline" size="sm">
            Open studio
          </Button>
        </Link>
      </div>

      {/* A failed load is its OWN state (rule 13): "couldn't load" must never
          render as "no images yet", which would push the user to pay for one they
          already have. */}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          <span className="flex-1">Couldn&rsquo;t load your images.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
            Retry
          </Button>
        </div>
      ) : isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : images.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-muted/20 p-4 text-sm">
          <p className="font-medium">No images of {characterName} yet</p>
          <p className="mt-1 text-muted-foreground">
            Generate portraits in their style. Prompts are written for you from the card.
          </p>
          <Link href={studioHref} className="mt-3 inline-block">
            <Button type="button" size="sm">
              Open the studio
            </Button>
          </Link>
        </div>
      ) : (
        <div className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-1">
          {images.map((img) => (
            // `shrink-0` is load-bearing: without it a flex row of 18 tiles
            // COMPRESSES to fit instead of overflowing, so the strip silently
            // stops scrolling and every tile becomes a 42px smudge. Only shows up
            // once a real library has more than a handful of images in it.
            <div key={img.id} className="w-28 shrink-0 snap-start sm:w-32">
              <ImageTile image={img} onClick={() => setViewing(img)} />
            </div>
          ))}
        </div>
      )}

      <ImageViewer
        image={viewing}
        onClose={() => setViewing(null)}
        reusePromptHref={(img) =>
          `${studioHref}?prompt=${encodeURIComponent(img.prompt)}&model=${encodeURIComponent(img.modelId)}`
        }
        onDelete={remove}
        publish={publish}
        characterName={characterName}
        onSetAsAvatar={async (img) => {
          await apiSend("POST", `/api/images/${encodeURIComponent(img.id)}/avatar`, {
            characterLineageId: lineageId,
          });
          setViewing(null);
          // The avatar lives on a NEW card snapshot, so the surrounding editor is
          // now based on a stale cardId — a reload is the honest way to pick the
          // new version up rather than silently 409-ing the next save.
          window.location.reload();
        }}
      />
    </section>
  );
}

/**
 * One image, large, with where it came from and what to do next. "Reuse this
 * prompt" is the loop that makes the library worth keeping: it opens the studio
 * with this prompt AND this model pre-loaded rather than re-deriving one.
 */
export function ImageViewer({
  image,
  onClose,
  reusePromptHref,
  onDelete,
  onSetAsAvatar,
  publish,
  characterName,
}: {
  image: GeneratedImageView | null;
  onClose: () => void;
  reusePromptHref?: (image: GeneratedImageView) => string;
  onDelete?: (image: GeneratedImageView) => Promise<void>;
  onSetAsAvatar?: (image: GeneratedImageView) => Promise<void>;
  /** Slice 5c: the gallery-publish entry point (wireframe §04 B). */
  publish?: { characterPublic: boolean; characterUrl?: string };
  characterName?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }, []);

  if (!image) return null;
  const made = [
    image.modelName,
    image.priceMicroPerImage != null ? usdFromMicro(image.priceMicroPerImage) : null,
    new Date(image.createdAt).toLocaleDateString(),
  ].filter(Boolean);

  return (
    <Modal
      open
      title="Image"
      onClose={onClose}
      className="sm:max-w-2xl"
      headerExtra={image.explicit ? <ExplicitBadge /> : null}
    >
      <div className="space-y-4">
        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route. */}
        <img
          src={image.url}
          alt="Generated image"
          className="mx-auto block max-h-[60vh] w-auto max-w-full rounded-lg border"
        />
        <div className="space-y-1 text-sm">
          <p className="text-xs text-muted-foreground">Made with {made.join(" · ")}</p>
          <p className="whitespace-pre-wrap rounded-lg border bg-muted/30 px-3 py-2 text-sm">
            {image.prompt}
          </p>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {reusePromptHref ? (
            <Link href={reusePromptHref(image)}>
              <Button type="button" size="sm">
                Reuse this prompt
              </Button>
            </Link>
          ) : null}
          {onSetAsAvatar ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => onSetAsAvatar(image))}
            >
              {busy ? "Applying…" : "Set as avatar"}
            </Button>
          ) : null}
          {publish && characterName ? (
            image.publishedId ? (
              // Published is FOREVER (§10.3), so the state replaces the action
              // rather than sitting beside it as a second, misleading button.
              <Link
                href={`${publish.characterUrl ?? ""}?img=${encodeURIComponent(image.publishedId)}`}
                className="inline-flex items-center rounded-md border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-secondary"
              >
                Published ✓ — view it
              </Link>
            ) : (
              <PublishImageButton
                imageId={image.id}
                url={image.url}
                characterName={characterName}
                explicit={image.explicit}
                characterPublic={publish.characterPublic}
                characterUrl={publish.characterUrl}
              />
            )
          ) : null}
          {onDelete ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void run(() => onDelete(image))}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Delete
            </Button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

/** The pick-from-existing grid, shared by the inline avatar modal (and slice 3a's
 *  profile-avatar picker). Single-select ring; applying is the caller's move. */
export function ImagePickerGrid({
  images,
  selectedId,
  onSelect,
}: {
  images: GeneratedImageView[];
  selectedId: string | null;
  onSelect: (image: GeneratedImageView) => void;
}) {
  return (
    <div className="grid max-h-[45vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
      {images.map((img) => (
        <ImageTile
          key={img.id}
          image={img}
          selected={img.id === selectedId}
          onClick={() => onSelect(img)}
        />
      ))}
    </div>
  );
}
