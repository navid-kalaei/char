// SillyTavern chat (.jsonl) reader — the hardened descendant of `resolveStJsonl`
// in scripts/promptgen.mjs. That one is a trusted-input dev script; this one eats
// files a stranger uploaded, so it follows the card-sanitizer doctrine: cap
// everything, validate every line at the boundary, and rebuild every output object
// field-by-field against an allowlist. NOTHING from the file is spread into an app
// object, executed, evaluated, or written to disk.
//
// ── The ST wire format (verified against a real SillyTavern 1.13 container) ──
//
// Line 1 is a metadata header, identified by the presence of `chat_metadata`. Some
// exports omit it entirely, so line 1 may equally be a message — both are handled.
//
//   {"chat_metadata":{"integrity":"…","note_prompt":"…"},"user_name":"unused",
//    "character_name":"unused"}
//
// Every later non-blank line is one message:
//
//   {"name":"Akiko","is_user":false,"is_system":false,
//    "send_date":"2026-05-29T11:37:59.288Z","mes":"…","extra":{…},
//    "swipes":["…"],"swipe_id":0}
//
// Two things the format's reputation gets wrong, both confirmed on real files:
//
//  1. `send_date` is an ISO-8601 STRING in current ST. Older exports wrote epoch
//     ms, and others wrote "May 5, 2024 1:23pm". All three are parsed; nothing is
//     ever allowed to become NaN (see toEpochMs).
//  2. `user_name` / `character_name` in the header are frequently the literal
//     string "unused" — ST does not reliably populate them. So the header is a
//     WEAK source for the character name and the first non-user speaker's `name`
//     is the real one. (promptgen already had to special-case "unused".)

import { z } from "zod";
import type { ChatMessage } from "@/lib/chat/chats";
import type { StoredRole } from "@/lib/inference/message-roles";
import {
  MAX_AUTHORS_NOTE_CHARS,
  MAX_CONTENT_CHARS,
  MAX_LINES,
  MAX_LINE_BYTES,
  MAX_MESSAGES_PER_CHAT,
  MAX_SWIPES_PER_MESSAGE,
  MAX_TITLE_CHARS,
  LIMIT_LABELS,
} from "@/lib/chat-import/limits";

/**
 * A message read out of an ST file: Char's own `ChatMessage` before it has an id
 * (ids are assigned on write), with `hidden` always decided here rather than left
 * absent. Deliberately derived — createImportedChat already takes exactly
 * `Omit<ChatMessage, "id">`, so this must not drift from it.
 *
 * `swipes` is present only when the message has real alternates (≥2).
 */
export type ParsedStMessage = Omit<ChatMessage, "id"> & { hidden: boolean };

export interface ParsedStChat {
  /** Derived from the (hard-sanitized) source filename. */
  title: string;
  authorsNote: string;
  /** Best-effort character name for auto-matching; null when unknowable. */
  characterName: string | null;
  messages: ParsedStMessage[];
  /** Lines that were not valid JSON, or were valid JSON but not a message. */
  skippedLines: number;
  /** True when we dropped an `extra.*` payload (images, reasoning, model info). */
  droppedExtras: boolean;
  firstAt: number;
  lastAt: number;
}

/** A closed set — every consumer switches over `kind` and ends in assertNever. */
export type StParseResult =
  | { kind: "ok"; chat: ParsedStChat }
  | { kind: "group_chat"; speakers: string[] }
  | { kind: "no_messages" }
  | { kind: "not_jsonl" }
  | { kind: "too_large"; limit: string };

