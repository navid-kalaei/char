/**
 * Request and response types for the `/api/settings` endpoints (settings.js).
 * Declaration-only.
 */

/** POST `/api/settings/save`: the full settings object is stored verbatim. */
export type SettingsSaveRequest = Record<string, any>;

/** POST `/api/settings/save` response. */
export type SettingsSaveResponse = { result: 'ok' } | { error: any };

/** POST `/api/settings/get` response: aggregated client settings + presets. */
export interface SettingsGetResponse {
    settings: string;
    koboldai_settings: Record<string, any>[];
    koboldai_setting_names: string[];
    world_names: string[];
    novelai_settings: Record<string, any>[];
    novelai_setting_names: string[];
    openai_settings: Record<string, any>[];
    openai_setting_names: string[];
    textgenerationwebui_presets: Record<string, any>[];
    textgenerationwebui_preset_names: string[];
    themes: Record<string, any>[];
    movingUIPresets: Record<string, any>[];
    quickReplyPresets: Record<string, any>[];
    instruct: Record<string, any>[];
    context: Record<string, any>[];
    sysprompt: Record<string, any>[];
    reasoning: Record<string, any>[];
    enable_extensions: boolean;
    enable_extensions_auto_update: boolean;
    enable_accounts: boolean;
    request_compression: {
        enabled: boolean;
        minPayloadSize: number;
        maxPayloadSize: number;
        timeout: number;
    };
}

/** POST `/api/settings/get-snapshots` response. */
export type SettingsSnapshotsResponse = Array<{
    date: number;
    name: string;
    size: number;
}>;

/** POST `/api/settings/load-snapshot` and `/api/settings/restore-snapshot`. */
export interface SettingsSnapshotRequest {
    name: string;
}

/** POST `/api/settings/load-snapshot` response: snapshot file contents. */
export type SettingsLoadSnapshotResponse = string;
