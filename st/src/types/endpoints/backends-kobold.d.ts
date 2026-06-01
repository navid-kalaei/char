/**
 * Request and response types for the `/api/backends/kobold` endpoints
 * (backends/kobold.js). Declaration-only.
 */

/** POST `/api/backends/kobold/generate` (sampling params vary). */
export interface KoboldGenerateRequest {
    api_server: string;
    prompt: string;
    max_context_length: number;
    max_length: number;
    streaming?: boolean;
    can_abort?: boolean;
    gui_settings?: boolean;
    rep_pen?: number;
    rep_pen_range?: number;
    rep_pen_slope?: number;
    temperature?: number;
    tfs?: number;
    top_a?: number;
    top_k?: number;
    top_p?: number;
    min_p?: number;
    typical?: number;
    sampler_order?: number[];
    singleline?: boolean;
    use_default_badwordsids?: boolean;
    mirostat?: number;
    mirostat_eta?: number;
    mirostat_tau?: number;
    grammar?: string;
    sampler_seed?: number;
    stop_sequence?: string | string[];
    [key: string]: any;
}

/** POST `/api/backends/kobold/status` */
export interface KoboldStatusRequest {
    api_server: string;
}

/** POST `/api/backends/kobold/status` response. */
export interface KoboldStatusResponse {
    koboldUnitedVersion: string;
    koboldCppVersion: string;
    model: string;
}

/** POST `/api/backends/kobold/transcribe-audio` (multipart). */
export interface KoboldTranscribeRequest {
    server: string;
}

/** POST `/api/backends/kobold/embed` */
export interface KoboldEmbedRequest {
    server: string;
    items: string[];
}

/** POST `/api/backends/kobold/embed` response. */
export interface KoboldEmbedResponse {
    model: string;
    embeddings: number[][];
}
