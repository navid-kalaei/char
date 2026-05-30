/**
 * Request and response types for the `/api/extra/caption` endpoint (caption.js).
 * Declaration-only.
 */

/** POST `/api/extra/caption` */
export interface CaptionRequest {
    /** Base64-encoded image or data URI. */
    image: string;
}

/** POST `/api/extra/caption` response. */
export interface CaptionResponse {
    caption: string;
}
