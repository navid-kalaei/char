/**
 * Request and response types for the `/api/speech` endpoints (speech.js).
 * Declaration-only.
 */

/** POST `/api/speech/recognize` */
export interface SpeechRecognizeRequest {
    /** Base64-encoded WAV audio. */
    audio: string;
    model?: string;
    lang?: string;
}

/** POST `/api/speech/recognize` response. */
export interface SpeechRecognizeResponse {
    text: string;
}

/** POST `/api/speech/synthesize` (responds with an audio/wav buffer). */
export interface SpeechSynthesizeRequest {
    text: string;
    model: string;
    /** Base64-encoded speaker embeddings (optional data: URI prefix). */
    speaker?: string;
}

/** POST `/api/speech/pollinations/voices` */
export interface PollinationsVoicesRequest {
    model?: string;
}

/** POST `/api/speech/pollinations/generate` (responds with an audio buffer). */
export interface PollinationsGenerateRequest {
    text: string;
    model?: string;
    voice?: string;
}

/** POST `/api/speech/elevenlabs/synthesize` (responds with an audio buffer). */
export interface ElevenLabsSynthesizeRequest {
    voiceId: string;
    /** TTS settings object forwarded to ElevenLabs. */
    request: Record<string, any>;
}

/** POST `/api/speech/elevenlabs/history-audio` (responds with an audio buffer). */
export interface ElevenLabsHistoryAudioRequest {
    historyItemId: string;
}

/** POST `/api/speech/elevenlabs/voices/add` (multipart form data). */
export interface ElevenLabsVoicesAddRequest {
    name?: string;
    description?: string;
    labels?: string;
    /** Base64 data URIs of audio files. */
    files?: string[];
}

/** POST `/api/speech/elevenlabs/recognize` (multipart with audio file). */
export interface ElevenLabsRecognizeRequest {
    model: string;
}
