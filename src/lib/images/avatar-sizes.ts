import { z } from "zod";

/** The avatar's WebP derivatives sit beside the master as `<hash>.avatar<width>`
 *  (image-derivatives-webp-2026-10-18.md §3.2). Three widths, a CLOSED set: 160
 *  covers every peek box (16–80 css px at 2× DPR), 400 is the tile convention
 *  (Discover / library cards, ≤ ~300 css px), 1200 is the VIEW tier — the
 *  Discover spotlight, the /c/ hero + phone banner and the chat art headers
 *  draw the portrait across 400–600 css px, past the tile band, and used to
 *  stream the multi-MB master (§4.4 (2), decided 2026-10-19). Width-based like
 *  the other two (a 1248-wide render → 1200 wide; `withoutEnlargement` leaves a
 *  smaller master alone). `AVATAR_SIZES` is the ONE list —
 *  the key builder, the routes' `?s=` parser and the URL helpers all derive
 *  from it (fragility rule 5). Written best-effort by `putAvatarDerivatives`
 *  (`lib/images/derivatives.ts`); never deleted by lib/images, like the master.
 *
 *  A PURE module: `blobs.ts` (the store) re-exports it for the server, and a
 *  `"use client"` surface imports the width it displays from here — the store
 *  pulls in the S3 client, so it can never be the client's source of the number. */
export const AVATAR_PEEK_WIDTH = 160;
export const AVATAR_TILE_WIDTH = 400;
export const AVATAR_VIEW_WIDTH = 1200;
export const AVATAR_SIZES = [AVATAR_PEEK_WIDTH, AVATAR_TILE_WIDTH, AVATAR_VIEW_WIDTH] as const;
export type AvatarSize = (typeof AVATAR_SIZES)[number];
/** The `?s=` value: one of AVATAR_SIZES, or nothing (= the master). Anything
 *  else — `999`, `abc`, blank — is "no size", never an error. */
export const AvatarSizeSchema = z.coerce.number().pipe(z.literal(AVATAR_SIZES));
export function parseAvatarSize(raw: string | null | undefined): AvatarSize | undefined {
  const parsed = AvatarSizeSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
