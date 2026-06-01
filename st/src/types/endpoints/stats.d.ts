/**
 * Request and response types for the `/api/stats` endpoints (stats.js).
 * Declaration-only.
 */

/** Per-character usage statistics. */
export interface CharacterStats {
    total_gen_time: number;
    user_word_count: number;
    non_user_word_count: number;
    user_msg_count: number;
    non_user_msg_count: number;
    total_swipe_count: number;
    chat_size: number;
    date_last_chat: number;
    date_first_chat: number;
}

/** POST `/api/stats/get` response. */
export interface StatsGetResponse {
    [characterName: string]: CharacterStats | number;
    timestamp: number;
}

/** POST `/api/stats/update`: the full stats object to persist. */
export type StatsUpdateRequest = Record<string, any>;
