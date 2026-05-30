/**
 * Request and response types for the `/api/google` endpoints (google.js).
 * Declaration-only.
 */

/** Vertex AI auth fields shared by several Google routes. */
export interface VertexAiOptions {
    vertexai_auth_mode?: string;
    vertexai_region?: string;
    vertexai_express_project_id?: string;
}

/** POST `/api/google/caption-image` */
export interface GoogleCaptionImageRequest extends VertexAiOptions {
    /** Base64 data URI image. */
    image: string;
    model: string;
    prompt: string;
    api: string;
    reverse_proxy?: string;
    proxy_password?: string;
}

/** POST `/api/google/caption-image` response. */
export interface GoogleCaptionImageResponse {
    caption: string;
}

/** POST `/api/google/generate-voice` */
export interface GoogleGenerateVoiceRequest {
    text: string;
    /** ISO language code. */
    voice: string;
}

/** POST `/api/google/list-native-voices` response. */
export interface GoogleNativeVoicesResponse {
    voices: Array<{
        name: string;
        voice_id: string;
        lang: string;
        description: string;
    }>;
}

/** POST `/api/google/generate-native-tts` */
export interface GoogleNativeTtsRequest extends VertexAiOptions {
    text: string;
    voice: string;
    model: string;
    api: string;
}

/** POST `/api/google/generate-image` */
export interface GoogleGenerateImageRequest extends VertexAiOptions {
    model: string;
    prompt: string;
    api: string;
    seed?: number;
    enhance?: boolean;
    negative_prompt?: string;
    aspect_ratio?: string;
}

/** POST `/api/google/generate-image` response. */
export interface GoogleGenerateImageResponse {
    /** Base64 image. */
    image: string;
}

/** POST `/api/google/generate-video` */
export interface GoogleGenerateVideoRequest extends VertexAiOptions {
    model: string;
    prompt: string;
    api: string;
    negative_prompt?: string;
    seconds?: number;
    aspect_ratio?: string;
    seed?: number;
}

/** POST `/api/google/generate-video` response. */
export interface GoogleGenerateVideoResponse {
    /** Base64 video. */
    video: string;
}
