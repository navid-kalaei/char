/**
 * Request and response types for the `/api/files` endpoints (files.js).
 * Declaration-only.
 */

/** POST `/api/files/sanitize-filename` */
export interface SanitizeFilenameRequest {
    fileName: string;
}

/** POST `/api/files/sanitize-filename` response. */
export interface SanitizeFilenameResponse {
    fileName: string;
}

/** POST `/api/files/upload` */
export interface FileUploadRequest {
    name: string;
    /** Base64 file data. */
    data: string;
}

/** POST `/api/files/upload` response. */
export interface FileUploadResponse {
    path: string;
}

/** POST `/api/files/delete` */
export interface FileDeleteRequest {
    path: string;
}

/** POST `/api/files/verify` */
export interface FileVerifyRequest {
    urls: string[];
}

/** POST `/api/files/verify` response: URL → existence map. */
export type FileVerifyResponse = Record<string, boolean>;
