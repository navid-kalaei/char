/**
 * Request and response types for the `/api/backgrounds` endpoints (backgrounds.js).
 * Declaration-only.
 */

/** POST `/api/backgrounds/all` response. */
export interface BackgroundsAllResponse {
    images: Array<{ filename: string; isAnimated: boolean }>;
    config: { width: number; height: number };
}

/** POST `/api/backgrounds/folders` response. */
export interface BackgroundsFoldersResponse {
    folders: Array<{ id: string; name: string; thumbnailFile: string }>;
    imageFolderMap: Record<string, string[]>;
}

/** POST `/api/backgrounds/delete` */
export interface BackgroundDeleteRequest {
    bg: string;
}

/** POST `/api/backgrounds/rename` */
export interface BackgroundRenameRequest {
    old_bg: string;
    new_bg: string;
}

/** POST `/api/backgrounds/upload` (multipart) response: the saved filename. */
export type BackgroundUploadResponse = string;
