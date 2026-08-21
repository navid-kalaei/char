// The import pipeline's two server-side halves: ANALYZE (parse, report, write
// nothing) and COMMIT (re-parse from scratch, verify ownership, write).
//
// The invariant that makes this safe: COMMIT NEVER TRUSTS THE ANALYSIS. The client
// re-sends the same bytes, and this module parses them again from zero — it does not
// accept a parsed message list, a message count, a title, or a character name from
// the browser. The only things the client contributes are (a) the bytes and (b) which
// of the USER'S OWN characters each file should attach to, and (b) is re-verified
// against the session user before a row is written.
//
// The sha256 the client echoes back is NOT a trust mechanism — it is a swap guard.
// It ensures the file being committed is the one that was reviewed, so a user can't
// be shown "12 messages from Akiko" and have something else land.

import { createHash } from "crypto";
import { listCharacters, getCharacterById } from "@/lib/characters/characters";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { createImportedChat } from "@/lib/chat/chats";
import { enqueueMemoryJob } from "@/lib/memory/memory-jobs";
import { assertNever } from "@/lib/utils";
import { parseStChat, type ParsedStChat } from "@/lib/chat-import/st-jsonl";
import { MAX_FILES_PER_REQUEST, MAX_FILE_BYTES, MAX_TOTAL_BYTES, LIMIT_LABELS } from "@/lib/chat-import/limits";

/** One uploaded file, as the routes hand it to us. */
export interface UploadedFile {
  filename: string;
  bytes: Uint8Array;
}

/** Why a file cannot be imported. A closed set — the UI switches over it. */
export type SkipReason = "group_chat" | "no_messages" | "not_jsonl" | "too_large" | "duplicate";

/** A character the user owns, offered for manual resolution. Addressed by its
 *  humane ref — the one id currency the client ever sees (§10 A2). */
export interface CharacterOption {
  ref: string;
  name: string;
}

export interface AnalyzedFile {
  /** Echoed back on commit so the reviewed file can't be swapped for another. */
  sha256: string;
  filename: string;
  status: "ready" | "unresolved" | "skipped";
  /** Present for ready/unresolved. */
  title?: string;
  messageCount?: number;
  userMessageCount?: number;
  hiddenCount?: number;
  firstAt?: number;
  lastAt?: number;
  skippedLines?: number;
  droppedExtras?: boolean;
  /** The name we read out of the file, for the "no match" explanation. */
  characterName?: string | null;
  /** Auto-matched character ref, preselected in the review table. Null when
   *  unresolved. */
  matchedRef?: string | null;
  /** Set on status:"skipped". */
  reason?: SkipReason;
  /** Human-readable detail for a skip (which cap, which speakers). */
  detail?: string;
}

export interface AnalysisResult {
  files: AnalyzedFile[];
  /** The user's own characters — the ONLY things a file may be attached to. */
  characters: CharacterOption[];
}

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Caps that apply to the request as a whole. Enforced server-side, always. */
export function checkRequestCaps(files: UploadedFile[]): string | null {
  if (files.length === 0) return "No files were uploaded.";
  if (files.length > MAX_FILES_PER_REQUEST) {
    return `Too many files — the limit is ${LIMIT_LABELS.files}.`;
  }
  let total = 0;
  for (const f of files) {
    if (f.bytes.byteLength > MAX_FILE_BYTES) {
      return `"${f.filename}" is too large — the limit is ${LIMIT_LABELS.fileBytes}.`;
    }
    total += f.bytes.byteLength;
  }
  if (total > MAX_TOTAL_BYTES) return `Too much data at once — the limit is ${LIMIT_LABELS.totalBytes}.`;
  return null;
}

/** Case-insensitive, trimmed name → the user's lineages with that name. */
function matchByName(characters: CharacterOption[], name: string | null): CharacterOption[] {
  if (!name) return [];
  const needle = name.trim().toLowerCase();
  if (!needle) return [];
  return characters.filter((c) => c.name.trim().toLowerCase() === needle);
}

function describeSkip(reason: SkipReason, detail?: string): string {
  switch (reason) {
    case "group_chat":
      return detail
        ? `Group chat (${detail}). Char doesn't have group chats yet, so this can't be imported without flattening it into something it isn't.`
        : "Group chat — not supported.";
    case "no_messages":
      return "No messages could be read from this file.";
    case "not_jsonl":
      return "This isn't a SillyTavern .jsonl chat (its lines aren't JSON).";
    case "too_large":
      return detail ? `Too large — the limit is ${detail}.` : "Too large.";
    case "duplicate":
      return "Already imported — you've dropped this exact file before.";
    default:
      return assertNever(reason);
  }
}

export function skipDetail(reason: SkipReason, detail?: string): string {
  return describeSkip(reason, detail);
}

/**
 * Parse every file and build the review model. Writes NOTHING.
 *
 * `existingHashes` lets us mark a file the user has already imported. It is read
 * from the DB by the caller (scoped to this user), never supplied by the client.
 */
