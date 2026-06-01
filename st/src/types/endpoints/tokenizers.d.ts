/**
 * Request and response types for the `/api/tokenizers` endpoints (tokenizers.js).
 * Declaration-only.
 */

/**
 * POST `/api/tokenizers/<model>/encode` for the local tokenizers
 * (llama, nerdstash, nerdstash_v2, mistral, yi, gemma, jamba, gpt2, claude,
 * llama3, qwen2, command-r, command-a, nemo, deepseek).
 */
export interface TokenizerEncodeRequest {
    text?: string;
}

/** Local encode response. */
export interface TokenizerEncodeResponse {
    ids: number[];
    count: number;
    chunks: string[];
}

/** POST `/api/tokenizers/<model>/decode` for the local tokenizers. */
export interface TokenizerDecodeRequest {
    ids?: number[];
}

/** Local decode response. */
export interface TokenizerDecodeResponse {
    text: string;
    chunks: string[];
}

/** POST `/api/tokenizers/openai/encode` (with optional `model` query param). */
export interface OpenAiTokenizerEncodeRequest {
    text: string;
}

/** OpenAI encode response. */
export interface OpenAiTokenizerEncodeResponse {
    ids: number[];
    count: number;
    chunks: string[];
}

/** POST `/api/tokenizers/openai/decode` (with optional `model` query param). */
export interface OpenAiTokenizerDecodeRequest {
    ids: number[];
}

/** OpenAI decode response. */
export interface OpenAiTokenizerDecodeResponse {
    text: string;
}

/** POST `/api/tokenizers/openai/count`: an array of message objects. */
export type OpenAiTokenizerCountRequest = Array<Record<string, any>>;

/** OpenAI count response. */
export interface OpenAiTokenizerCountResponse {
    token_count: number;
}
