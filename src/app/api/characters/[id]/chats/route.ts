import { z } from "zod";
import { NextResponse } from "next/server";
import { withUser } from "@/lib/auth/current-user";
import { publicErrorMessage } from "@/lib/inference/upstream-error";
import { readJsonBody } from "@/lib/validation";
import {
  chatToWire,
  getActiveChatId,
  resolveChatRef,
  getOrCreateActiveChat,
  listChatsForCharacter,
  setActiveChat,
  setChatToCurrentSnapshot,
  startNewChat,
  openerSeed,
  PrivateChatRefused,
} from "@/lib/chat/chats";
import { WrappedKeySchema } from "@/lib/private-chat/user-crypto-schema";
import { isPrivateChat, type PrivateChatSeed } from "@/lib/chat/private-chat";
import { getCharacterById, getCharacterSnapshot } from "@/lib/characters/characters";
import { recordEvent } from "@/lib/analytics/analytics-events";
import { resolveLineageRef } from "@/lib/characters/character-store";
import { privatePassLapsedResponse } from "@/lib/privacy/entitlement";
import { assertNever } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A character's chats, correctly nested under the character that owns them
// (§10.3/A4: this used to be `/api/chats/[characterId]` — a character-keyed path
// squatting the chats namespace, which is why `/api/chats/[id]` could not mean
// "one chat").
//
// `[id]` is the character's humane SHORT ref (§10 A2), resolved `userId`-scoped
// so a foreign ref answers exactly like an unknown one (A10). That resolution
// replaces the old segment's tolerance for a legacy cardId: one id form, checked
// once, instead of a resolver that guessed between two.

interface Ctx {
  params: Promise<{ id: string }>;
}

async function lineageIdFrom(params: Ctx["params"], userId: string): Promise<string | null> {
  const ref = decodeURIComponent((await params).id);
  return (await resolveLineageRef(userId, ref))?.id ?? null;
}

const notFound = () => NextResponse.json({ error: "Character not found." }, { status: 404 });

export const GET = withUser(async (_req, { params }: Ctx, userId) => {
  const lineageId = await lineageIdFrom(params, userId);
  if (!lineageId) return notFound();
  const chats = await listChatsForCharacter(userId, lineageId);
  const activeId = await getActiveChatId(userId, lineageId);
  // §10 A2: the client gets refs, never the internal uuids. `activeId` is
  // resolved through the same list so both halves speak one id.
  const wire = chats.map(chatToWire);
  const activeRef = chats.find((c) => c.id === activeId)?.shortId ?? null;
  return NextResponse.json({ chats: wire, activeId: activeRef });
});

const PostBodySchema = z.object({
  action: z.enum(["new", "activate", "use_latest"]).optional(),
  /** The chat's humane SHORT ref (§10 A2) — the same id this route hands out.
   *  Resolved to the internal uuid below, which is what the store keys on. */
  chatRef: z.string().min(1).optional(),
  // Pin a NEW chat to a specific (historical) version instead of the current
  // snapshot. Only honoured with action: "new".
  cardId: z.string().min(1).optional(),
  /** Start the new chat as a PRIVATE one. Only honoured with action: "new". */
  private: z.boolean().optional(),
  /** REQUIRED with `private: true`: the new chat's data key, wrapped by the
   *  user's master key in the browser. Stored once, never updatable. */
  wrappedDek: WrappedKeySchema.optional(),
  /** Always create a new chat — never reuse the empty draft ("Make private"'s
   *  copy). Only honoured with action: "new". */
  fresh: z.boolean().optional(),
}).refine((b) => b.private !== true || b.wrappedDek !== undefined, {
  path: ["wrappedDek"],
  message: "A private chat needs its wrapped key.",
});

