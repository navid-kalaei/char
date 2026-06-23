import { stForCurrentUser } from "./auth/st-provision";
import { logUpstreamError } from "./upstream-error";
import {
  CardSanitizeError,
  sanitizeCardJson,
  sanitizeCardPng,
  sanitizeImportFilename,
  type SanitizedCard,
} from "./card-sanitizer";
import { moderateCardText } from "./card-moderation";
import { markImported } from "./character-trust";
import { readEffectiveSettings } from "./settings";
import { nativeCharacters } from "./decouple-flags";
import { putAvatar, putCard, addPointer } from "./character-store";
import { checkPublicUrl } from "./ssrf";

// PNG and JSON cards go through the sanitizer (re-encoded image + rebuilt
// metadata) and are open to every user. The remaining formats are zip- or
// yaml-based and are parsed by ST's extractors as-is, so they stay admin-only.
const SANITIZED_FILE_TYPES = new Set(["png", "json"]);
const ADMIN_ONLY_FILE_TYPES = new Set(["yaml", "yml", "charx", "byaf"]);
const ALLOWED_FILE_TYPES = new Set([...SANITIZED_FILE_TYPES, ...ADMIN_ONLY_FILE_TYPES]);

interface ImportResult {
  ok: true;
  fileName: string;
  characterId: string;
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
}

function extToFileType(filename: string): string | null {
  const m = filename.toLowerCase().match(/\.([a-z0-9]+)$/);
  if (!m) return null;
  const ext = m[1];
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
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export async function importCardFile(
  userId: string,
  buffer: ArrayBuffer | Uint8Array,
  filename: string,
  options: ImportOptions = {}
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

  let bytes: Uint8Array =
    buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let safeName = sanitizeImportFilename(filename, inferred);
  let sanitized: SanitizedCard | null = null;

  // Untrusted PNG/JSON never reaches ST as uploaded: the image is decoded and
  // re-encoded, and the card metadata is rebuilt against a strict allowlist.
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

    // Content moderation on the rebuilt text (sanitization can't catch a card
    // whose words are designed to elicit disallowed output). Fails open on
    // infra errors — only a positive flag blocks. See card-moderation.ts.
    if (options.moderate) {
      const settings = await readEffectiveSettings(userId);
      const verdict = await moderateCardText({
        userId,
        connection: settings.connection,
        text: sanitized.moderationText,
      });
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

    bytes = sanitized.bytes;
    // The card's name becomes the upload filename — scrub path/filesystem
    // metacharacters rather than trusting ST's own sanitizer with them.
    const nameForFile = sanitized.name.replace(/[/\\:*?"<>|]/g, "-").trim();
    safeName = sanitizeImportFilename(`${nameForFile}.${inferred}`, inferred);
  }

  // Phase 4d: store the sanitized card char-native (avatar blob + record +
  // pointer) instead of POSTing to ST. Zip/yaml formats have no char-native
  // parser yet, so they're refused in native mode (admin-only path).
  if (nativeCharacters()) {
    if (!sanitized) {
      return {
        ok: false,
        status: 415,
        error: "Only PNG and JSON cards can be imported (zip/yaml formats aren't supported yet).",
      };
    }
    const avatarHash = inferred === "png" ? await putAvatar(Buffer.from(sanitized.bytes)) : null;
    const now = Date.now();
    const cardId = await putCard(sanitized.card, avatarHash, now);
    await addPointer(userId, cardId, "imported", now);
    // Imported cards are untrusted for prompt overrides — record so the composer
    // demotes their system_prompt/PHI (see character-trust.ts). Best-effort.
    await markImported(userId, cardId).catch(() => {});
    return { ok: true, fileName: `${cardId}.png`, characterId: cardId };
  }

  const form = new FormData();
  const blob = new Blob([bytes as unknown as ArrayBuffer], {
    type: inferred === "png" ? "image/png" : "application/octet-stream",
  });
  form.append("avatar", blob, safeName);
  form.append("file_type", inferred);
  // ST's importer respects this when present, otherwise it derives a name.
  form.append("preserved_name", safeName.replace(/\.[^.]+$/, ""));

  const st = await stForCurrentUser(userId);
  const res = await st.fetch("/api/characters/import", {
    method: "POST",
    body: form,
  });
  const text = await res.text();
  if (!res.ok) {
    logUpstreamError("import/card", res.status, text);
    return {
      ok: false,
      status: res.status,
      error: "The card could not be imported — it may be malformed or an unsupported format.",
    };
  }
  try {
    const parsed = JSON.parse(text) as { file_name?: string; error?: boolean };
    if (parsed.error || !parsed.file_name) {
      return {
        ok: false,
        status: 502,
        error: "The importer rejected the card — it may be malformed.",
      };
    }
    const characterId = parsed.file_name.replace(/\.png$/i, "");
    // Imported cards are untrusted for prompt overrides — record so the composer
    // demotes their system_prompt/PHI (see character-trust.ts). Best-effort.
    await markImported(userId, characterId).catch(() => {});
    return {
      ok: true,
      fileName: parsed.file_name,
      characterId,
    };
  } catch {
    logUpstreamError("import/card", res.status, text);
    return {
      ok: false,
      status: 502,
      error: "The importer returned an unexpected response. Try again.",
    };
  }
}

export async function importCardFromUrl(
  userId: string,
  url: string,
  options: Pick<ImportOptions, "allowUnsafeFormats" | "moderate"> = {}
): Promise<ImportOutcome> {
  let downloadRes: Response;
  if (nativeCharacters()) {
    // Phase 4d: char fetches the remote card itself (no ST). Guard the
    // user-supplied URL against SSRF (private/loopback/non-http).
    const checked = checkPublicUrl(url);
    if ("error" in checked) return { ok: false, status: 400, error: checked.error };
    try {
      downloadRes = await fetch(checked.url, { redirect: "follow" });
    } catch (err) {
      logUpstreamError("import/url", null, err);
      return { ok: false, status: 502, error: "Couldn't reach that URL." };
    }
  } else {
    const st = await stForCurrentUser(userId);
    downloadRes = await st.fetch("/api/content/importURL", { method: "POST", body: { url } });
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
  const buffer = new Uint8Array(await downloadRes.arrayBuffer());
  return importCardFile(userId, buffer, downloadedName, {
    fileType,
    allowUnsafeFormats: options.allowUnsafeFormats,
    moderate: options.moderate,
  });
}
