// Shared types and enums for personas — safe to import from client components.
// Keep this file free of Node-only imports (fs, path, crypto, etc.).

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
  id: string;
  name: string;
  description: string;
  title: string;
  position: PersonaPosition;
  depth: number;
  role: PersonaRole;
  lorebook: string;
  lockToCharacter: boolean;
  lockToChat: boolean;
  avatarPath: string | null;
  createdAt: number;
  updatedAt: number;
}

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
    | "lockToCharacter"
    | "lockToChat"
  >
>;
