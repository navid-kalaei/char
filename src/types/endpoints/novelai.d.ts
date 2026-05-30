/**
 * Request and response types for the `/api/novelai` endpoints (novelai.js).
 * Declaration-only.
 */

/** POST `/api/novelai/generate` (sampling params vary). */
export interface NovelAiGenerateRequest {
    input: string;
    model: string;
    streaming?: boolean;
    use_string?: boolean;
    temperature?: number;
    max_length?: number;
    min_length?: number;
    [key: string]: any;
}

/** POST `/api/novelai/generate-image` */
export interface NovelAiGenerateImageRequest {
    prompt: string;
    model: string;
    negative_prompt?: string;
    height?: number;
    width?: number;
    scale?: number;
    seed?: number;
    sampler?: string;
    scheduler?: string;
    steps?: number;
    upscale_ratio?: number;
    decrisper?: boolean;
    sm?: boolean;
    sm_dyn?: boolean;
    variety_boost?: boolean;
}

/** POST `/api/novelai/generate-image` response: a base64 PNG string. */
export type NovelAiGenerateImageResponse = string;

/** POST `/api/novelai/generate-voice` */
export interface NovelAiGenerateVoiceRequest {
    text: string;
    /** Numeric voice seed. */
    voice: string;
}
