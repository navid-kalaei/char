/**
 * Request and response types for the `/api/backends/chat-completions` endpoints
 * (backends/chat-completions.js) and the OpenAI-compatible proxy (openai.js).
 *
 * Chat-completion requests are large, provider-specific pass-throughs; the
 * shared, commonly-read fields are typed here with an open index signature.
 * Declaration-only.
 */

/** A single chat-completion message. */
export interface ChatCompletionMessage {
    role: string;
    content: any;
    name?: string;
    [key: string]: any;
}

/** Common chat-completion generation body (extra provider fields allowed). */
export interface ChatCompletionRequest {
    chat_completion_source?: string;
    model: string;
    messages: ChatCompletionMessage[];
    max_tokens?: number;
    temperature?: number;
    top_p?: number;
    top_k?: number;
    stream?: boolean;
    tools?: any[];
    json_schema?: Record<string, any>;
    reverse_proxy?: string;
    proxy_password?: string;
    [key: string]: any;
}

/**
 * POST `/api/backends/chat-completions/generate` response.
 * Either streamed SSE (when `stream` is true) or an OpenAI-shaped object.
 */
export interface ChatCompletionResponse {
    choices?: any[];
    [key: string]: any;
}

/** POST `/api/backends/chat-completions/status` */
export interface ChatCompletionStatusRequest {
    chat_completion_source?: string;
    reverse_proxy?: string;
    proxy_password?: string;
    [key: string]: any;
}

/** POST `/api/backends/chat-completions/bias` */
export interface ChatCompletionBiasRequest {
    model?: string;
    [key: string]: any;
}
