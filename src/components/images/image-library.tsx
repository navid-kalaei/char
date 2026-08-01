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
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { apiSend } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { ImageListResponseSchema, type GeneratedImageView } from "@/lib/validators";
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
  /** §03 tiles are 3/4 portraits; §04's pick grids are square, and the
   *  profile-avatar variant is round — one tile, three shapes. */
  shape = "portrait",
  onClick,
}: {
  image: GeneratedImageView;
  selected?: boolean;
  shape?: "portrait" | "square" | "round";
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
        "relative w-full shrink-0 overflow-hidden border bg-muted/30 transition-shadow",
        shape === "portrait" ? "aspect-[3/4] rounded-9" : "aspect-square",
        shape === "square" && "rounded-9",
        shape === "round" && "rounded-full",
        selected
          ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
          : "opacity-90 hover:opacity-100 hover:shadow-md",
      )}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an
          authorizing route, not an optimizable static asset. */}
      <img src={image.url} alt="" className="h-full w-full object-cover" loading="lazy" />
      {/* No 18+ badge anywhere in the owner's private view (owner ruling): the
          whole platform is 18+, so labeling one image was misleading. The
          explicit flag still rides the data for publish time. */}
    </button>
  );
}

/**
 * §03's empty state: ONE teaching card with ONE action, naming the price floor
 * so the cost of the thing it is selling is known before the click. Doubles as
 * the strip's zero state, which is why it takes the studio href rather than
 * assuming one.
 */
export function ImageLibraryEmpty({
  subjectName,
  studioHref,
  priceFloorMicro,
}: {
  subjectName: string;
  studioHref: string;
  /** Cheapest model in the live roster. Absent ⇒ the price sentence is dropped
   *  rather than guessed — a wrong floor is worse than no floor. */
  priceFloorMicro?: number;
}) {
  return (
    <div className="flex flex-col items-center gap-2.5 rounded-xl border bg-card/40 px-4 py-6 text-center">
      <span
        aria-hidden
        className="flex size-11 items-center justify-center rounded-md border-[1.5px] border-dashed border-border text-lg text-remix"
      >
        ✦
      </span>
      <p className="text-[14.5px] font-bold">No images of {subjectName} yet</p>
      <p className="max-w-[280px] font-mono text-[11px] leading-relaxed text-muted-foreground">
        Generate portraits in their style
        {priceFloorMicro != null ? (
          <>
            {" "}
            — from <span className="text-success">{usdFromMicro(priceFloorMicro)}</span> an image
          </>
        ) : null}
        . Prompts are written for you from the card.
      </p>
      <Link href={studioHref}>
        <Button type="button" className="min-h-11">
          Open the studio
        </Button>
      </Link>
    </div>
  );
}

/**
 * The strip mounted on the character editor and the studio page. A 4-up grid
 * from `sm` up, a horizontally scrolling strip on a phone — §03's two shapes are
 * one list with different wrapping, not two components.
 */
