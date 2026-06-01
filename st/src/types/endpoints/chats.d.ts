/**
 * Request and response types for the `/api/chats` endpoints (chats.js).
 *
 * Declaration-only. Reference these from handlers via JSDoc, e.g.
 * `/** @type {import('../types/endpoints/chats.js').ChatSaveRequest} *\/`
 */

import type { OkResponse, ErrorFlagResponse } from './common.js';

/** A single chat message / metadata line as stored in a `.jsonl` chat file. */
export type ChatMessage = Record<string, any>;

/** POST `/api/chats/save` */
export interface ChatSaveRequest {
    /** Character avatar filename, e.g. `"MyChar.png"`. */
    avatar_url: string;
    /** The full chat, as an array of message/metadata objects. */
    chat: ChatMessage[];
    /** Chat file name without the `.jsonl` extension. */
    file_name: string;
    /** Skip the integrity check and overwrite unconditionally. */
    force?: boolean;
}

/** POST `/api/chats/save` response. */
export type ChatSaveResponse = OkResponse | { error: string };

/** POST `/api/chats/get` */
export interface ChatGetRequest {
    avatar_url: string;
    /** Chat file name without the `.jsonl` extension. Omit to just ensure the dir. */
    file_name?: string;
}

/** POST `/api/chats/get` response: the chat lines, or `{}` when none exists. */
export type ChatGetResponse = ChatMessage[] | Record<string, never>;

/** POST `/api/chats/rename` */
export interface ChatRenameRequest {
    /** Existing chat file name (with extension). */
    original_file: string;
    /** Desired new chat file name (with extension). */
    renamed_file: string;
    /** Whether the chat belongs to a group rather than a single character. */
    is_group?: boolean;
    /** Character avatar filename (required when `is_group` is falsy). */
    avatar_url?: string;
}

/** POST `/api/chats/rename` response. */
export type ChatRenameResponse = (OkResponse & { sanitizedFileName: string }) | ErrorFlagResponse;

/** POST `/api/chats/delete` */
export interface ChatDeleteRequest {
    avatar_url: string;
    /** Chat file name; the `.jsonl` extension is appended if missing. */
    chatfile: string;
}

/** POST `/api/chats/export` */
export interface ChatExportRequest {
    /** Source chat file name (with extension). */
    file: string;
    /** Character avatar filename (required when `is_group` is false). */
    avatar_url?: string;
    is_group: boolean;
    /** Target export file name (echoed back in the response message). */
    exportfilename: string;
    /** Output format. `"jsonl"` returns the raw file; otherwise a plain transcript. */
    format: 'jsonl' | string;
}

/** POST `/api/chats/export` response. */
export interface ChatExportResponse {
    message: string;
    /** Exported chat contents (present on success). */
    result?: string;
}

/** POST `/api/chats/import` (multipart upload + form fields). */
export interface ChatImportRequest {
    /** Source format hint, e.g. `"json"` or `"jsonl"`. */
    file_type: string;
    avatar_url: string;
    character_name: string;
    user_name: string;
}

/** POST `/api/chats/import` response. */
export type ChatImportResponse = { res: true; fileNames: string[] } | ErrorFlagResponse;

/** POST `/api/chats/group/import` (multipart upload). */
export type GroupChatImportResponse = { res: string } | ErrorFlagResponse;

/** Request body identifying a group chat by id (get/info/delete). */
export interface GroupChatIdRequest {
    /** Group chat id (file name without the `.jsonl` extension). */
    id: string;
}

/** POST `/api/chats/group/save` */
export interface GroupChatSaveRequest {
    id: string;
    chat: ChatMessage[];
    force?: boolean;
}

/** POST `/api/chats/search` */
export interface ChatSearchRequest {
    /** Free-text query; whitespace-split into fragments, all must match. */
    query?: string;
    /** Scope the search to a single character. */
    avatar_url?: string;
    /** Scope the search to a single group. */
    group_id?: string;
}

/** A single hit returned by `/api/chats/search`. */
export interface ChatSearchResult {
    file_name?: string;
    file_size?: string;
    message_count?: number;
    last_mes?: number | string;
    preview_message?: string;
}

/** A pinned chat descriptor sent to `/api/chats/recent`. */
export type PinnedChat = import('../../../public/scripts/welcome-screen.js').PinnedChat;

/** POST `/api/chats/recent` */
export interface ChatRecentRequest {
    /** Chats to keep pinned at the top of the results. */
    pinned?: PinnedChat[];
    /** Maximum number of (non-pinned) chats to return. */
    max?: number | string;
    /** Include chat metadata in each result entry. */
    metadata?: boolean;
}