// ── Boundary schema ─────────────────────────────────────────────────────────
// zod objects STRIP unknown keys by default (no .passthrough()/looseObject here,
// ever) — that plus the reviver below is the prototype-pollution defence.
//
// Only `mes` is required: a line without a string body is not a message. Everything
// else is deliberately loose (`unknown` for the flags, `unknown[]` for swipes) so
// ONE odd field can't cost the user a whole message — we coerce below instead of
// rejecting. That's the same tolerance promptgen's `Boolean(obj.is_system)` has.
//
// EXPORTED because st-export.ts (the inverse of this file) constrains every line it
// WRITES to be a line this schema can read — that's what keeps the round-trip honest.
export const StMessageSchema = z.object({
  name: z.string().optional(),
  is_user: z.unknown().optional(),
  is_system: z.unknown().optional(),
  send_date: z.union([z.number(), z.string()]).optional(),
  mes: z.string(),
  swipes: z.array(z.unknown()).optional(),
  swipe_id: z.number().optional(),
  extra: z.unknown().optional(),
});

export const StHeaderSchema = z.object({
  user_name: z.string().optional(),
  character_name: z.string().optional(),
  is_group: z.unknown().optional(),
  group_id: z.unknown().optional(),
  chat_metadata: z
    .object({
      note_prompt: z.string().optional(),
    })
    .optional(),
});

/** Keys that must never survive a JSON.parse into an app object. Belt to the
 *  braces of zod's key-stripping: JSON.parse happily creates an OWN "__proto__"
 *  property, which is only inert for as long as nobody spreads or merges the
 *  object. We never do — but we also just drop the keys. */
const POISON_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function safeJsonParse(line: string): unknown {
  try {
    return JSON.parse(line, (key: string, value: unknown) =>
      POISON_KEYS.has(key) ? undefined : value,
    ) as unknown;
  } catch {
    return undefined;
  }
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// Unicode direction overrides + isolates. Left in a title they can visually
// reverse the rendered filename (the classic "gnp.exe" trick).
const BIDI_CHARS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

/**
 * A chat title from an untrusted filename. Strips the directory part, the control
 * and bidi characters, and caps the length. The result is used ONLY as display
 * text and a DB value — never as a filesystem path and never in a response header
 * (the export route derives its own filename via slugForFilename).
 */
export function titleFromFilename(filename: string): string {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  // Strip the junk BEFORE the extension, not after: "chat.jsonl " (trailing space) or
  // "chat.jsonl‮" would otherwise keep its ".jsonl" because the anchored $ no
  // longer matches.
  const cleaned = base.replace(CONTROL_CHARS, "").replace(BIDI_CHARS, "").trim();
  const noExt = cleaned.replace(/\.jsonl$/i, "").trim();
  return noExt.slice(0, MAX_TITLE_CHARS) || "Imported chat";
}

/**
 * ST has written `send_date` three different ways across its life. Turn any of
 * them into epoch ms, or return null — NEVER NaN, which would poison `at` (a
 * NOT NULL bigint) and silently scramble ordering.
 */
function toEpochMs(raw: number | string | undefined): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    // Below ~1973-in-ms, the only sane reading is epoch SECONDS (a current epoch-sec
    // stamp is ~1.7e9, far under this; a current epoch-ms stamp is ~1.7e12, far over).
    return raw < 1e11 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    // ISO-8601 — what ST writes today ("2026-05-29T11:37:59.288Z").
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return ms;
    // ST's LEGACY human form is "May 5, 2024 1:23pm" — and Date.parse returns NaN
    // for it, because the meridiem is glued to the minutes. Detaching it is the
    // whole fix. (Anchored, single-pass, no backtracking — not a ReDoS surface.)
    const spaced = trimmed.replace(/(\d)\s*(am|pm)\b/i, "$1 $2");
    const retry = Date.parse(spaced);
    return Number.isFinite(retry) ? retry : null;
  }
  return null;
}

/** ST leaves these as the literal string "unused" more often than not. */
function usableName(raw: string | undefined): string | null {
  const name = raw?.replace(CONTROL_CHARS, "").trim();
  if (!name || name.toLowerCase() === "unused") return null;
  return name;
}

