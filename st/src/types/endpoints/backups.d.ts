/**
 * Request and response types for the `/api/backups` endpoints (backups.js).
 * Declaration-only.
 */

/** A chat backup descriptor. */
export interface ChatBackupInfo {
    file_name: string;
    [key: string]: any;
}

/** POST `/api/backups/chat/get` response. */
export type ChatBackupGetResponse = ChatBackupInfo[];

/** POST `/api/backups/chat/delete` and `/api/backups/chat/download`. */
export interface ChatBackupNameRequest {
    /** Sanitized backup file name (must start with the chat backups prefix). */
    name: string;
}
