/**
 * Request and response types for the admin user endpoints
 * (`/api/users/...`, users-admin.js). All require an admin session.
 * Declaration-only.
 */

/** POST `/api/users/get` response. */
export type UsersAdminGetResponse = Array<{
    handle: string;
    name: string;
    avatar: string;
    admin: boolean;
    enabled: boolean;
    created: number;
    password: boolean;
}>;

/** Request body identifying a user by handle (disable/enable/promote/demote). */
export interface UserHandleRequest {
    handle: string;
}

/** POST `/api/users/create` */
export interface UserCreateRequest {
    handle: string;
    name: string;
    password?: string;
    admin?: boolean;
}

/** POST `/api/users/create` response: the slugified handle. */
export interface UserCreateResponse {
    handle: string;
}

/** POST `/api/users/delete` */
export interface UserDeleteRequest {
    handle: string;
    purge?: boolean;
}

/** POST `/api/users/slugify` */
export interface UserSlugifyRequest {
    text: string;
}

/** POST `/api/users/slugify` response: the slugified text. */
export type UserSlugifyResponse = string;