/**
 * Is this a GROUP chat (several characters in one room)? Char has no group-chat
 * model, so these are skipped rather than flattened into a lie.
 *
 * Real ST group exports carry NO `is_group` flag and NO group id — their header is
 * indistinguishable from a solo chat's (`character_name` is "unused" in both). The
 * only signal actually present in the file is WHO SPEAKS. But "≥2 distinct non-user
 * speakers" alone would also fire on a solo chat whose character was RENAMED
 * mid-conversation (a normal thing to do), and wrongly refuse to import it.
 *
 * So: 3+ distinct speakers is a group, full stop. Exactly 2 is a group only when
 * they INTERLEAVE — a rename produces contiguous blocks (A A A B B), whereas a
 * two-character room hands the mic back and forth (A B A).
 */
function detectGroup(speakers: string[]): boolean {
  const distinct = [...new Set(speakers)];
  if (distinct.length >= 3) return true;
  if (distinct.length < 2) return false;
  const seen = new Set<string>();
  let previous: string | null = null;
  for (const speaker of speakers) {
    // Returning to a speaker who already had the mic, after someone else spoke.
    if (speaker !== previous && seen.has(speaker)) return true;
    seen.add(speaker);
    previous = speaker;
  }
  return false;
}

/**
 * Parse one ST `.jsonl` into Char's chat shape. Pure — no DB, no IO, no network.
 * A malformed LINE is skipped and counted (never fatal, never silently dropped);
 * a malformed FILE is a typed failure the caller reports to the user.
 */
