// Where the face sits in a character's avatar (audit M1). PURE and client-safe:
// the chat room's art crops and the editor's slider both import it.
import { z } from "zod";

/** 0 = top edge, 1 = bottom edge — the CSS `object-position` y fraction. */
export const AvatarFocalYSchema = z.number().min(0).max(1);

/** `PATCH /api/characters/[id]` `{ avatarFocalY }` — the one wire shape (rule 11). */
export const AvatarFocalResponseSchema = z.object({ avatarFocalY: AvatarFocalYSchema.nullable() });

/** Unset focal point. Tall card art keeps the face about a third of the way
 *  down; the old hard-coded 20% cut most cards at the forehead. */
export const DEFAULT_AVATAR_FOCAL_Y = 0.35;

/** `object-position` for an `object-cover` crop anchored on the focal point. */
export function avatarObjectPosition(focalY: number | null | undefined): string {
  return `50% ${Math.round((focalY ?? DEFAULT_AVATAR_FOCAL_Y) * 100)}%`;
}
