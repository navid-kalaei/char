/**
 * Shared request/response shapes reused across endpoint type definitions.
 *
 * These are declaration-only types. They are not emitted at runtime and exist
 * solely to give `request.body` / response payloads structure when annotated
 * via JSDoc `@type` casts in the endpoint handler files.
 */

/** Standard success acknowledgement returned by many mutating endpoints. */
export interface OkResponse {
    ok: true;
}

/** Generic error acknowledgement using a boolean flag. */
export interface ErrorFlagResponse {
    error: true;
}

/** Generic error acknowledgement carrying a message string. */
export interface ErrorMessageResponse {
    error: string;
}

/** Request body that identifies a character by its avatar image filename. */
export interface AvatarUrlBody {
    /** Character avatar filename, e.g. `"MyChar.png"`. */
    avatar_url: string;
}
