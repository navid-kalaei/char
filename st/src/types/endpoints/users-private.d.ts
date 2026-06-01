/**
 * Request and response types for the authenticated user endpoints
 * (`/api/users/...`, users-private.js). Declaration-only.
 */

/** GET `/api/users/me` response. */
export interface UserMeResponse {
    handle: string;
    name: string;
    avatar: string;
    admin: boolean;
    password: boolean;
    created: number;
}

/** POST `/api/users/change-avatar` */
export interface UserChangeAvatarRequest {
    handle: string;
    /** Data URL of the new avatar, or empty string to clear it. */
    avatar: string;
}

/** POST `/api/users/change-password` */
export interface UserChangePasswordRequest {
    handle: string;
    oldPassword?: string;
    newPassword?: string;
}

/** POST `/api/users/backup` (responds with a file download). */
export interface UserBackupRequest {
    handle: string;
}

/** POST `/api/users/reset-settings` */
export interface UserResetSettingsRequest {
    password: string;
}

/** POST `/api/users/change-name` */
export interface UserChangeNameRequest {
    name: string;
    handle: string;
}

/** POST `/api/users/reset-step2` */
export interface UserResetStep2Request {
    code: string;
    password?: string;
}
