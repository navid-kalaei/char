/**
 * Request and response types for the `/api/presets` endpoints (presets.js).
 * Declaration-only.
 */

/** POST `/api/presets/save` */
export interface PresetSaveRequest {
    name: string;
    preset: Record<string, any>;
    apiId: string;
}

/** POST `/api/presets/save` response. */
export interface PresetSaveResponse {
    name: string;
}

/** POST `/api/presets/delete` */
export interface PresetDeleteRequest {
    name: string;
    apiId: string;
}

/** POST `/api/presets/restore` */
export interface PresetRestoreRequest {
    apiId: string;
    name: string;
}

/** POST `/api/presets/restore` response. */
export interface PresetRestoreResponse {
    isDefault: boolean;
    preset: Record<string, any>;
}
