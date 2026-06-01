/**
 * Request and response types for the `/api/sprites` endpoints (sprites.js).
 * Declaration-only.
 */

import type { OkResponse } from './common.js';

/** GET `/api/sprites/get` query params. */
export interface SpritesGetQuery {
    name: string;
}

/** GET `/api/sprites/get` response. */
export type SpritesGetResponse = Array<{ label: string; path: string }>;

/** POST `/api/sprites/delete` */
export interface SpritesDeleteRequest {
    label: string;
    name: string;
    spriteName?: string;
}

/** POST `/api/sprites/upload-zip` (multipart). */
export interface SpritesUploadZipRequest {
    name: string;
}

/** POST `/api/sprites/upload-zip` response. */
export interface SpritesUploadZipResponse extends OkResponse {
    count: number;
}

/** POST `/api/sprites/upload` (multipart). */
export interface SpritesUploadRequest {
    label: string;
    name: string;
    spriteName?: string;
}

/** POST `/api/sprites/upload` response. */
export type SpritesUploadResponse = OkResponse;
