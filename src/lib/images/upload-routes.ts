// Every door an uploaded image can come through — a PURE leaf (no imports) so
// the Drizzle schema can derive the `upload_quarantine.upload_route` CHECK from
// it (drizzle-kit loads schema files without the "@/" alias). The request
// context that carries one of these lives in upload-context.ts.
export const UPLOAD_ROUTES = [
  "persona_avatar",
  "character_avatar",
  "cast_card",
  "card_import",
  "card_import_url",
] as const;
export type UploadRoute = (typeof UPLOAD_ROUTES)[number];
