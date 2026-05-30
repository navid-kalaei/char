/**
 * Request and response types for the `/api/vector` endpoints (vectors.js).
 * Declaration-only.
 */

/** POST `/api/vector/query` */
export interface VectorQueryRequest {
    collectionId: string;
    searchText: string;
    topK?: number;
    threshold?: number;
    source?: string;
}

/** POST `/api/vector/query` response. */
export interface VectorQueryResponse {
    hashes: number[];
    metadata: Record<string, any>[];
}

/** POST `/api/vector/query-multi` */
export interface VectorQueryMultiRequest {
    collectionIds: string[];
    searchText: string;
    topK?: number;
    threshold?: number;
    source?: string;
}

/** POST `/api/vector/query-multi` response: results keyed by collection id. */
export type VectorQueryMultiResponse = Record<string, VectorQueryResponse>;

/** A single item to embed and store. */
export interface VectorInsertItem {
    hash: number;
    text: string;
    index: number;
}

/** POST `/api/vector/insert` */
export interface VectorInsertRequest {
    items: VectorInsertItem[];
    collectionId: string;
    source?: string;
}

/** POST `/api/vector/list` */
export interface VectorListRequest {
    collectionId: string;
    source?: string;
}

/** POST `/api/vector/list` response: stored hashes. */
export type VectorListResponse = number[];

/** POST `/api/vector/delete` */
export interface VectorDeleteRequest {
    hashes: number[];
    collectionId: string;
    source?: string;
}

/** POST `/api/vector/purge` */
export interface VectorPurgeRequest {
    collectionId: string;
}
