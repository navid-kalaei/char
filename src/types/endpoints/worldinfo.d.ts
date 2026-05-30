/**
 * Request and response types for the `/api/worldinfo` endpoints (worldinfo.js).
 * Declaration-only.
 */

import type { OkResponse } from './common.js';

/** A single world info / lorebook entry. */
export type WorldInfoEntry = Record<string, any>;

/** A world info book. */
export interface WorldInfoData {
    entries: Record<string, WorldInfoEntry>;
    [key: string]: any;
}

/** POST `/api/worldinfo/list` response. */
export type WorldInfoListResponse = Array<{
    file_id: string;
    name: string;
    extensions: Record<string, any>;
}>;

/** POST `/api/worldinfo/get` */
export interface WorldInfoGetRequest {
    name: string;
}

/** POST `/api/worldinfo/get` response. */
export type WorldInfoGetResponse = WorldInfoData;

/** POST `/api/worldinfo/delete` */
export interface WorldInfoDeleteRequest {
    name: string;
}

/** POST `/api/worldinfo/import` (multipart, required file). */
export interface WorldInfoImportRequest {
    convertedData?: string;
}

/** POST `/api/worldinfo/import` response. */
export interface WorldInfoImportResponse {
    name: string;
}

/** POST `/api/worldinfo/edit` */
export interface WorldInfoEditRequest {
    name: string;
    data: WorldInfoData;
}

/** POST `/api/worldinfo/edit` response. */
export type WorldInfoEditResponse = OkResponse;
