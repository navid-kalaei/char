/**
 * Request and response types for the `/api/extensions` endpoints (extensions.js).
 * Declaration-only.
 */

/** POST `/api/extensions/install` */
export interface ExtensionInstallRequest {
    url: string;
    global?: boolean;
    branch?: string;
}

/** POST `/api/extensions/install` response. */
export interface ExtensionInstallResponse {
    version: string;
    author: string;
    display_name: string;
    extensionPath: string;
    folderName: string;
}

/** POST `/api/extensions/update` */
export interface ExtensionUpdateRequest {
    extensionName: string;
    global?: boolean;
}

/** POST `/api/extensions/update` response. */
export interface ExtensionUpdateResponse {
    shortCommitHash: string;
    extensionPath: string;
    isUpToDate: boolean;
    remoteUrl: string;
}

/** POST `/api/extensions/branches` and `/version`. */
export interface ExtensionNameRequest {
    extensionName: string;
    global?: boolean;
}

/** POST `/api/extensions/branches` response. */
export type ExtensionBranchesResponse = Array<{
    current: boolean;
    commit: string;
    name: string;
    label: string;
}>;

/** POST `/api/extensions/switch` */
export interface ExtensionSwitchRequest {
    extensionName: string;
    branch: string;
    global?: boolean;
}

/** POST `/api/extensions/move` */
export interface ExtensionMoveRequest {
    extensionName: string;
    source: string;
    destination: string;
}

/** POST `/api/extensions/version` response. */
export interface ExtensionVersionResponse {
    currentBranchName: string;
    currentCommitHash: string;
    isUpToDate: boolean;
    remoteUrl: string;
}

/** GET `/api/extensions/discover` response. */
export type ExtensionDiscoverResponse = Array<{
    type: 'system' | 'local' | 'global';
    name: string;
}>;
