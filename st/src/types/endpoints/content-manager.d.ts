/**
 * Request and response types for the `/api/content` endpoint (content-manager.js).
 * Declaration-only.
 */

/** POST `/api/content/importURL` */
export interface ContentImportUrlRequest {
    url: string;
}

/** POST `/api/content/importURL` response. */
export interface ContentImportUrlResponse {
    buffer: Buffer;
    fileName: string;
    fileType: string;
}
