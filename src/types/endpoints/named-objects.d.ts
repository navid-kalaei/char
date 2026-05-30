/**
 * Request types for the named-object save/delete endpoints:
 *   `/api/themes` (themes.js),
 *   `/api/quick-replies` (quick-replies.js),
 *   `/api/moving-ui` (moving-ui.js).
 *
 * Each of these stores a JSON object keyed by its `name` field.
 * Declaration-only.
 */

/** POST `/api/themes/save`, `/api/quick-replies/save`, `/api/moving-ui/save`. */
export interface NamedObjectSaveRequest {
    /** File name (without extension) the object is stored under. */
    name: string;
    [key: string]: any;
}

/** POST `/api/themes/delete`, `/api/quick-replies/delete`. */
export interface NamedObjectDeleteRequest {
    name: string;
}
