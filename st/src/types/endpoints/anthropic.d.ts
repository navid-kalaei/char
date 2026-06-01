/**
 * Request and response types for the `/api/anthropic` endpoints (anthropic.js).
 * Declaration-only.
 */

/** POST `/api/anthropic/caption-image` */
export interface AnthropicCaptionImageRequest {
    /** Base64 data URI image. */
    image: string;
    model: string;
    prompt: string;
    reverse_proxy?: string;
    proxy_password?: string;
}

/** POST `/api/anthropic/caption-image` response. */
export interface AnthropicCaptionImageResponse {
    caption: string;
}
