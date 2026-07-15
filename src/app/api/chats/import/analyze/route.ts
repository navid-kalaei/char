import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { readImportedHashes } from "@/lib/chat/chats";
import { analyzeFiles, checkRequestCaps } from "@/lib/chat-import/commit";
import { readUploadedFiles } from "@/lib/chat-import/multipart";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Import step 1 of 2: ANALYZE. Parses the uploaded SillyTavern .jsonl files and
 * returns the review model. **Writes nothing** — no chat, no character, no row. The
 * user sees exactly what would be imported, and against which of their characters,
 * before anything is committed.
 *
 * Security posture:
 *  - withUser: identity is the session's userId, never the body.
 *  - Rate-limited per-user AND per-IP: this endpoint does real parsing work on
 *    attacker-supplied bytes, so it is the cheap DoS surface of the pair.
 *  - Every cap (file count, size, lines, messages, …) is enforced server-side here,
 *    before parse. The browser's matching checks are UX only.
 *  - The duplicate set is read from the DB scoped to THIS user — a client cannot
 *    probe whether someone else has imported a given file.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const limited = await enforceTransferLimit(req, userId, "chat_import");
  if (limited) return limited;

  const upload = await readUploadedFiles(req);
  if (!upload.ok) return NextResponse.json({ error: upload.error }, { status: upload.status });

  const capError = checkRequestCaps(upload.files);
  if (capError) return NextResponse.json({ error: capError }, { status: 413 });

  try {
    const existing = await readImportedHashes(userId);
    const result = await analyzeFiles(userId, upload.files, existing);
    return NextResponse.json(result);
  } catch (err) {
    // Never leak a raw parse error or any file content back to the client.
    reportError("chat-import/analyze", err);
    return NextResponse.json(
      { error: publicErrorMessage(err, "Couldn't read those files. Try again.") },
      { status: 500 }
    );
  }
});
