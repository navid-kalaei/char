/**
 * Request and response types for the `/api/image-metadata` endpoints
 * (image-metadata.js). Declaration-only.
 */

import type { OkResponse } from './common.js';

/** An image metadata folder descriptor. */
export interface ImageFolder {
    id: string;
    name: string;
    thumbnailFile: string;
}

/** Metadata stored for a single image. */
export type ImageMetadata = Record<string, any>;

/** POST `/api/image-metadata/folders/get` response. */
export type ImageFoldersGetResponse = ImageFolder[];

/** POST `/api/image-metadata/folders/create` */
export interface ImageFolderCreateRequest {
    name: string;
}

/** POST `/api/image-metadata/folders/set-thumbnails` */
export interface ImageFolderSetThumbnailsRequest {
    updates: Array<{ id: string; thumbnailFile: string }>;
}

/** POST `/api/image-metadata/folders/update` */
export interface ImageFolderUpdateRequest {
    id: string;
    name?: string;
    thumbnailFile?: string;
}

/** POST `/api/image-metadata/folders/delete` */
export interface ImageFolderDeleteRequest {
    id: string;
}

/** POST `/api/image-metadata/folders/assign` and `/unassign`. */
export interface ImageFolderAssignRequest {
    id: string;
    paths: string[];
}

/** POST `/api/image-metadata` (single path or batch). */
export interface ImageMetadataRequest {
    path?: string;
    paths?: string[];
    type?: string;
}

/** POST `/api/image-metadata` response. */
export type ImageMetadataResponse =
    | ImageMetadata
    | Record<string, ImageMetadata | { error: string }>;

/** POST `/api/image-metadata/all` */
export interface ImageMetadataAllRequest {
    prefix?: string;
}

/** POST `/api/image-metadata/all` response. */
export interface ImageMetadataAllResponse {
    version: number;
    images: Record<string, any>;
    folders: ImageFolder[];
}

/** POST `/api/image-metadata/cleanup` response. */
export interface ImageMetadataCleanupResponse {
    removed: string[];
    count: number;
}

/** Generic `{ ok: boolean }` acknowledgement used by folder mutations. */
export type ImageMetadataOkResponse = OkResponse;
