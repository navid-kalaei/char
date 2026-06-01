/**
 * Request and response types for the `/api/search` endpoints (search.js).
 * Declaration-only.
 */

/** POST `/api/search/serpapi` */
export interface SerpApiSearchRequest {
    query: string;
}

/** POST `/api/search/transcript` */
export interface TranscriptRequest {
    /** YouTube video id. */
    id: string;
    lang?: string;
    json?: boolean;
}

/** POST `/api/search/transcript` response when `json` is true. */
export interface TranscriptJsonResponse {
    transcript: string;
    html?: string;
}

/** POST `/api/search/searxng` (responds with HTML). */
export interface SearxngRequest {
    baseUrl: string;
    query: string;
    preferences?: string;
    categories?: string;
}

/** POST `/api/search/tavily` */
export interface TavilyRequest {
    query: string;
    include_images?: boolean;
}

/** POST `/api/search/koboldcpp` */
export interface KoboldCppSearchRequest {
    query: string;
    url: string;
}

/** POST `/api/search/serper` */
export interface SerperRequest {
    query: string;
    images?: boolean;
}

/** POST `/api/search/zai` */
export interface ZaiSearchRequest {
    query: string;
}

/** POST `/api/search/visit` */
export interface VisitRequest {
    /** http/https URL (no ports, no raw IPs). */
    url: string;
    /** Defaults to true; when true the response is HTML. */
    html?: boolean;
}
