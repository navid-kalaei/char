/**
 * Request and response types for the public user endpoints
 * (`/api/users/...`, users-public.js). Declaration-only.
 */

/** POST `/api/users/list` response (204 when discreet login is enabled). */
export type UsersListResponse = Array<{
    handle: string;
    name: string;
    created: number;
    avatar: string;
    password: boolean;
}>;

/** POST `/api/users/login` */
export interface UserLoginRequest {
    handle: string;
    password?: string;
}

/** POST `/api/users/login` response. */
export type UserLoginResponse = { handle: string } | { error: string };

/** POST `/api/users/recover-step1` */
export interface UserRecoverStep1Request {
    handle: string;
}

/** POST `/api/users/recover-step2` */
export interface UserRecoverStep2Request {
    handle: string;
    code: string;
    newPassword?: string;
}
