/**
 * Request and response types for the `/api/avatars` endpoints (avatars.js).
 * Declaration-only.
 */

/** POST `/api/avatars/get` response: persona image filenames. */
export type AvatarsGetResponse = string[];

/** POST `/api/avatars/delete` */
export interface AvatarDeleteRequest {
    avatar: string;
}

/** POST `/api/avatars/delete` response. */
export interface AvatarDeleteResponse {
    result: 'ok';
}

/** POST `/api/avatars/upload` (multipart; optional `crop` query param). */
export interface AvatarUploadRequest {
    overwrite_name?: string;
}

/** POST `/api/avatars/upload` response. */
export interface AvatarUploadResponse {
    path: string;
}
