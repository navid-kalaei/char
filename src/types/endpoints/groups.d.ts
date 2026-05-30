/**
 * Request and response types for the `/api/groups` endpoints (groups.js).
 * Declaration-only.
 */

import type { OkResponse } from './common.js';

/** A persisted group definition. */
export interface Group {
    id: string;
    name?: string;
    members: string[];
    avatar_url?: any;
    allow_self_responses?: boolean;
    activation_strategy?: any;
    generation_mode?: any;
    disabled_members?: string[];
    fav?: any;
    chat_id?: string;
    chats?: string[];
    auto_mode_delay?: number;
    generation_mode_join_prefix?: string;
    generation_mode_join_suffix?: string;
    date_added?: number;
    create_date?: string;
    date_last_chat?: number;
    chat_size?: number;
}

/** POST `/api/groups/all` response. */
export type GroupAllResponse = Group[];

/** POST `/api/groups/create` (all fields optional; an id is generated). */
export type GroupCreateRequest = Partial<Omit<Group, 'id'>>;

/** POST `/api/groups/create` response: the created group. */
export type GroupCreateResponse = Group;

/** POST `/api/groups/edit` */
export interface GroupEditRequest extends Partial<Group> {
    id: string;
}

/** POST `/api/groups/edit` response. */
export type GroupEditResponse = OkResponse;

/** POST `/api/groups/delete` */
export interface GroupDeleteRequest {
    id: string;
}

/** POST `/api/groups/delete` response. */
export type GroupDeleteResponse = OkResponse;
