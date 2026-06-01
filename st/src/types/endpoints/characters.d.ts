/**
 * Request and response types for the `/api/characters` endpoints (characters.js).
 *
 * Declaration-only. These document the HTTP signatures and are not wired into
 * the handlers; reference them from JSDoc when helpful.
 */

import type { AvatarUrlBody, ErrorFlagResponse } from './common.js';

/** Editable fields shared by character create / edit requests. */
export interface CharacterFields {
    ch_name: string;
    description?: string;
    personality?: string;
    scenario?: string;
    first_mes?: string;
    mes_example?: string;
    creator_notes?: string;
    system_prompt?: string;
    post_history_instructions?: string;
    talkativeness?: number;
    fav?: string | boolean;
    creator?: string;
    tags?: string | string[];
    character_version?: string;
    depth_prompt_prompt?: string;
    depth_prompt_depth?: number;
    depth_prompt_role?: string;
    world?: string;
    extensions?: string;
}

/** Avatar crop rectangle passed via the `crop` query parameter. */
export interface CropQuery {
    x: number;
    y: number;
    width: number;
    height: number;
    want_resize?: boolean;
}

/** POST `/api/characters/create` (multipart, optional avatar file). */
export interface CharacterCreateRequest extends CharacterFields {
    file_name?: string;
}

/** POST `/api/characters/create` response: the saved avatar filename. */
export type CharacterCreateResponse = string;

/** POST `/api/characters/rename` */
export interface CharacterRenameRequest extends AvatarUrlBody {
    new_name: string;
}

/** POST `/api/characters/rename` response. */
export interface CharacterRenameResponse {
    avatar: string;
}

/** POST `/api/characters/edit` (multipart, optional avatar file). */
export interface CharacterEditRequest extends CharacterFields, AvatarUrlBody {
    chat: string;
    create_date: string;
}

/** POST `/api/characters/edit-avatar` (multipart, required image file). */
export type CharacterEditAvatarRequest = AvatarUrlBody;

/** POST `/api/characters/edit-attribute` */
export interface CharacterEditAttributeRequest extends AvatarUrlBody {
    ch_name: string;
    field: string;
    value: any;
}

/** POST `/api/characters/merge-attributes` (single character mode). */
export interface CharacterMergeSingleRequest {
    avatar: string;
    [key: string]: any;
}

/** POST `/api/characters/merge-attributes` (bulk mode). */
export interface CharacterMergeBulkRequest {
    /** Avatar filenames to update; empty array means all characters. */
    avatars: string[];
    data: Record<string, any>;
    filter?: { path?: string };
}

/** Bulk merge response. */
export interface CharacterMergeBulkResponse {
    updated: string[];
    skipped: string[];
    failed: string[];
}

/** POST `/api/characters/delete` */
export interface CharacterDeleteRequest extends AvatarUrlBody {
    delete_chats?: boolean;
}

/** POST `/api/characters/all` response: every character card. */
export type CharacterAllResponse = Record<string, any>[];

/** POST `/api/characters/get` */
export type CharacterGetRequest = AvatarUrlBody;

/** POST `/api/characters/get` response: a single character card. */
export type CharacterGetResponse = Record<string, any> | ErrorFlagResponse;

/** POST `/api/characters/chats` */
export interface CharacterChatsRequest extends AvatarUrlBody {
    simple?: boolean;
    metadata?: boolean;
}

/** POST `/api/characters/import` (multipart, required file). */
export interface CharacterImportRequest {
    file_type: 'yaml' | 'yml' | 'json' | 'png' | 'charx' | 'byaf' | string;
    preserved_name?: string;
}

/** POST `/api/characters/import` response. */
export type CharacterImportResponse = { file_name: string } | ErrorFlagResponse;

/** POST `/api/characters/duplicate` */
export type CharacterDuplicateRequest = AvatarUrlBody;

/** POST `/api/characters/duplicate` response. */
export type CharacterDuplicateResponse = { path: string } | ErrorFlagResponse;

/** POST `/api/characters/export` */
export interface CharacterExportRequest extends AvatarUrlBody {
    format: 'png' | 'json';
}

/** POST `/api/characters/export` response: the exported file as a buffer. */
export type CharacterExportResponse = Buffer;
