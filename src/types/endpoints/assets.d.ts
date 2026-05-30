/**
 * Request and response types for the `/api/assets` endpoints (assets.js).
 * Declaration-only.
 */

/** POST `/api/assets/get` response: assets grouped by category. */
export interface AssetsGetResponse {
    bgm: string[];
    ambient: string[];
    blip: string[];
    live2d: string[];
    vrm: { model: string[]; animation: string[] };
    character: string[];
    temp: string[];
}

/** POST `/api/assets/download` */
export interface AssetDownloadRequest {
    url: string;
    category: string;
    filename: string;
}

/** POST `/api/assets/delete` */
export interface AssetDeleteRequest {
    category: string;
    filename: string;
}

/** POST `/api/assets/character` query params. */
export interface AssetCharacterQuery {
    name: string;
    category: string;
}

/** POST `/api/assets/character` response: asset paths. */
export type AssetCharacterResponse = string[];
