/**
 * Request and response types for the `/api/extra/classify` endpoints (classify.js).
 * Declaration-only.
 */

/** POST `/api/extra/classify/labels` response. */
export interface ClassifyLabelsResponse {
    labels: string[];
}

/** POST `/api/extra/classify` */
export interface ClassifyRequest {
    text: string;
}

/** POST `/api/extra/classify` response (sorted by score, descending). */
export interface ClassifyResponse {
    classification: Array<{ label: string; score: number }>;
}