export async function analyzeFiles(
  userId: string,
  files: UploadedFile[],
  existingHashes: Set<string>
): Promise<AnalysisResult> {
  const owned = await listCharacters(userId);
  const characters: CharacterOption[] = owned.map((c) => ({ ref: c.id, name: c.name }));

  const analyzed: AnalyzedFile[] = files.map((file) => {
    const hash = sha256(file.bytes);
    const base: Pick<AnalyzedFile, "sha256" | "filename"> = { sha256: hash, filename: file.filename };

    if (existingHashes.has(hash)) {
      return { ...base, status: "skipped", reason: "duplicate", detail: describeSkip("duplicate") };
    }

    const parsed = parseStChat(file.bytes, file.filename);
    switch (parsed.kind) {
      case "group_chat": {
        const speakers = parsed.speakers.join(", ");
        return {
          ...base,
          status: "skipped",
          reason: "group_chat",
          detail: describeSkip("group_chat", speakers),
        };
      }
      case "no_messages":
        return { ...base, status: "skipped", reason: "no_messages", detail: describeSkip("no_messages") };
      case "not_jsonl":
        return { ...base, status: "skipped", reason: "not_jsonl", detail: describeSkip("not_jsonl") };
      case "too_large":
        return {
          ...base,
          status: "skipped",
          reason: "too_large",
          detail: describeSkip("too_large", parsed.limit),
        };
      case "ok": {
        const chat = parsed.chat;
        const matches = matchByName(characters, chat.characterName);
        // Exactly one match auto-resolves. Zero (unknown character) or several
        // (two characters share a name) stay UNRESOLVED — we will not guess which
        // of the user's characters a year of their roleplay belongs to.
        const matched = matches.length === 1 ? matches[0] : undefined;
        return {
          ...base,
          status: matched ? "ready" : "unresolved",
          title: chat.title,
          messageCount: chat.messages.length,
          userMessageCount: chat.messages.filter((m) => m.role === "user").length,
          hiddenCount: chat.messages.filter((m) => m.hidden).length,
          firstAt: chat.firstAt,
          lastAt: chat.lastAt,
          skippedLines: chat.skippedLines,
          droppedExtras: chat.droppedExtras,
          characterName: chat.characterName,
          matchedRef: matched?.ref ?? null,
        };
      }
      default:
        return assertNever(parsed);
    }
  });

  return { files: analyzed, characters };
}

/** The client's per-file commit instruction. Refs here are UNTRUSTED. */
export interface CommitSelection {
  sha256: string;
  characterRef: string;
}

export type CommitOutcome =
  | {
      filename: string;
      ok: true;
      /** Humane URL refs (short ids) — what the success links emit, and the only
       *  ids that leave this module. */
      chatRef: string;
      characterRef: string;
      messageCount: number;
    }
  | { filename: string; ok: false; error: string };

/**
 * Import the selected files. Re-parses every file from its bytes and re-verifies every
 * lineage against the session user — nothing from the analyze step is trusted.
 */
export async function commitFiles(
  userId: string,
  files: UploadedFile[],
  selections: CommitSelection[]
): Promise<CommitOutcome[]> {
  const byHash = new Map(selections.map((s) => [s.sha256, s.characterRef]));
  const outcomes: CommitOutcome[] = [];

  for (const file of files) {
    const hash = sha256(file.bytes);
    const characterRef = byHash.get(hash);
    if (!characterRef) {
      // The bytes don't match any reviewed file → the upload was swapped between
      // analyze and commit. Refuse it rather than import something unreviewed.
      outcomes.push({
        filename: file.filename,
        ok: false,
        error: "This file doesn't match the one you reviewed. Re-upload and try again.",
      });
      continue;
    }

    // OWNERSHIP. resolveLineageRef matches short_id AND userId, so a forged ref
    // belonging to someone else finds nothing and lands here as "character not
    // found" — byte-identical to a ref that never existed (§10 A10), not as a
    // chat written into their account.
    const resolved = await resolveLineageRef(userId, characterRef);
    const character = resolved ? await getCharacterById(userId, resolved.id) : null;
    if (!character || !resolved) {
      outcomes.push({ filename: file.filename, ok: false, error: "Character not found." });
      continue;
    }

    const parsed = parseStChat(file.bytes, file.filename);
    if (parsed.kind !== "ok") {
      outcomes.push({
        filename: file.filename,
        ok: false,
        error: skipDetail(
          parsed.kind === "too_large" ? "too_large" : parsed.kind,
          parsed.kind === "too_large" ? parsed.limit : undefined
        ),
      });
      continue;
    }

    const result = await createImportedChat(userId, {
      lineageId: resolved.id,
      // Pin to the lineage's CURRENT snapshot, resolved server-side. The client never
      // supplies a cardId.
      cardId: character.cardId,
      title: parsed.chat.title,
      authorsNote: parsed.chat.authorsNote,
      messages: parsed.chat.messages,
      sourceHash: hash,
    });

    if (result.kind === "duplicate") {
      outcomes.push({
        filename: file.filename,
        ok: false,
        error: skipDetail("duplicate"),
      });
      continue;
    }

    // Vector indexing is local + free, but CPU-heavy on a long history — so it is
    // QUEUED, never run inline in this request. The worker drains it in slices.
    await enqueueMemoryJob(userId, result.chat.id, "vector_backfill").catch((err) =>
      console.warn("[chat-import] vector backfill enqueue failed:", err)
    );

    outcomes.push({
      filename: file.filename,
      ok: true,
      chatRef: result.chat.shortId,
      characterRef,
      messageCount: parsed.chat.messages.length,
    });
  }

  return outcomes;
}

/** Re-export for the routes, so they don't reach past this module. */
export type { ParsedStChat };
