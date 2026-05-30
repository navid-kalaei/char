/**
 * Request and response types for the `/api/openrouter` endpoints (openrouter.js).
 * Declaration-only.
 */

/** POST `/api/openrouter/models/providers` */
export interface OpenRouterModelProvidersRequest {
    model: string;
}

/** POST `/api/openrouter/models/providers` response: provider names. */
export type OpenRouterModelProvidersResponse = string[];

/** POST `/api/openrouter/models/multimodal` response: model IDs. */
export type OpenRouterMultimodalResponse = string[];

/** POST `/api/openrouter/models/embedding` response. */
export type OpenRouterEmbeddingModelsResponse = Array<{ id: string; name: string }>;

/** POST `/api/openrouter/models/image` response. */
export type OpenRouterImageModelsResponse = Array<{ value: string; text: string }>;

/** POST `/api/openrouter/credits` response. */
export interface OpenRouterCreditsResponse {
    remaining: number;
    total_credits: number;
    total_usage: number;
}

/** POST `/api/openrouter/image/generate` */
export interface OpenRouterImageGenerateRequest {
    model: string;
    prompt: string;
    aspect_ratio?: string;
}

/** POST `/api/openrouter/image/generate` response. */
export interface OpenRouterImageGenerateResponse {
    format: string;
    /** Base64 image. */
    image: string;
}
