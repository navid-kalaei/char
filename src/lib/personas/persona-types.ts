// Shared types and enums for personas — safe to import from client components.
// Keep this file free of Node-only imports (fs, path, crypto, etc.).

import { z } from "zod";
import { MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong } from "@/lib/text-limits";

export const PERSONA_POSITION = {
  IN_PROMPT: 0,
  AFTER_CHAR: 1,
  TOP_AN: 2,
  BOTTOM_AN: 3,
  AT_DEPTH: 4,
  NONE: 9,
} as const;

export type PersonaPosition =
  (typeof PERSONA_POSITION)[keyof typeof PERSONA_POSITION];

export const PERSONA_ROLE = {
  SYSTEM: 0,
  USER: 1,
  ASSISTANT: 2,
} as const;

export type PersonaRole = (typeof PERSONA_ROLE)[keyof typeof PERSONA_ROLE];

export interface Persona {
  /** The humane short ref (short-id.ts) — §10 A2's single id currency: what
   *  URLs, API paths and request bodies carry. The uuid PK is confined to
   *  `lib/personas/personas.ts`. */
  id: string;
  name: string;
  description: string;
  title: string;
  position: PersonaPosition;
  depth: number;
  role: PersonaRole;
  lorebook: string;
  avatarPath: string | null;
  createdAt: number;
  updatedAt: number;
}

/** Runtime mirror of `Persona`, for validating API responses at the client
 *  boundary (rule 4). Annotated `ZodType<Persona>` so a drift from the
 *  interface above is a compile error, never a silent strip. The numeric enums
 *  are type-checked only (`z.custom`) — the server writes them, membership is
 *  its clamp's job. */
export const PersonaSchema: z.ZodType<Persona> = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  title: z.string(),
  position: z.custom<PersonaPosition>((v) => typeof v === "number"),
  depth: z.number(),
  role: z.custom<PersonaRole>((v) => typeof v === "number"),
  lorebook: z.string(),
  avatarPath: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export type PersonaInput = Partial<
  Pick<
    Persona,
    | "name"
    | "description"
    | "title"
    | "position"
    | "depth"
    | "role"
    | "lorebook"
  >
>;

// Request-body schema for the persona create/update endpoints. All fields are
// optional (the lib applies defaults + enforces "name required"); this only
// rejects wrong TYPES at the API edge. position/role are validated as numbers —
// the lib clamps them to the valid enum.
export const PersonaInputSchema = z.object({
  name: z.string().optional(),
  // At-depth source (PERSONA_POSITION.AT_DEPTH): guard-rail cap, not a product
  // limit — §11.3 still clamps it to the live model at compose time.
  description: z
    .string()
    .max(MAX_DEPTH_SOURCE_CHARS, depthSourceTooLong("Persona description"))
    .optional(),
  title: z.string().optional(),
  position: z.enum(PERSONA_POSITION).optional(),
  depth: z.number().optional(),
  role: z.enum(PERSONA_ROLE).optional(),
  lorebook: z.string().optional(),
});
