/**
 * Request and response types for the `/api/secrets` endpoints (secrets.js).
 * Declaration-only.
 */

/** POST `/api/secrets/write` */
export interface SecretWriteRequest {
    key: string;
    value: string;
    label?: string;
}

/** POST `/api/secrets/write` response. */
export interface SecretWriteResponse {
    id: string;
}

/** A single masked secret entry returned by `/api/secrets/read`. */
export interface SecretReadEntry {
    id: string;
    /** Masked value. */
    value: string;
    label: string;
    active: boolean;
}

/** POST `/api/secrets/read` response: secrets grouped by key, or null. */
export type SecretReadResponse = Record<string, SecretReadEntry[]> | null;

/** POST `/api/secrets/view` response: full secret values grouped by key. */
export type SecretViewResponse = Record<string, string>;

/** POST `/api/secrets/find` */
export interface SecretFindRequest {
    key: string;
    id?: string;
}

/** POST `/api/secrets/find` response. */
export interface SecretFindResponse {
    value: string;
}

/** POST `/api/secrets/delete` */
export interface SecretDeleteRequest {
    key: string;
    id?: string;
}

/** POST `/api/secrets/rotate` */
export interface SecretRotateRequest {
    key: string;
    id: string;
}

/** POST `/api/secrets/rename` */
export interface SecretRenameRequest {
    key: string;
    id: string;
    label: string;
}

/** POST `/api/secrets/settings` response. */
export interface SecretSettingsResponse {
    allowKeysExposure: boolean;
}
