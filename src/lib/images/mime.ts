// The ONE magic-byte sniff for image bytes we hold in memory — PNG / JPEG /
// WebP, the set the upload forms accept and the set the store contains
// (masters are WebP since 2026-10-27; objects written before that were PNG
// and were re-encoded in place, persona bytea avatars may still be PNG).
// Pure and dependency-free so a provider module or an OG renderer can label a
// data URI truthfully without importing the validation/DB side.
export type ImageMime = "image/png" | "image/jpeg" | "image/webp";

export function imageMimeOf(b: Uint8Array): ImageMime | null {
  if (
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 // PNG \x89PNG
  )
    return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  )
    return "image/webp";
  return null;
}
