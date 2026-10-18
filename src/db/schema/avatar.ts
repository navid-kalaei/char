import { customType } from "drizzle-orm/pg-core";

// The `bytea` column type, for the image bytes that still live in Postgres:
// persona avatars (`persona.avatar_blob`, personas.ts saveAvatar/readAvatar) and
// their published copies (`published_persona_version.avatar_blob`) — bytes, not
// megabytes. Character avatars moved to the blob store in 2026-10 (R2 /
// data/blobs, `<hash>.avatar`; character-store.ts putAvatar/getAvatar) once
// creator renders made them MB-scale: ~12 GB of the Postgres buffer cache and
// every pg_dump. Migration 0106 dropped `character_avatar`. Design:
// docs/roadmap/engineering/image-storage-format-and-avatar-store-2026-10-18.md.

// node-postgres already returns a Buffer for bytea and accepts a Buffer on
// write, so no fromDriver/toDriver mapping is needed — dataType is enough.
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});
