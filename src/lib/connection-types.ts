// Shared UI types for the connection form and its hooks (OAuth, test/probe,
// managed-catalog loading). Kept in one place so the form and the extracted
// hooks in src/lib/hooks/ agree on shapes without a circular import.

/** A stored API-key handle as projected to the client (value is masked). */
export interface SecretState {
  id: string;
  value: string;
  label: string;
  active: boolean;
}

/** A model id (+ optional display name) offered in the BYOK model picker. */
export interface ModelInfo {
  id: string;
  name?: string;
}

/** A branded Char catalog model as served by GET /api/char-models (no backends/keys). */
export interface PublicCharModel {
  id: string;
  name: string;
  description: string;
  inputPerMillion: number;
  outputPerMillion: number;
  contextWindow?: number;
}

/** Connection-test / probe lifecycle. */
export type TestState =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; count: number; listed: boolean }
  | { kind: "error"; message: string; detail?: string };

/** OpenRouter OAuth (PKCE) lifecycle. */
export type OAuthState =
  | { kind: "idle" }
  | { kind: "redirecting" }
  | { kind: "exchanging" }
  | { kind: "ok" }
  | { kind: "error"; message: string };

/** The keyState map: provider secretKey → its stored handles (or null = none). */
export type KeyState = Record<string, SecretState[] | null>;
