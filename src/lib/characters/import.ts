import { logUpstreamError } from "@/lib/inference/upstream-error";
import { screenUploadForCsam } from "@/lib/images/csam-screen";
import type { UploadContext } from "@/lib/images/upload-context";
import { reportError } from "@/lib/report-error";
import {
  CardSanitizeError,
  sanitizeCardJson,
  sanitizeCardPng,
  type SanitizedCard,
} from "@/lib/characters/card-sanitizer";
import { moderateCardText } from "@/lib/characters/card-moderation";
import { markImported } from "@/lib/characters/character-trust";
import { cardBodyHash } from "@/lib/characters/characters";
import { importCharacterBook } from "@/lib/lorebooks/lorebooks";
import {
  putAvatar,
  putCard,
  addPointer,
  removePointer,
  createLineage,
  deleteLineage,
} from "@/lib/characters/character-store";
import { safeFetch, SsrfError } from "@/lib/ssrf";

// PNG and JSON cards go through the sanitizer (re-encoded image + rebuilt
// metadata) and are open to every user. The remaining formats are zip- or
// yaml-based and are parsed by ST's extractors as-is, so they stay admin-only.
const SANITIZED_FILE_TYPES = new Set(["png", "json"]);
const ADMIN_ONLY_FILE_TYPES = new Set(["yaml", "yml", "charx", "byaf"]);
const ALLOWED_FILE_TYPES = new Set([...SANITIZED_FILE_TYPES, ...ADMIN_ONLY_FILE_TYPES]);

/** Byte ceiling for a card import, shared by the upload route and the URL
 *  download path so both entry points advertise and enforce the same limit. */
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

const KIB = 1024;
const importSizeError = (): string =>
  `File exceeds ${Math.round(MAX_IMPORT_BYTES / KIB / KIB)} MB limit`;

interface ImportResult {
  ok: true;
  fileName: string;
  characterId: string;
  /** The lineage's humane SHORT ref — what the caller redirects to (§10 A2),
   *  handed back by `createLineage` so no one re-reads the row to find it. */
  ref: string;
}

interface ImportError {
  ok: false;
  status: number;
  error: string;
}

export type ImportOutcome = ImportResult | ImportError;

