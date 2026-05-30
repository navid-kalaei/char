/**
 * Request and response types for the `/api/data-maid` endpoints (data-maid.js).
 * Declaration-only.
 */

/** A single sanitized record in a data-maid report. */
export interface DataMaidRecord {
    name: string;
    hash: string;
    parent?: string;
    size?: number;
    mtime?: number;
}

/** The sanitized report payload. */
export interface DataMaidReport {
    images: DataMaidRecord[];
    files: DataMaidRecord[];
    chats: DataMaidRecord[];
    groupChats: DataMaidRecord[];
    avatarThumbnails: DataMaidRecord[];
    backgroundThumbnails: DataMaidRecord[];
    personaThumbnails: DataMaidRecord[];
    chatBackups: DataMaidRecord[];
    settingsBackups: DataMaidRecord[];
}

/** POST `/api/data-maid/report` response. */
export interface DataMaidReportResponse {
    report: DataMaidReport;
    token: string;
}

/** POST `/api/data-maid/finalize` */
export interface DataMaidFinalizeRequest {
    token: string;
}

/** GET `/api/data-maid/view` query params. */
export interface DataMaidViewQuery {
    token: string;
    hash: string;
}

/** POST `/api/data-maid/delete` */
export interface DataMaidDeleteRequest {
    token: string;
    hashes: string[];
}
