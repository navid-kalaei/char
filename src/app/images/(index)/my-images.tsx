"use client";

// "My images" — the viewer's cross-character library (entry point 1a).
//
// Distinct from the community `/i` gallery by design and by name: Gallery is
// everyone's PUBLISHED images, My images is yours, published or not. It is the
// studio's own grid at page scale, so it reuses `ImageGridView` rather than
// growing a third way to render a thumb — every tile is a real link to the
// image's own page (`/images/<ref>`, the private viewer), and the only other
// thing this page adds is the unseen-dot clock it clears.

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { imageListKey, ImageGridView } from "@/components/images/image-library";
import { MarkImagesSeen } from "@/components/images/mark-images-seen";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { useImagesInFlight } from "@/lib/images/generation-activity";
import { ImageListResponseSchema } from "@/lib/validators";
import { CHARACTERS_PATH, myImageUrl } from "@/lib/app-urls";

export function MyImages() {
  const { data, error, mutate } = useApiQuery(
    imageListKey({ kind: "all" }),
    ImageListResponseSchema,
  );
  const images = React.useMemo(() => data?.images ?? [], [data]);
  const inflight = useImagesInFlight();

  if (error) {
    // Rule 13: a failed load is its own state — never "you have no images",
    // which would invite the user to pay for one they already own.
    return (
      <div role="alert" className="flex flex-col items-center gap-3 py-16 text-sm">
        <span className="text-destructive">Couldn’t load your images.</span>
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

  return (
    <>
      {/* Opening this page IS looking at them — the sidebar dot clears here,
          keyed to the newest image so a render that finishes WHILE you read
          stays unseen. */}
      <MarkImagesSeen at={images[0]?.createdAt ?? 0} />
      {/* Selection is the STUDIO's batch-action mode (publish, set avatar,
          delete against one subject). This page is a library view — no batch
          bar here, so no `selected`/`onToggleSelect`: the thumbs render as
          plain links, and a tap opens the image's page. */}
      <ImageGridView images={images} pending={inflight} href={(img) => myImageUrl(img.id)} />
    </>
  );
}
