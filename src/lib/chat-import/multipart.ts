// Reading the uploaded .jsonl files off a multipart request.
//
// `readJsonBody` (the zod body gate) is JSON-only, so multipart routes hand-validate —
// this is the house pattern from api/personas/[id]/avatar/route.ts, factored out so
// the analyze and commit routes cannot drift apart on their caps.
//
// The caps are enforced HERE, before any bytes are parsed, and they are enforced on
// what the server actually received — the browser's own checks are a courtesy to the
// user and are assumed absent for a hostile client.

import { z } from "zod";
import { MAX_FILES_PER_REQUEST, MAX_FILE_BYTES, MAX_TOTAL_BYTES, LIMIT_LABELS } from "@/lib/chat-import/limits";
import type { UploadedFile } from "@/lib/chat-import/commit";

export type FilesResult =
  | { ok: true; files: UploadedFile[]; form: FormData }
  | { ok: false; status: number; error: string };

/** The extension gate. Content is sniffed separately by the parser (`not_jsonl`). */
const JSONL_EXT = /\.jsonl$/i;

/**
 * Multipart framing (boundaries + per-part headers) inflates the body past the sum of
 * the file bytes. This slack keeps the Content-Length fast-path from rejecting a
 * request that is legitimately within MAX_TOTAL_BYTES; the exact per-file check after
 * the parse is what actually enforces the limit.
 */
const MULTIPART_OVERHEAD_ALLOWANCE = 1024 * 1024;

/**
 * Pull the `files` entries off a multipart body, enforcing count/size caps.
 *
 * Extension is checked here and CONTENT is checked by parseStChat: a file that claims
 * .jsonl but isn't line-delimited JSON is rejected as `not_jsonl` rather than
 * best-efforted into the database. We deliberately do NOT trust the browser-supplied
 * MIME type — .jsonl has no registered type and browsers send anything from
 * application/octet-stream to text/plain to "".
 */
export async function readUploadedFiles(req: Request): Promise<FilesResult> {
  // CAP BEFORE PARSE. `req.formData()` buffers the whole body to parse it, so checking
  // sizes only after it returns means we've already eaten the bytes — and an oversized
  // body makes formData() throw, which would surface as a confusing generic 400 rather
  // than an honest "too large". Content-Length is advisory (absent on a chunked
  // upload), so it's a fast path, not the only guard: the per-file checks below still
  // run, and the parser's own caps still apply.
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_TOTAL_BYTES + MULTIPART_OVERHEAD_ALLOWANCE) {
    return { ok: false, status: 413, error: `Too much data at once — the limit is ${LIMIT_LABELS.totalBytes}.` };
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    // Malformed multipart — or a body too big for the runtime to assemble. Do NOT echo
    // the parser's message; it can carry request bytes back to the caller.
    return { ok: false, status: 400, error: "Invalid form data." };
  }

  const entries = form.getAll("files").filter((e): e is File => e instanceof File);
  if (entries.length === 0) {
    return { ok: false, status: 400, error: "No files were uploaded (expected name='files')." };
  }
  if (entries.length > MAX_FILES_PER_REQUEST) {
    return { ok: false, status: 413, error: `Too many files — the limit is ${LIMIT_LABELS.files}.` };
  }

  const files: UploadedFile[] = [];
  for (const entry of entries) {
    if (!JSONL_EXT.test(entry.name)) {
      return {
        ok: false,
        status: 415,
        error: `"${entry.name}" isn't a .jsonl file. Export your chat from SillyTavern as JSONL.`,
      };
    }
    if (entry.size === 0) {
      return { ok: false, status: 400, error: `"${entry.name}" is empty.` };
    }
    // Size is checked BEFORE the bytes are pulled into memory, so an oversized upload
    // is refused rather than buffered.
    if (entry.size > MAX_FILE_BYTES) {
      return {
        ok: false,
        status: 413,
        error: `"${entry.name}" is too large — the limit is ${LIMIT_LABELS.fileBytes}.`,
      };
    }
    files.push({ filename: entry.name, bytes: new Uint8Array(await entry.arrayBuffer()) });
  }

  return { ok: true, files, form };
}

/**
 * The commit step's per-file selection list, carried as a JSON string field alongside
 * the binary parts. Validated with zod like any other boundary; unknown keys stripped.
 */
export const CommitSelectionsSchema = z.object({
  selections: z
    .array(
      z.object({
        sha256: z.string().regex(/^[a-f0-9]{64}$/, "bad digest"),
        // Shape only — ownership is proven server-side in commitFiles
        // (resolveLineageRef, which matches short_id AND userId).
        characterRef: z.string().min(1).max(200),
      })
    )
    .min(1)
    .max(MAX_FILES_PER_REQUEST),
});

export function parseSelections(form: FormData): { ok: true; selections: z.infer<typeof CommitSelectionsSchema>["selections"] } | { ok: false; error: string } {
  const raw = form.get("selections");
  if (typeof raw !== "string") return { ok: false, error: "Missing selections." };
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Malformed selections." };
  }
  const parsed = CommitSelectionsSchema.safeParse(json);
  if (!parsed.success) return { ok: false, error: "Malformed selections." };
  return { ok: true, selections: parsed.data.selections };
}
