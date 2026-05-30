/**
 * Request and response types for the `/api/images` endpoints (images.js).
 * Declaration-only.
 */

/** POST `/api/images/upload` */
export interface ImageUploadRequest {
    /** Base64 image data. */
    image: string;
    format: string;
    filename?: string;
    ch_name?: string;
}

/** POST `/api/images/upload` response. */
export interface ImageUploadResponse {
    path: string;
}

/** POST `/api/images/list/:folder?` */
export interface ImageListRequest {
    folder: string;
    type?: number;
    sortField?: string;
    sortOrder?: 'asc' | 'desc' | string;
}

/** POST `/api/images/list` response: image descriptors. */
export type ImageListResponse = Array<{ filename: string; [key: string]: any }>;

/** POST `/api/images/folders` response: folder names. */
export type ImageFoldersResponse = string[];

/** POST `/api/images/delete` */
export interface ImageDeleteRequest {
    path: string;
}
