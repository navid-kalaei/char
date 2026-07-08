// Shared avatar upload validation. Client-declared MIME types are attacker-
// controlled, so we check the actual magic bytes: an arbitrary file must never be
// stored and served from our own origin as an image. Used by every avatar upload
// route (personas + character create/edit) so the allowlist can't drift.

// Magic-byte allowlist: PNG / JPEG / WebP (the set the avatar forms accept).
export function looksLikeImage(b: Uint8Array): boolean {
  if (
    b.length >= 8 &&
    b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 // PNG \x89PNG
  )
    return true;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return true; // JPEG
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && // RIFF
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 // WEBP
  )
    return true;
  return false;
}

export type ImageValidation =
  | { ok: true; bytes: Buffer }
  | { ok: false; status: 413 | 415; message: string };

/**
 * Read an uploaded avatar File into a Buffer, enforcing the size cap (413) and
 * the magic-byte image check (415). Callers handle field-presence / emptiness
 * (which differ per route); this owns the size + content-type gate. A Blob's
 * bytes can be read more than once, so callers may still forward the File.
 */
export async function readValidatedImage(
  file: File,
  maxBytes: number,
): Promise<ImageValidation> {
  if (file.size > maxBytes) {
    return {
      ok: false,
      status: 413,
      message: `Avatar exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`,
    };
  }
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!looksLikeImage(bytes)) {
    return { ok: false, status: 415, message: "Avatar must be a PNG, JPEG, or WebP image" };
  }
  return { ok: true, bytes };
}
