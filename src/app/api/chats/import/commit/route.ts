import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { checkRequestCaps, commitFiles } from "@/lib/chat-import/commit";
import { parseSelections, readUploadedFiles } from "@/lib/chat-import/multipart";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Import step 2 of 2: COMMIT. The client re-sends the same bytes plus, per file, which
 * character to attach the chat to.
 *
 * THE COMMIT PATH TRUSTS NOTHING FROM THE ANALYSIS. It re-parses every file from its
 * bytes and re-derives the title, the messages, the timestamps and the counts. The
 * client contributes exactly two things:
 *
 *   1. the bytes — re-hashed here and matched against the reviewed digest, so the file
 *      that lands is the file that was reviewed (a swap is rejected, not imported);
 *   2. a character REF per file — re-resolved against the SESSION USER via
 *      resolveLineageRef, which finds nothing for a character they don't own. A
 *      forged ref is a 404, never a write into someone else's account.
 *
 * The pinned cardId is resolved server-side from the lineage; the client never names a
 * snapshot. Each chat is written in ONE advisory-locked transaction (createImportedChat),
 * so a failure part-way leaves nothing behind.
 */
export const POST = withUser(async (req, _ctx, userId) => {
  const limited = await enforceTransferLimit(req, userId, "chat_import");
  if (limited) return limited;

  const upload = await readUploadedFiles(req);
  if (!upload.ok) return NextResponse.json({ error: upload.error }, { status: upload.status });

  const capError = checkRequestCaps(upload.files);
  if (capError) return NextResponse.json({ error: capError }, { status: 413 });

  const selections = parseSelections(upload.form);
  if (!selections.ok) return NextResponse.json({ error: selections.error }, { status: 400 });

  try {
    const results = await commitFiles(userId, upload.files, selections.selections);
    const imported = results.filter((r) => r.ok).length;
    console.info(`[chat-import] user=${userId} imported=${imported}/${results.length}`);
    return NextResponse.json({ results });
  } catch (err) {
    reportError("chat-import/commit", err);
    return NextResponse.json(
      { error: publicErrorMessage(err, "Import failed. Nothing was saved.") },
      { status: 500 }
    );
  }
});
