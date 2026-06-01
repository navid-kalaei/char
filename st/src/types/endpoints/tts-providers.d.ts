/**
 * Request types for the TTS provider endpoints:
 *   `/api/azure` (azure.js),
 *   `/api/volcengine` (volcengine.js),
 *   `/api/minimax` (minimax.js).
 * Declaration-only.
 */

/** POST `/api/azure/list` */
export interface AzureListRequest {
    region: string;
}

/** POST `/api/azure/generate` (responds with an audio/ogg buffer). */
export interface AzureGenerateRequest {
    text: string;
    voice: string;
    region: string;
}

/** POST `/api/volcengine/generate-voice` (responds with an audio buffer). */
export interface VolcengineGenerateVoiceRequest {
    resource_id: string;
    text: string;
    voice_speaker: string;
    provider_endpoint?: string;
    speed?: string | number;
}

/** POST `/api/minimax/generate-voice` (responds with an audio buffer or error). */
export interface MinimaxGenerateVoiceRequest {
    text: string;
    voiceId: string;
    apiHost?: string;
    model?: string;
    speed?: number;
    volume?: number;
    pitch?: number;
    audioSampleRate?: number;
    bitrate?: number;
    format?: string;
    language?: string;
}