export interface ImportOptions {
  fileType?: string;
  /** Admins may import the zip/yaml formats that bypass the sanitizer. */
  allowUnsafeFormats?: boolean;
  /**
   * Run content moderation on the sanitized card text and block on a positive
   * flag. Set for user-initiated imports (upload / URL); left off for
   * admin-reviewed copies (publish / clone).
   */
  moderate?: boolean;
  /** The request this file rode in on — recorded only if the CSAM screen
   *  matches the card's image. Required, so no import door can skip it. */
  upload: UploadContext;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function extToFileType(filename: string): string | null {
  const m = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (!m) return null;
  const ext = m[1];
  if (!ext) return null;
  return ALLOWED_FILE_TYPES.has(ext) ? ext : null;
}

function fileTypeFromContentType(contentType: string | null): string | null {
  if (!contentType) return null;
  const t = contentType.toLowerCase();
  if (t.includes("png")) return "png";
  if (t.includes("json")) return "json";
  if (t.includes("yaml") || t.includes("yml")) return "yaml";
  if (t.includes("charx") || t.includes("zip")) return "charx";
  return null;
}

function parseFilenameFromContentDisposition(value: string | null): string | null {
  if (!value) return null;
  const m =
    value.match(/filename\*=(?:UTF-8'')?([^;]+)/i) ??
    value.match(/filename="?([^";]+)"?/i);
  if (!m) return null;
  const name = m[1];
  if (name === undefined) return null;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export async function importCardFile(
  userId: string,
  buffer: ArrayBuffer | Uint8Array,
  filename: string,
  options: ImportOptions
): Promise<ImportOutcome> {
  const inferred = options.fileType ?? extToFileType(filename);
  if (!inferred) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported file type for "${filename}". Allowed: ${[...ALLOWED_FILE_TYPES].join(", ")}`,
    };
  }
  if (ADMIN_ONLY_FILE_TYPES.has(inferred) && !options.allowUnsafeFormats) {
    return {
      ok: false,
      status: 403,
      error: "Only PNG and JSON character cards can be imported.",
    };
  }

  const bytes: Uint8Array =
    buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let sanitized: SanitizedCard | null = null;

  // Untrusted PNG/JSON is decoded and re-encoded, and the card metadata is
  // rebuilt against a strict allowlist, before it reaches the store.
  if (SANITIZED_FILE_TYPES.has(inferred)) {
    try {
      sanitized =
        inferred === "png"
          ? await sanitizeCardPng(bytes)
          : sanitizeCardJson(bytes);
    } catch (err) {
      if (err instanceof CardSanitizeError) {
        return { ok: false, status: err.status, error: err.message };
      }
      logUpstreamError("import/sanitize", 500, String(err));
      return {
        ok: false,
        status: 400,
        error: "The card could not be processed — it may be malformed.",
      };
    }

    // The CSAM hash screen on the card's IMAGE (L19). The sanitizer re-encodes
    // the PNG itself rather than going through readValidatedImage, so this is
    // the second door onto the ONE screen; the upload-seam guard pins it.
    if (inferred === "png") {
      const screen = await screenUploadForCsam({
        userId,
        stored: Buffer.from(sanitized.bytes),
        original: Buffer.from(bytes),
        ctx: { ...options.upload, filename: options.upload.filename ?? filename },
      });
      if (!screen.ok) return { ok: false, status: screen.status, error: screen.message };
    }

    // Content moderation on the rebuilt text (sanitization can't catch a card
    // whose words are designed to elicit disallowed output). Fails open on
    // infra errors — only a positive flag blocks. See card-moderation.ts.
    if (options.moderate) {
      let verdict;
      try {
        verdict = await moderateCardText({ userId, text: sanitized.moderationText });
      } catch (err) {
        // moderateCardText fails OPEN only on provider INFRA failures. Every
        // other failure — a broken safety policy file, a missing active prompt
        // row, a pin absent from the catalog, a rejected platform credential, an
        // unparseable verdict — throws here and must fail CLOSED. Report it for
        // ops and refuse the import with a clean, non-leaky message — never a raw
        // 500 that could surface the config file path.
        reportError("import/moderation-config", err);
        return {
          ok: false,
          status: 503,
          error: "Import is temporarily unavailable. Please try again later.",
        };
      }
      if (!verdict.allowed) {
        return {
          ok: false,
          status: 422,
          error:
            "This card was blocked by content moderation: it appears to contain prohibited content" +
            (verdict.reason ? ` (${verdict.reason}).` : ".") +
            " It was not saved.",
        };
      }
    }

  }

  // Store the sanitized card in the content-addressed store (avatar blob + record
  // + pointer). Zip/yaml formats have no char-native parser yet, so they're
  // refused (admin-only path).
  if (!sanitized) {
    return {
      ok: false,
      status: 415,
      error: "Only PNG and JSON cards can be imported (zip/yaml formats aren't supported yet).",
    };
  }
  const avatarHash = inferred === "png" ? await putAvatar(Buffer.from(sanitized.bytes)) : null;
  const now = Date.now();
  const cardId = await putCard(
    sanitized.card,
    avatarHash,
    now,
    cardBodyHash(sanitized.card, avatarHash),
  );
  const { id: lineageId, shortId: lineageRef } = await createLineage(userId, cardId, "imported", now);
  await addPointer(userId, cardId, "imported", now);
  // Imported cards are untrusted for prompt overrides — record so the composer
  // demotes their system_prompt/PHI (see character-trust.ts). Trust is keyed by
  // LINEAGE, so the demotion is sticky across edits. This is a SECURITY
  // invariant, so fail CLOSED: if the trust mark can't be written, undo the
  // lineage + pointer rather than leave an imported card the composer would
  // treat as trusted. The shared card/avatar blob stay (GC reclaims).
  try {
    await markImported(userId, lineageId);
  } catch (err) {
    await deleteLineage(userId, lineageId).catch(() => {});
    await removePointer(userId, cardId).catch(() => {});
    logUpstreamError("import/trust", null, err);
    return { ok: false, status: 500, error: "Import failed — please try again." };
  }
  // Ingest the card's embedded world-info into a real lorebook attached to the
  // character — otherwise it stays inert (the injection path reads the relational
  // junction, never card.character_book). Best-effort: a failure here must not
  // fail an otherwise-successful import, so it's logged and swallowed.
  try {
    const cardData = asRecord(sanitized.card.data);
    await importCharacterBook(userId, lineageId, cardData.character_book, sanitized.name);
  } catch (err) {
    logUpstreamError("import/lorebook", null, err);
  }
  return { ok: true, fileName: `${cardId}.png`, characterId: lineageId, ref: lineageRef };
}

/** Buffer a response body, cancelling and returning null once it exceeds
 *  maxBytes — never trusts content-length. */
async function readBodyCapped(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function importCardFromUrl(
  userId: string,
  url: string,
  options: Pick<ImportOptions, "allowUnsafeFormats" | "moderate" | "upload">
): Promise<ImportOutcome> {
  // char fetches the remote card itself. Guard the user-supplied URL against
  // SSRF — non-http(s), private/loopback literals, hostnames that *resolve*
  // inward, and redirect hops are all re-checked by safeFetch.
  let downloadRes: Response;
  try {
    downloadRes = await safeFetch(url);
  } catch (err) {
    if (err instanceof SsrfError) {
      return { ok: false, status: 400, error: err.message };
    }
    logUpstreamError("import/url", null, err);
    return { ok: false, status: 502, error: "Couldn't reach that URL." };
  }
  if (!downloadRes.ok) {
    logUpstreamError("import/url", downloadRes.status, await downloadRes.text().catch(() => ""));
    return {
      ok: false,
      status: downloadRes.status,
      error:
        "Couldn't download a character from that URL — the site may be unsupported or unreachable.",
    };
  }
  const contentType = downloadRes.headers.get("content-type");
  const customType = downloadRes.headers.get("x-custom-content-type");
  if (customType && customType !== "character") {
    return {
      ok: false,
      status: 400,
      error: `URL is a "${customType}", not a character`,
    };
  }
  const cd = downloadRes.headers.get("content-disposition");
  const downloadedName =
    parseFilenameFromContentDisposition(cd) ??
    new URL(url).pathname.split("/").pop() ??
    "imported-card.png";
  const fileType =
    extToFileType(downloadedName) ?? fileTypeFromContentType(contentType) ?? "png";
  // Cap the download BEFORE buffering — a user-supplied URL must not be able
  // to pin an unbounded body in memory (the upload route enforces the same
  // MAX_IMPORT_BYTES before its arrayBuffer()). Content-length is checked as a
  // fast reject, but it can lie or be absent — the streamed cap is the guard.
  const declaredBytes = Number(downloadRes.headers.get("content-length"));
  if (Number.isFinite(declaredBytes) && declaredBytes > MAX_IMPORT_BYTES) {
    await downloadRes.body?.cancel().catch(() => {});
    return { ok: false, status: 413, error: importSizeError() };
  }
  const buffer = await readBodyCapped(downloadRes, MAX_IMPORT_BYTES);
  if (buffer === null) {
    return { ok: false, status: 413, error: importSizeError() };
  }
  return importCardFile(userId, buffer, downloadedName, {
    fileType,
    allowUnsafeFormats: options.allowUnsafeFormats,
    moderate: options.moderate,
    upload: { ...options.upload, filename: downloadedName, mime: contentType, sourceUrl: url },
  });
}
