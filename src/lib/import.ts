import { stForCurrentUser } from "./auth/st-provision";
import { logUpstreamError } from "./upstream-error";

const ALLOWED_FILE_TYPES = new Set(["png", "json", "yaml", "yml", "charx", "byaf"]);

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
  fileType?: string
): Promise<ImportOutcome> {
  const inferred = fileType ?? extToFileType(filename);
  if (!inferred) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported file type for "${filename}". Allowed: ${[...ALLOWED_FILE_TYPES].join(", ")}`,
    };
  }

  const form = new FormData();
  const blob = new Blob([buffer as ArrayBuffer], {
    type: inferred === "png" ? "image/png" : "application/octet-stream",
  });
  form.append("avatar", blob, filename);
  form.append("file_type", inferred);
  // ST's importer respects this when present, otherwise it derives a name.
  form.append("preserved_name", filename.replace(/\.[^.]+$/, ""));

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
    return {
      ok: true,
      fileName: parsed.file_name,
      characterId: parsed.file_name.replace(/\.png$/i, ""),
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

export async function importCardFromUrl(userId: string, url: string): Promise<ImportOutcome> {
  const st = await stForCurrentUser(userId);
  const downloadRes = await st.fetch("/api/content/importURL", {
    method: "POST",
    body: { url },
  });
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
  return importCardFile(userId, buffer, downloadedName, fileType);
}
