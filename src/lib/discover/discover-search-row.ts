// One Discover search result on the wire (server-side-search migration,
// Prompt 3): the server shapes it (`discover-cards.ts`), `GET
// /api/discover/search` serves it, the page seeds page 0 with it, and the
// client parses every later page here. Client-safe — zod only, plus TYPE
// imports that pin the schema to the component it feeds (rule 11: one
// declaration, so a `DiscoverCardData` change breaks this at compile time
// instead of drifting). `DiscoverBrowserItem` (the unfiltered grid's item)
// EXTENDS this row, so the search row is by construction the browse item's
// `card` + `remixOfId` and nothing is retyped.

import { z } from "zod";
import type { DiscoverCardData } from "@/components/discover/discover-card";
import { pagedSchema } from "@/lib/validators";
import { PriceViewSchema } from "@/lib/community/character-pricing";

const AttributionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("user"),
    name: z.string(),
    handle: z.string(),
    avatarUrl: z.string().nullable(),
  }),
  z.object({ kind: z.literal("legacy"), name: z.string() }),
  z.object({ kind: z.literal("anonymous") }),
  z.object({ kind: z.literal("deleted") }),
]);

export const DiscoverCardDataSchema: z.ZodType<DiscoverCardData> = z.object({
  id: z.string(),
  name: z.string(),
  avatarPath: z.string(),
  blurb: z.string(),
  tags: z.array(z.string()),
  saved: z.boolean(),
  href: z.string(),
  characterHref: z.string(),
  gallery: z.object({
    images: z.array(z.object({ publicId: z.string(), tileUrl: z.string(), viewUrl: z.string() })),
    total: z.number().int().nonnegative(),
  }),
  stories: z.number().int().nonnegative().optional(),
  attribution: AttributionSchema.nullable().optional(),
  remixOf: z.object({ name: z.string(), url: z.string(), handle: z.string().nullable() }).optional(),
  price: PriceViewSchema.optional(),
});

export const DiscoverSearchRowSchema = z.object({
  card: DiscoverCardDataSchema,
  /** The catalog public id this card is a remix OF (H3 stacking). Absent for
   *  originals. */
  remixOfId: z.string().optional(),
});
export type DiscoverSearchRow = z.infer<typeof DiscoverSearchRowSchema>;

export const DiscoverSearchPageSchema = pagedSchema(DiscoverSearchRowSchema);
export type DiscoverSearchPage = z.infer<typeof DiscoverSearchPageSchema>;
