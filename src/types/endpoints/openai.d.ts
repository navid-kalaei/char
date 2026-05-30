/**
 * Request and response types for the OpenAI-compatible endpoints (openai.js),
 * e.g. `/api/openai/...`. These proxy chat-completion style requests; reuse the
 * shared chat-completion shapes. Declaration-only.
 */

export type {
    ChatCompletionMessage,
    ChatCompletionRequest,
    ChatCompletionResponse,
} from './backends-chat-completions.js';
