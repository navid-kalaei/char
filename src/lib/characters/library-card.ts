// One /characters grid card on the wire (mobile M-24): the first page renders
// on the server, every later page arrives from `GET /api/characters` and is
// parsed here. Client-safe — zod only, plus TYPE imports that pin the schema to
// the components it feeds (rule 11: one declaration, so a prop change breaks
// this at compile time instead of drifting).

import type { ComponentProps } from "react";
import { z } from "zod";
import type { CharacterActions } from "@/components/character-actions";
import type { CharacterPeekData } from "@/components/discover/character-peek";

export const CharacterPeekDataSchema: z.ZodType<CharacterPeekData> = z.object({
  name: z.string(),
  characterRef: z.string(),
  avatarPath: z.string(),
  traits: z.array(z.string()),
  tags: z.array(z.string()),
  description: z.string(),
  personality: z.string(),
  scenario: z.string(),
  desire: z
    .object({ kinks: z.array(z.string()), turnOns: z.array(z.string()), turnOffs: z.array(z.string()) })
    .optional(),
  saved: z.boolean(),
  href: z.string(),
  origin: z.object({ ideaRef: z.string(), text: z.string() }).optional(),
});

type CardActions = Pick<ComponentProps<typeof CharacterActions>, "publish" | "communityPublish" | "editTags">;

const CardActionsSchema: z.ZodType<CardActions> = z.object({
  publish: z
    .object({
      published: z.boolean(),
      priceMicro: z.number().nullable(),
      featured: z.object({ publicId: z.string(), on: z.boolean() }).optional(),
    })
    .optional(),
  communityPublish: z
    .object({
      published: z.boolean(),
      url: z.string().nullable(),
      nextSeq: z.number().int(),
      allowImageGeneration: z.boolean(),
      avatarGenerated: z.boolean(),
      publisher: z.object({ name: z.string(), handle: z.string().nullable() }),
      target: z.object({
        name: z.string(),
        description: z.string(),
        personality: z.string(),
        tags: z.array(z.string()),
        avatarPath: z.string().nullable(),
        originIdea: z.string().nullable().optional(),
      }),
    })
    .optional(),
  editTags: z.object({ tags: z.array(z.string()) }).optional(),
});

export const LibraryCardSchema = z.object({
  characterRef: z.string(),
  name: z.string(),
  /** The card's one door: resume its chat, or start one. */
  href: z.string(),
  avatarPath: z.string(),
  /** Chats with at least one user message. */
  chatCount: z.number().int().nonnegative(),
  /** Templated summary blurb ("" = none). */
  blurb: z.string(),
  tags: z.array(z.string()),
  /** Templated short description, shown only when there is no blurb or tag. */
  fallbackText: z.string(),
  peek: CharacterPeekDataSchema,
  actions: CardActionsSchema,
});
export type LibraryCard = z.infer<typeof LibraryCardSchema>;