export const POST = withUser(async (req, { params }: Ctx, userId) => {
  const lineageId = await lineageIdFrom(params, userId);
  if (!lineageId) return notFound();
  // Body is optional here (a bare POST get-or-creates the active chat), so an
  // empty/absent body is fine. A present body that fails to parse or validate
  // is refused: falling back to get-or-create would hand a caller who
  // asked for a PRIVATE chat (with a bad key) an ordinary one.
  const hasBody = (await req.clone().text()).trim() !== "";
  const parsed = await readJsonBody(req, PostBodySchema);
  if (!parsed.ok && hasBody) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const body = parsed.ok ? parsed.data : {};
  try {
    const character = await getCharacterById(userId, lineageId);
    if (!character) return notFound();
    if (body.action === "new") {
      // Optionally pin to a specific historical version. getCharacterSnapshot
      // validates the cardId belongs to this lineage's history and yields THAT
      // version's greeting/first-message (so the chat opens with the right seed).
      const pinned =
        body.cardId && body.cardId !== character.cardId
          ? await getCharacterSnapshot(userId, lineageId, body.cardId)
          : character;
      if (!pinned) {
        return NextResponse.json({ error: "Version not found." }, { status: 404 });
      }
      const wantPrivate = body.private === true;
      // Both private-creation gates (launch switch, ceiling) live in
      // startNewChat; a refusal comes back as PrivateChatRefused (catch below).
      const chat = await startNewChat(userId, lineageId, pinned.cardId, {
        private: wantPrivate,
        wrappedDek: body.wrappedDek,
        fresh: body.fresh === true,
        seedFirstMessage: pinned.firstMessage ?? null,
        seedGreetings: pinned.alternateGreetings ?? [],
        // One-time seed of the card's built-in canon into the memory store so the
        // extractor extends the protagonist rather than duplicating it.
        seedCanon: {
          name: pinned.name,
          description: pinned.description,
          personality: pinned.personality,
          scenario: pinned.scenario,
        },
      });
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "new", character_id: pinned.cardId, chat_id: chat.id },
      });
      // A private chat is not seeded server-side (that row would be plaintext):
      // the browser gets the card's opener, encrypts it and appends it through
      // `POST /api/chats/[id]/private/messages`. Only while the chat is still
      // empty — a reused draft may already hold its encrypted opener.
      const seed: PrivateChatSeed | undefined =
        isPrivateChat(chat) && chat.messages.length === 0
          ? openerSeed({
              seedFirstMessage: pinned.firstMessage ?? null,
              seedGreetings: pinned.alternateGreetings ?? [],
            })
          : undefined;
      return NextResponse.json({ chat: chatToWire(chat), ...(seed ? { seed } : {}) }, { status: 201 });
    }
    // Both id-bearing actions take a ref; resolving here is also the ownership
    // gate — a foreign ref is the same 404 as one that never existed (A10).
    const target = body.chatRef ? await resolveChatRef(userId, body.chatRef) : null;
    if (body.action === "activate") {
      if (!target) return NextResponse.json({ error: "Chat not found." }, { status: 404 });
      await setActiveChat(userId, lineageId, target.id);
      void recordEvent({
        userId,
        name: "chat_started",
        props: { mode: "resume", character_id: character.cardId, chat_id: target.id },
      });
      return NextResponse.json({ ok: true });
    }
    if (body.action === "use_latest") {
      if (!target) return NextResponse.json({ error: "Chat not found." }, { status: 404 });
      // Re-pin an existing chat to the lineage's current snapshot ("use latest").
      const chat = await setChatToCurrentSnapshot(userId, lineageId, target.id, character.cardId);
      return NextResponse.json({ chat: chatToWire(chat) });
    }
    const chat = await getOrCreateActiveChat(userId, lineageId, character.cardId, {
      seedFirstMessage: character.firstMessage ?? null,
      seedGreetings: character.alternateGreetings ?? [],
      seedCanon: {
        name: character.name,
        description: character.description,
        personality: character.personality,
        scenario: character.scenario,
      },
    });
    return NextResponse.json({ chat: chatToWire(chat) });
  } catch (err) {
    if (err instanceof PrivateChatRefused) return privateRefusedResponse(err);
    return NextResponse.json(
      { error: publicErrorMessage(err, "Could not update the chat. Try again.") },
      { status: 400 }
    );
  }
});

/** startNewChat's private-creation refusals, as the responses the UI keys on. */
function privateRefusedResponse(err: PrivateChatRefused): Response {
  switch (err.reason) {
    case "unavailable":
      return NextResponse.json(
        { error: "Private chats aren't available yet.", code: "private_unavailable" },
        { status: 403 },
      );
    case "key_required":
      return NextResponse.json(
        { error: "A private chat needs its key.", code: "private_key_required" },
        { status: 400 },
      );
    case "limit":
      return NextResponse.json(
        { error: "You've reached the limit on private chats. Delete one to start another.", code: "private_chat_limit" },
        { status: 409 },
      );
    case "lapsed":
      // §11.2: no Privacy Pass (or it lapsed) — creating is refused, reading never.
      return privatePassLapsedResponse();
    default:
      return assertNever(err.reason);
  }
}
