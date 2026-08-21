"use client";

// "My images" — the viewer's cross-character library (entry point 1a).
//
// Distinct from the community `/i` gallery by design and by name: Gallery is
// everyone's PUBLISHED images, My images is yours, published or not. It is the
// studio's own grid at page scale, so it reuses `ImageGridView` and the shared
// lightbox rather than growing a third way to render a thumb — the only thing
// this page adds is the destination and the unseen-dot clock it clears.

import * as React from "react";
import Link from "next/link";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { Button } from "@/components/ui/button";
import { imageListKey, ImageGridView } from "@/components/images/image-library";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { markImagesSeen } from "@/lib/images/unseen";
import { useImagesInFlight } from "@/lib/images/generation-activity";
import { ImageListResponseSchema } from "@/lib/validators";
import { CHARACTERS_PATH } from "@/lib/app-urls";

export function MyImages() {
  const { data, error, mutate } = useApiQuery(
    imageListKey({ kind: "all" }),
    ImageListResponseSchema,
  );
  const images = React.useMemo(() => data?.images ?? [], [data]);
  const inflight = useImagesInFlight();
  const [viewIdx, setViewIdx] = React.useState<number | null>(null);

  // Opening this page IS looking at them — the sidebar dot clears here, keyed to
  // the newest image so a render that finishes WHILE you read stays unseen.
  const newest = images[0]?.createdAt ?? 0;
  React.useEffect(() => {
    if (newest > 0) markImagesSeen(newest);
  }, [newest]);

  if (error) {
    // Rule 13: a failed load is its own state — never "you have no images",
    // which would invite the user to pay for one they already own.
    return (
      <div role="alert" className="flex flex-col items-center gap-3 py-16 text-sm">
        <span className="text-destructive">Couldn&rsquo;t load your images.</span>
        <Button type="button" variant="outline" size="sm" onClick={() => void mutate()}>
          Retry
        </Button>
      </div>
    );
  }

  if (data !== undefined && images.length === 0 && inflight === 0) {
    return (
      <div className="flex flex-col items-center gap-2.5 py-16 text-center">
        <span
          aria-hidden
          className="flex h-12 w-12 items-center justify-center rounded-xl border-2 border-dashed border-border text-lg text-remix"
        >
          ✦
        </span>
        <p className="text-sm font-bold">No images yet</p>
        <p className="max-w-[340px] text-xs leading-relaxed text-muted-foreground">
          Images you generate for your characters and personas collect here. Open a character and
          use ✨ Image in the chat bar, or the studio.
        </p>
        <Link href={CHARACTERS_PATH} className="mt-1">
          <Button type="button" size="sm">
            Pick a character
          </Button>
        </Link>
      </div>
    );
  }

  const shown = viewIdx !== null ? images[viewIdx] : undefined;
  const cycle = (delta: number) =>
    setViewIdx((i) => (i === null ? i : (i + delta + images.length) % images.length));

  return (
    <>
      {/* Selection is the STUDIO's batch-action mode (publish, set avatar,
          delete against one subject). This page is a library view — no batch
          bar here, so no `selected`/`onToggleSelect`: the thumbs render
          without their checkbox and a tap just opens the image. */}
      <ImageGridView
        images={images}
        pending={inflight}
        onOpen={(img) => setViewIdx(images.findIndex((i) => i.id === img.id))}
      />
      {shown ? (
        <ImageLightbox
          src={shown.url}
          alt="Your generated image"
          open
          onClose={() => setViewIdx(null)}
          // A published image links OUT to its public page — reactions, comments
          // and the publisher's replies all live there (the social components
          // are never mounted a second time on a private surface); this pill
          // only reports the tallies and takes you to them.
          {...(shown.published
            ? {
                action: (
                  <Link
                    href={shown.published.url}
                    className="inline-flex min-h-11 items-center rounded-full border border-white/15 bg-black/55 px-4 text-sm font-medium text-white backdrop-blur-xs transition-colors hover:bg-black/75"
                  >
                    Published ✓ · {shown.published.reactions} ♥ · {shown.published.comments} 💬
                    {" — view on page"}
                  </Link>
                ),
              }
            : {})}
          {...(images.length > 1 && viewIdx !== null
            ? {
                nav: {
                  index: viewIdx,
                  count: images.length,
                  onPrev: () => cycle(-1),
                  onNext: () => cycle(1),
                },
              }
            : {})}
        />
      ) : null}
    </>
  );
}