export function CharacterImageLibrary({
  lineageId,
  characterName,
  studioHref,
  inStudio = false,
  onReusePrompt,
  priceFloorMicro,
  publish,
  pending = 0,
}: {
  lineageId: string;
  characterName: string;
  studioHref: string;
  /** True when the strip is mounted ON the studio page — hides the "Open
   *  studio" CTAs, which would be self-links there. */
  inStudio?: boolean;
  /** In-studio reuse: fill the already-mounted studio in place. Without it the
   *  viewer links to `studioHref?prompt=…` — right for a cross-page handoff,
   *  wrong on the studio page itself, where that self-navigation dumps the
   *  whole prompt into the URL and never reaches the mounted field's state. */
  onReusePrompt?: (image: GeneratedImageView) => void;
  /** Cheapest model in the roster — §03's "from $0.02 an image". */
  priceFloorMicro?: number;
  /** Slice 5c: mount the Publish action in the viewer. See ImageStudioProps. */
  publish?: { characterPublic: boolean; characterUrl?: string };
  /** How many generations are in flight above: lead the grid with one skeleton
   *  tile per arriving image, so the wait shows where each result will land. */
  pending?: number;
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
    <section className="overflow-hidden rounded-xl border bg-card/40">
      <div className="flex flex-wrap items-center gap-2.5 border-b px-5 py-3.5">
        <h2 className="text-sm font-bold">Images</h2>
        <span className="font-mono text-[10.5px] text-muted-foreground">private · only you</span>
        {inStudio ? null : (
          <Link href={studioHref} className="ml-auto">
            <Button type="button" variant="outline" size="sm" className="min-h-9 pointer-coarse:min-h-11">
              Open studio
            </Button>
          </Link>
        )}
      </div>

      <div className="px-5 py-4">
        {/* A failed load is its OWN state (rule 13): "couldn't load" must never
            render as "no images yet", which would push the user to pay for one
            they already have. */}
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            <span className="flex-1">Couldn&rsquo;t load your images.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
              Retry
            </Button>
          </div>
        ) : isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : images.length === 0 && pending === 0 ? (
          inStudio ? (
            <p className="text-sm text-muted-foreground">
              No images of {characterName} yet — generate one above and it will appear here.
            </p>
          ) : (
            <ImageLibraryEmpty
              subjectName={characterName}
              studioHref={studioHref}
              {...(priceFloorMicro != null ? { priceFloorMicro } : {})}
            />
          )
        ) : (
          <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 sm:mx-0 sm:grid sm:grid-cols-4 sm:overflow-visible sm:px-0 sm:pb-0">
            {Array.from({ length: pending }, (_, i) => (
              <div key={`pending-${i}`} className="w-28 shrink-0 snap-start sm:w-auto">
                <div
                  role="status"
                  aria-label="Generating image"
                  className="flex aspect-[3/4] w-full animate-pulse items-center justify-center rounded-9 border border-dashed bg-muted/30"
                >
                  <span
                    aria-hidden
                    className="size-5 animate-spin rounded-full border-2 border-accent border-t-primary"
                  />
                </div>
              </div>
            ))}
            {images.map((img) => (
              // `shrink-0` is load-bearing on the phone strip: without it a flex
              // row of 18 tiles COMPRESSES to fit instead of overflowing, so the
              // strip silently stops scrolling and every tile becomes a 42px
              // smudge. Only shows up once a real library has more than a handful.
              <div key={img.id} className="w-28 shrink-0 snap-start sm:w-auto">
                <ImageTile image={img} onClick={() => setViewing(img)} />
              </div>
            ))}
          </div>
        )}
      </div>

      <ImageViewer
        image={viewing}
        onClose={() => setViewing(null)}
        {...(onReusePrompt
          ? {
              onReusePrompt: (img: GeneratedImageView) => {
                setViewing(null);
                onReusePrompt(img);
              },
            }
          : {
              reusePromptHref: (img: GeneratedImageView) =>
                `${studioHref}?prompt=${encodeURIComponent(img.prompt)}&model=${encodeURIComponent(img.modelId)}`,
            })}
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
  onReusePrompt,
  onDelete,
  onSetAsAvatar,
  publish,
  characterName,
}: {
  image: GeneratedImageView | null;
  onClose: () => void;
  reusePromptHref?: (image: GeneratedImageView) => string;
  /** In-place variant of reuse — takes precedence over `reusePromptHref`. */
  onReusePrompt?: (image: GeneratedImageView) => void;
  onDelete?: (image: GeneratedImageView) => Promise<void>;
  onSetAsAvatar?: (image: GeneratedImageView) => Promise<void>;
  /** Slice 5c: the gallery-publish entry point. */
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

  return (
    <Modal
      open
      title="Image"
      onClose={onClose}
      className="sm:max-w-2xl"
    >
      <div className="flex flex-col gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- authorizing route. */}
        <img
          src={image.url}
          alt="Generated image"
          className="mx-auto block max-h-[60vh] w-auto max-w-full rounded-xl border"
        />
        {/* §03's "Made with" card: the source prompt, then the provenance line —
            model · what it cost (green) · when. */}
        <div className="flex flex-col gap-1.5 rounded-md border bg-card/60 px-3 py-2.5">
          <span className="font-mono text-[9px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            Made with
          </span>
          <p className="whitespace-pre-wrap text-[11.5px] leading-relaxed text-foreground/85">
            {image.prompt}
          </p>
          <span className="font-mono text-[9.5px] text-muted-foreground">
            {image.modelName}
            {image.priceMicroPerImage != null ? (
              <>
                {" · "}
                <span className="text-success">{usdFromMicro(image.priceMicroPerImage)}</span>
              </>
            ) : null}
            {" · "}
            {new Date(image.createdAt).toLocaleDateString()}
          </span>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {onReusePrompt ? (
            <Button
              type="button"
              className="min-h-11 max-sm:w-full"
              onClick={() => onReusePrompt(image)}
            >
              Reuse this prompt
            </Button>
          ) : reusePromptHref ? (
            <Link href={reusePromptHref(image)} className="max-sm:w-full">
              <Button type="button" className="min-h-11 max-sm:w-full">
                Reuse this prompt
              </Button>
            </Link>
          ) : null}
          {onSetAsAvatar ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11 max-sm:flex-1"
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
                className="inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium transition-colors hover:bg-secondary"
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
            // RED only at the destructive moment — the quiet text control here,
            // the real confirm behind it.
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => onDelete(image))}
              className="ml-auto font-mono text-[11px] text-destructive underline-offset-4 hover:underline disabled:opacity-50 pointer-coarse:min-h-11"
            >
              Delete
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

/** The pick-from-existing grid, shared by the inline avatar modal and slice 3a's
 *  profile-avatar picker. Single-select blue ring; applying is the caller's move. */
export function ImagePickerGrid({
  images,
  selectedId,
  onSelect,
  shape = "square",
}: {
  images: GeneratedImageView[];
  selectedId: string | null;
  onSelect: (image: GeneratedImageView) => void;
  /** §04: square tiles for a character avatar, round for a profile picture. */
  shape?: "square" | "round";
}) {
  return (
    <div className="grid max-h-[45vh] grid-cols-3 gap-2 overflow-y-auto p-1 sm:grid-cols-4">
      {images.map((img) => (
        <ImageTile
          key={img.id}
          image={img}
          shape={shape}
          selected={img.id === selectedId}
          onClick={() => onSelect(img)}
        />
      ))}
    </div>
  );
}
