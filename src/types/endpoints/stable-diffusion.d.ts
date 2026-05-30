/**
 * Request and response types for the `/api/sd` (stable diffusion) endpoints
 * (stable-diffusion.js). Declaration-only.
 */

/** Common body for endpoints that target a remote SD backend. */
export interface SdEndpointRequest {
    url: string;
    auth?: string;
}

/** A model option entry returned by several SD list endpoints. */
export interface SdModelOption {
    value: string;
    text: string;
}

/** POST `/api/sd/set-model` */
export interface SdSetModelRequest extends SdEndpointRequest {
    model: string;
}

/** POST `/api/sd/generate` (generation params vary by backend). */
export interface SdGenerateRequest extends SdEndpointRequest {
    prompt?: string;
    negative_prompt?: string;
    width?: number;
    height?: number;
    steps?: number;
    cfg_scale?: number;
    [key: string]: any;
}

/** POST `/api/sd/comfy/*` requests targeting a ComfyUI backend. */
export interface SdComfyRequest {
    url: string;
}

/** POST `/api/sd/comfy/workflow` and delete-workflow. */
export interface SdComfyWorkflowRequest {
    file_name: string;
}

/** POST `/api/sd/comfy/save-workflow` */
export interface SdComfySaveWorkflowRequest {
    file_name: string;
    /** Workflow JSON serialized as a string. */
    workflow: string;
}

/** POST `/api/sd/comfy/rename-workflow` */
export interface SdComfyRenameWorkflowRequest {
    old_name: string;
    new_name: string;
}

/** POST `/api/sd/comfy/generate` and `/api/sd/comfy-runpod/generate`. */
export interface SdComfyGenerateRequest {
    url: string;
    /** Workflow / prompt JSON serialized as a string. */
    prompt: string;
}

/** Common image-output response for comfy/together/sdcpp generation. */
export interface SdImageResultResponse {
    format: string;
    /** Base64-encoded image. */
    data: string;
}

/** POST `/api/sd/together/generate` */
export interface SdTogetherGenerateRequest {
    prompt: string;
    height: number;
    width: number;
    model: string;
    steps: number;
    negative_prompt?: string;
    seed?: number;
}

/** POST `/api/sd/sdcpp/generate` */
export interface SdCppGenerateRequest {
    url: string;
    model: string;
    prompt: string;
    negative_prompt: string;
    width: number;
    height: number;
    steps: number;
    cfg_scale: number;
    seed: number;
    batch_size: number;
    sampler_name: string;
    scheduler: string;
    clip_skip?: number;
}

/** POST `/api/sd/drawthings/generate` */
export interface SdDrawThingsGenerateRequest {
    url: string;
    auth?: string;
    [key: string]: any;
}
