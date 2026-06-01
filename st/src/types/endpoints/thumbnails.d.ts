/**
 * Request and response types for the `/thumbnail` endpoint (thumbnails.js).
 * Declaration-only.
 */

/** GET `/thumbnail` query params (responds with an image file or 404). */
export interface ThumbnailQuery {
    file: string;
    type: 'bg' | 'avatar' | 'persona';
    animated?: 'true' | 'false';
}