export function parseStChat(bytes: Uint8Array, filename: string): StParseResult {
  // `fatal: false` → invalid UTF-8 becomes U+FFFD rather than throwing. We do not
  // want a single bad byte to cost someone their whole chat history.
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "");
  const rawLines = text.split(/\r?\n/);
  if (rawLines.length > MAX_LINES) return { kind: "too_large", limit: LIMIT_LABELS.lines };

  const lines = rawLines.filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { kind: "not_jsonl" };
  for (const line of lines) {
    // Char count is a lower bound on UTF-8 byte count, so this can only ever
    // under-report — which is the safe direction for a rejection guard.
    if (line.length > MAX_LINE_BYTES) return { kind: "too_large", limit: LIMIT_LABELS.lineBytes };
  }

  // ── Header (optional) ──
  const firstLine = lines[0];
  const firstParsed = firstLine === undefined ? undefined : safeJsonParse(firstLine);
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  const hasHeader = isObject(firstParsed) && firstParsed["chat_metadata"] !== undefined;

  let headerCharacterName: string | null = null;
  let authorsNote = "";
  let headerSaysGroup = false;
  if (hasHeader) {
    const header = StHeaderSchema.safeParse(firstParsed);
    if (header.success) {
      headerCharacterName = usableName(header.data.character_name);
      authorsNote = (header.data.chat_metadata?.note_prompt ?? "")
        .replace(CONTROL_CHARS, "")
        .slice(0, MAX_AUTHORS_NOTE_CHARS);
      // ST doesn't currently write these on a group export, but if it ever starts,
      // an explicit marker should win over the speaker heuristic.
      headerSaysGroup = header.data.is_group === true || typeof header.data.group_id === "string";
    }
  }

  // ── Messages ──
  const messageLines = hasHeader ? lines.slice(1) : lines;
  const messages: ParsedStMessage[] = [];
  const speakers: string[] = [];
  let skippedLines = 0;
  let droppedExtras = false;
  let jsonObjectLines = 0;
  let previousAt: number | null = null;

  for (const line of messageLines) {
    const parsed = safeJsonParse(line);
    if (!isObject(parsed)) {
      skippedLines++;
      continue;
    }
    jsonObjectLines++;
    const result = StMessageSchema.safeParse(parsed);
    if (!result.success) {
      skippedLines++; // valid JSON, but not a message (no string `mes`)
      continue;
    }
    const m = result.data;

    if (m.mes.length > MAX_CONTENT_CHARS) {
      return { kind: "too_large", limit: LIMIT_LABELS.contentChars };
    }
    if (messages.length >= MAX_MESSAGES_PER_CHAT) {
      return { kind: "too_large", limit: LIMIT_LABELS.messages };
    }
    if (m.extra !== undefined && isObject(m.extra) && Object.keys(m.extra).length > 0) {
      droppedExtras = true; // images / reasoning / model info — out of scope, and SAID SO
    }

    const isUser = m.is_user === true;
    const role: StoredRole = isUser ? "user" : "character";
    const speaker = usableName(m.name);
    if (!isUser && speaker) speakers.push(speaker);

    // Timestamps: keep a real one verbatim; synthesize only when there is nothing
    // parseable, and keep synthesized ones ordered so the chat never scrambles.
    // (`seq` is what actually orders messages, so this only affects display/sort.)
    const parsedAt = toEpochMs(m.send_date);
    // Explicit annotation: `at` and `previousAt` feed each other, and without it the
    // control-flow inference goes circular (TS7022).
    const at: number =
      parsedAt ?? (previousAt === null ? Date.now() - messageLines.length * 1000 : previousAt + 1000);
    previousAt = at;

    const message: ParsedStMessage = {
      role,
      content: m.mes,
      at,
      // ST's is_system marks a message excluded from the prompt (a refusal it hid,
      // a /sys line). That is exactly Char's `hidden`.
      hidden: m.is_system === true,
    };

    // ── Swipes, and the repair of Char's invariant ──
    // Char requires content === swipes[swipe_id] (src/lib/chats.ts:40-49). Real ST
    // files honour it (verified: 617/617 swiped messages across the sample), but a
    // hand-edited or truncated file need not — and a broken invariant corrupts
    // every downstream reader silently. So `mes` is TRUTH and the swipe set is
    // repaired around it.
    const rawSwipes = (m.swipes ?? []).filter((s): s is string => typeof s === "string");
    if (rawSwipes.length > MAX_SWIPES_PER_MESSAGE) {
      return { kind: "too_large", limit: `${MAX_SWIPES_PER_MESSAGE} alternates per message` };
    }
    if (rawSwipes.some((s) => s.length > MAX_CONTENT_CHARS)) {
      return { kind: "too_large", limit: LIMIT_LABELS.contentChars };
    }
    // ST writes a 1-length `swipes` array for every ordinary reply. That carries no
    // alternates, so storing it would mean a message_swipe row per message for no
    // information. Only a genuine alternate set (≥2) is kept.
    if (rawSwipes.length >= 2) {
      const swipes = [...rawSwipes];
      const rawId = m.swipe_id ?? 0;
      // Out of range (or not an integer) → clamp, then let `mes` win.
      const swipeId = Number.isInteger(rawId) ? Math.min(Math.max(rawId, 0), swipes.length - 1) : 0;
      swipes[swipeId] = m.mes; // the repair: content is authoritative
      message.swipes = swipes;
      message.swipe_id = swipeId;
    }

    messages.push(message);
  }

  // "Not JSONL at all" vs "JSONL, but empty" are different things to tell a user. A
  // valid ST header PROVES the file is JSONL, so a header with no message lines is
  // an empty chat (no_messages), not a bad file.
  if (!hasHeader && jsonObjectLines === 0) return { kind: "not_jsonl" };
  if (messages.length === 0) return { kind: "no_messages" };

  if (headerSaysGroup || detectGroup(speakers)) {
    return { kind: "group_chat", speakers: [...new Set(speakers)] };
  }

  const first = messages[0];
  const last = messages[messages.length - 1];
  return {
    kind: "ok",
    chat: {
      title: titleFromFilename(filename),
      authorsNote,
      characterName: headerCharacterName ?? speakers[0] ?? null,
      messages,
      skippedLines,
      droppedExtras,
      firstAt: first?.at ?? Date.now(),
      lastAt: last?.at ?? Date.now(),
    },
  };
}
