/**
 * Request and response types for the `/api/horde` endpoints (horde.js).
 * Declaration-only.
 */

/** POST `/api/horde/text-workers` and `/api/horde/text-models`. */
export interface HordeForceRequest {
    force?: boolean;
}

/** POST `/api/horde/status` response. */
export interface HordeStatusResponse {
    ok: boolean;
}

/** POST `/api/horde/cancel-task` and `/api/horde/task-status`. */
export interface HordeTaskRequest {
    taskId: string;
}

/** POST `/api/horde/generate-text`: passed through to the Horde API. */
export type HordeGenerateTextRequest = Record<string, any>;

/** POST `/api/horde/caption-image` */
export interface HordeCaptionImageRequest {
    /** Base64 or URL. */
    image: string;
}

/** POST `/api/horde/caption-image` response. */
export interface HordeCaptionImageResponse {
    caption: string;
}

/** POST `/api/horde/user-info` response. */
export type HordeUserInfoResponse =
    | { anonymous: true }
    | { user: Record<string, any>; sharedKey: string | null; anonymous: false };

/** POST `/api/horde/generate-image` */
export interface HordeGenerateImageRequest {
    prompt: string;
    sampler: string;
    model: string;
    negative_prompt?: string;
    sanitize?: boolean;
    enable_hr?: boolean;
    restore_faces?: boolean;
    scale?: number;
    steps?: number;
    width?: number;
    height?: number;
    karras?: boolean;
    clip_skip?: number;
    seed?: number;
    nfsw?: boolean;
}

/** POST `/api/horde/generate-image` response: image data or a base64 string. */
export type HordeGenerateImageResponse = string;
