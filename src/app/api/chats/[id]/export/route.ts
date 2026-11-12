import { NextResponse } from "next/server";
import { accountDisplayName, withUser } from "@/lib/auth/current-user";
import {
  readChatById,
  resolveChatRef,
} from "@/lib/chat/chats";
import { getCharacterById } from "@/lib/characters/characters";
import { getActivePersona } from "@/lib/personas/personas";
import { resolveUserName } from "@/lib/prompts/speaker-names";
import { isPrivateChat, privateChatResponse } from "@/lib/chat/private-chat";
import { stChatExportFilename } from "@/lib/chat/chat-export";
import { toStJsonl } from "@/lib/chat-import/st-export";
import { enforceTransferLimit } from "@/lib/chat/chat-transfer-rate";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { reportError } from "@/lib/report-error";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * Download ONE chat as SillyTavern-compatible JSONL. The "no lock-in" half of the
 * feature: what comes out here re-imports into a real SillyTavern.
 *
 * ── Authorization is the entire point of this route ──
 *
 * `readChatById(userId, chatId)` filters on `chat.user_id = userId` IN THE QUERY. A
 * chat belonging to someone else does not come back as "forbidden" — it comes back as
 * NULL, which is a 404. Cross-user reads are impossible by construction at the data
 * layer, not by a check in this handler that a future edit could forget.
 *
 * This is a DIFFERENT document from the admin export (src/lib/chat-export.ts). That
 * one carries usage rollups, per-message `generations`, model names, token counts and
 * the acting admin's identity. None of that is in here: a user's own export is about
 * their conversation, not our business metrics.
 *
 * ── The drive-by download ──
 *
 * The session cookie is SameSite=Lax, so a cross-site TOP-LEVEL navigation would carry
 * it. An attacker still cannot READ the response (it's an opaque cross-origin load, no
 * CORS header is set), so this was never exfiltration — but it would let a hostile page
 * silently drop a copy of someone's history into their Downloads folder. The
 * Sec-Fetch-Site check below refuses that outright.
 */
export const GET = withUser(async (req, { params }: Ctx, userId) => {
  // Browsers send this on every request and it cannot be forged by script. Absent =>
  // a non-browser client (curl, our test suite), which is fine — the session cookie is
  // still required.
  if (req.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "Cross-site download blocked." }, { status: 403 });
  }

  const limited = await enforceTransferLimit(req, userId, "chat_export");
  if (limited) return limited;

  const resolved = await resolveChatRef(userId, decodeURIComponent((await params).id));
  if (!resolved) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Server-side export of a private chat is refused (a client-side one arrives
  // with the encryption slice).
  if (isPrivateChat(resolved)) return privateChatResponse("Server-side export");
  const chatId = resolved.id;

  try {
    const chat = await readChatById(userId, chatId);
    // Not "403 not yours" — 404, so this can't be used to enumerate which chat ids exist.
    if (!chat) return NextResponse.json({ error: "Chat not found." }, { status: 404 });

    const character = chat.lineageId ? await getCharacterById(userId, chat.lineageId) : null;
    const [persona, accountName] = await Promise.all([
      getActivePersona(userId).catch(() => null),
      accountDisplayName(userId).catch(() => null),
    ]);

    const body = toStJsonl(chat.messages, {
      characterName: character?.name ?? "Character",
      userName: resolveUserName(persona?.name, accountName),
      authorsNote: chat.authorsNote,
      createdAt: chat.createdAt,
    });

    // The title is attacker-controlled (an imported filename, or the user's own
    // rename), so the filename is DERIVED through slugForFilename's [a-z0-9_-]
    // allowlist — a CR/LF/quote cannot survive it, so it cannot inject a header.
    const filename = stChatExportFilename(chat.title, new Date().toISOString());

    console.info(`[chat-export] user=${userId} chat=${chat.id} messages=${chat.messages.length}`);

    return new NextResponse(body, {
      status: 200,
      headers: {
        // Not text/html, and nosniff, so a browser can never be talked into rendering
        // a chat's contents as a document.
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, private",
      },
    });
  } catch (err) {
    reportError("chat-export/user", err);
    return NextResponse.json(
      { error: publicErrorMessage(err, "Export failed. Try again.") },
      { status: 500 }
    );
  }
});
