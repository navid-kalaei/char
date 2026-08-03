// Hard caps for SillyTavern chat import. EVERY cap lives here and is imported —
// never re-typed at a call site (fragility rule 3: single-source constants). The
// client imports the same constants to pre-filter a hopeless drop, but that is
// UX ONLY: the server re-enforces every one of these against the raw bytes, so a
// crafted request that skips the browser gains nothing.
//
// The caps are checked BEFORE the file is parsed, so a hostile file is rejected
// on its size/shape rather than OOM-ing us mid-parse.

import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";

/** Max `.jsonl` files accepted in one analyze/commit request. */
export const MAX_FILES_PER_REQUEST = 20;

/** Max bytes for a single `.jsonl`. The largest real ST chat measured (a 1023-message
 *  roleplay with swipes + reasoning payloads) is ~4.3 MB, so this is ~2x the worst
 *  real case without admitting an arbitrarily large upload. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** Max summed bytes across all files in one request. A whole real SillyTavern chats
 *  directory — 251 conversations — measured 15.4 MB, so a typical migration fits in
 *  one request; a bigger one is done in batches. MUST stay under
 *  MAX_REQUEST_BODY_BYTES (see below), which is the hard platform ceiling. */
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

/**
 * The HARD platform ceiling on a request body, and the reason the two caps above are
 * what they are.
 *
 * Because this app has middleware (`src/proxy.ts`), Next BUFFERS the request body
 * before the route handler sees it, capped by `experimental.proxyClientMaxBodySize`
 * (renamed from `middlewareClientMaxBodySize` in Next 16, and NOT a root-level key —
 * put it at the root and Next drops it with a warning, silently restoring the
 * default) — which defaults to 10 MB and, past that, TRUNCATES the body ("Only the
 * first 10MB will be
 * available"). A truncated multipart body then fails to parse, so we fail closed
 * rather than importing a half-file — but a cap we advertise and cannot honour is a
 * lie, so the app's caps are sized to fit underneath this one.
 *
 * This value is mirrored in `next.config.mjs` (which cannot import TypeScript).
 * `npm run test:body-ceiling` (scripts/body-ceiling-guard.ts, part of test:guards)
 * fails if the two stop matching — and also if the config key stops being one Next
 * actually reads, which is the failure that silently restores the 10 MB default.
 */
export const MAX_REQUEST_BODY_BYTES = 24 * 1024 * 1024;
export const MAX_REQUEST_BODY_CONFIG = "24mb";

/** Max lines we will even look at in one file (header + messages + blanks). */
export const MAX_LINES = 50_000;

/** Max bytes on any single line. A single enormous line is the classic way to
 *  blow up a line-oriented parser; we reject the file rather than truncate it. */
export const MAX_LINE_BYTES = 2 * 1024 * 1024;

/** Max messages stored from one chat. */
export const MAX_MESSAGES_PER_CHAT = 20_000;

/** Max alternates kept per message (ST's `swipes[]`). */
export const MAX_SWIPES_PER_MESSAGE = 64;

/** Max characters of a single message body (`mes`). DERIVED from the shared
 *  MAX_MESSAGE_CHARS (which the card sanitizer and the live chat path also use) —
 *  it used to be a hand-kept copy of the sanitizer's MAX_LONG_TEXT, which is the
 *  trap fragility rule 3 exists to close. Longer content is rejected, not silently
 *  truncated — a truncated roleplay message is data loss the user never asked for. */
export const MAX_CONTENT_CHARS = MAX_MESSAGE_CHARS;

/** Max characters of a chat title (derived from the sanitized filename). */
export const MAX_TITLE_CHARS = 200;

/** Max characters of the author's note lifted from `chat_metadata.note_prompt`. */
export const MAX_AUTHORS_NOTE_CHARS = 10_000;

/** Human-readable cap descriptions, for the 4xx body and the review screen. Keeps
 *  the wording in one place so the API and the UI can't drift apart. */
export const LIMIT_LABELS = {
  files: `${MAX_FILES_PER_REQUEST} files`,
  fileBytes: `${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB per file`,
  totalBytes: `${Math.round(MAX_TOTAL_BYTES / 1024 / 1024)} MB total`,
  lines: `${MAX_LINES.toLocaleString("en-US")} lines`,
  lineBytes: `${Math.round(MAX_LINE_BYTES / 1024 / 1024)} MB per line`,
  messages: `${MAX_MESSAGES_PER_CHAT.toLocaleString("en-US")} messages`,
  contentChars: `${MAX_CONTENT_CHARS.toLocaleString("en-US")} characters per message`,
} as const;
