/**
 * Request and response types for the `/api/backends/text-completions` endpoints
 * (backends/text-completions.js). Declaration-only.
 */

/** Common fields identifying a text-completion backend. */
export interface TextCompletionTarget {
    api_server: string;
    api_type: string;
}

/** POST `/api/backends/text-completions/status` */
export type TextCompletionStatusRequest = TextCompletionTarget;

/** POST `/api/backends/text-completions/status` response. */
export interface TextCompletionStatusResponse {
    result: string;
    data: Array<{ id: string; [key: string]: any }>;
}

/** POST `/api/backends/text-completions/props` */
export interface TextCompletionPropsRequest extends TextCompletionTarget {
    model?: string;
}

/** POST `/api/backends/text-completions/props` response. */
export interface TextCompletionPropsResponse {
    chat_template: string;
    chat_template_hash: string;
    [key: string]: any;
}

/** POST `/api/backends/text-completions/generate` (sampling params vary by backend). */
export interface TextCompletionGenerateRequest extends TextCompletionTarget {
    prompt: string;
    stream?: boolean;
    max_tokens?: number;
    [key: string]: any;
}

/** POST `/api/backends/text-completions/ollama/download` */
export interface OllamaDownloadRequest {
    name: string;
    api_server: string;
}

/** POST `/api/backends/text-completions/ollama/caption-image` */
export interface OllamaCaptionImageRequest {
    server_url: string;
    model: string;
    prompt: string;
    /** Base64 image. */
    image: string;
}

/** POST `/api/backends/text-completions/ollama/caption-image` response. */
export interface CaptionResponse {
    caption: string;
}

/** POST `/api/backends/text-completions/llamacpp/props` */
export interface LlamaCppPropsRequest {
    server_url: string;
}

/** POST `/api/backends/text-completions/llamacpp/slots` */
export interface LlamaCppSlotsRequest {
    server_url: string;
    action: 'erase' | 'info' | 'restore' | 'save';
    id_slot: string;
    /** Required unless `action` is `"erase"`. */
    filename?: string;
}

/** POST `/api/backends/text-completions/tabby/download` */
export interface TabbyDownloadRequest {
    api_server: string;
    [key: string]: any;
}
