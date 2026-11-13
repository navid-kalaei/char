// Private (zero-access) chats — the ONE predicate, and the constants every
// sink shares (docs/roadmap/engineering/private-encrypted-chats.md §5.3).
//
// A private chat's text must never be written or sent anywhere except the
// model call that answers it. Every place that would persist or forward chat
// text — traces, summaries, embeddings, extraction, previews, search, the
// admin viewer, export, publishing, image prompts, logs — branches on
// `isPrivateChat`, and nothing reads `chat.private` directly. A sink that
// forgets is caught by `npm run test:private-chat-leak`, not by review.
//
// Pure and client-safe except `privateChatsEnabled` (server env). Also the ONE
// declaration of the slice-2 wire shapes (rule 11): the private turn body, the
// ciphertext append body, the create-response seed and the budget response —
// the browser imports these, the routes parse with them.

import { z } from "zod";
import { truthyEnv } from "@/lib/env-flags";
import { MAX_MESSAGE_CHARS } from "@/lib/text-limits";
import { MAX_REQUEST_BODY_BYTES, MAX_SWIPES_PER_MESSAGE } from "@/lib/chat-import/limits";
import { STORED_ROLES } from "@/lib/inference/message-roles";
import { CHAT_TITLE_MAX } from "@/lib/community/validators";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX, EnvelopeSchema, isEnvelope } from "@/lib/private-chat/envelope";
import type { FakeInferenceOverride } from "@/lib/billing/fake-inference";
import { PRIVATE_PASS_LAPSED_CODE } from "@/lib/privacy/pass-schema";

/** The one read of `chat.private`. Accepts anything carrying the column. */
export function isPrivateChat(chat: { private: boolean } | null | undefined): boolean {
  return chat?.private === true;
}

/** Launch switch (`CHAR_PRIVATE_CHATS`). Off: no NEW private chat can be
 *  created or bought. It never affects reading an existing one. Server-only. */
export function privateChatsEnabled(): boolean {
  return truthyEnv(process.env.CHAR_PRIVATE_CHATS);
}

/** Unadvertised abuse ceiling on private chats per user (owner decision 12). */
export const PRIVATE_CHAT_CEILING = 1000;

/** What a redacted trace/log field holds in place of private chat text. */
export const PRIVATE_REDACTED = "[private]";

/** Error code of every route that refuses to run on a private chat. */
export const PRIVATE_CHAT_CODE = "private_chat";

/** Error code of a managed private turn refused because its model has no
 *  (known) zero-data-retention route. One spelling for the server and the
 *  chat room's error banner. */
export const PRIVATE_MODEL_UNAVAILABLE_CODE = "model_unavailable_private";

/** Whether a managed model can serve a private chat. `unknown` = the provider
 *  roster could not be loaded — a failed load, never shown as "ineligible"
 *  (hygiene rule 13); turns still fail closed on it. */
export const PRIVATE_ELIGIBILITY = ["eligible", "ineligible", "unknown"] as const;
export type PrivateEligibility = (typeof PRIVATE_ELIGIBILITY)[number];

/** The ONE response of a sink route (memory, export, image anchor, token
 *  count…) asked to operate on a private chat. */
export function privateChatResponse(what = "This"): Response {
  return Response.json(
    { error: `${what} isn't available in a private chat.`, code: PRIVATE_CHAT_CODE },
    { status: 409 },
  );
}

// ── Slice 2: ciphertext at rest ─────────────────────────────────────────────

/** 400 code: plaintext sent where a private chat stores only `enc:v2:`. */
export const PLAINTEXT_REFUSED_CODE = "plaintext_refused";
/** 409 code: a private-only route was called on a normal chat. */
export const NOT_PRIVATE_CODE = "not_private";
/** An index-addressed PATCH named a message id that is no longer at that
 *  index (the chat changed in another tab). One spelling for the route and the
 *  room, which reloads on it instead of retrying. */
export const MESSAGE_MOVED_CODE = "message_moved";
/** A private chat's text write came without the message id it was sealed for. */
export const MESSAGE_ID_REQUIRED_CODE = "message_id_required";
/** Code of a private turn whose browser-supplied text (transcript or note)
 *  carries an envelope — a client bug. The turn fails instead of sending
 *  ciphertext to a model. */
export const CIPHERTEXT_IN_PROMPT_CODE = "ciphertext_in_prompt";

/**
 * Thrown by the chat store when text that is not an envelope would be written
 * into a private chat. The routes refuse first (400 `plaintext_refused`); this
 * is the backstop that keeps a future caller from skipping them.
 */
export class PlaintextRefused extends Error {
  constructor() {
    super("A private chat stores only encrypted text.");
    this.name = "PlaintextRefused";
  }
}

/** The longest envelope that sealing `chars` characters can produce (≤ 4 UTF-8
 *  bytes each, plus the header, base64'd) — the formula `MAX_ENVELOPE_CHARS`
 *  uses for a message (drift-tested against it). */
export function sealedChars(chars: number): number {
  return ENVELOPE_PREFIX.length + Math.ceil((chars * 4 + ENVELOPE_MIN_BYTES) / 3) * 4;
}

/** A sealed chat title: at most a sealed `CHAT_TITLE_MAX`-character title. */
export const MAX_TITLE_ENVELOPE_CHARS = sealedChars(CHAT_TITLE_MAX);

/** How a text field of a private chat may look. */
export interface CiphertextRule {
  /** "" is allowed (clearing a title / note writes no text). */
  allowEmpty?: boolean;
  /** Tighter than the envelope ceiling (`MAX_ENVELOPE_CHARS`). */
  maxChars?: number;
}
/** A message: an envelope, never empty. */
export const MESSAGE_TEXT: CiphertextRule = {};
/** A title: a sealed title, or "". */
export const TITLE_TEXT: CiphertextRule = { allowEmpty: true, maxChars: MAX_TITLE_ENVELOPE_CHARS };
/** An author's note: an envelope or "". Its plaintext cap (`MAX_DEPTH_SOURCE_CHARS`,
 *  1M) sealed is LARGER than the envelope ceiling, so the ceiling binds. */
export const NOTE_TEXT: CiphertextRule = { allowEmpty: true };

/** Every text is an `enc:v2:` envelope within the rule's bound — or "" where the
 *  rule allows it. The one rule both the routes and the store use. */
export function allCiphertext(texts: readonly string[], rule: CiphertextRule = MESSAGE_TEXT): boolean {
  return texts.every(
    (t) =>
      (rule.allowEmpty === true && t === "") ||
      (isEnvelope(t) && t.length <= (rule.maxChars ?? Infinity)),
  );
}

/** The text-bearing fields of `PATCH /api/chats/[id]` — all ciphertext? A
 *  message text must be an envelope; a title / author's note may also be "",
 *  and a title is bounded to a sealed `CHAT_TITLE_MAX`. */
export function chatPatchIsCiphertext(body: {
  title?: string;
  authorsNote?: string;
  editContent?: string;
  addSwipe?: { content: string };
  setSwipes?: { swipes: readonly string[] };
}): boolean {
  const messageTexts = [
    ...(body.editContent !== undefined ? [body.editContent] : []),
    ...(body.addSwipe ? [body.addSwipe.content] : []),
    ...(body.setSwipes?.swipes ?? []),
  ];
  const titles = body.title !== undefined ? [body.title] : [];
  const notes = body.authorsNote !== undefined ? [body.authorsNote] : [];
  return allCiphertext(messageTexts) && allCiphertext(titles, TITLE_TEXT) && allCiphertext(notes, NOTE_TEXT);
}

/** Store-side guard: a no-op for a normal chat; throws {@link PlaintextRefused}
 *  for a private chat handed any non-envelope text. */
export function assertCiphertextFor(
  chat: { private: boolean },
  texts: readonly string[],
  rule: CiphertextRule = MESSAGE_TEXT,
): void {
  if (isPrivateChat(chat) && !allCiphertext(texts, rule)) throw new PlaintextRefused();
}

/** Shortest base64 run an envelope body can open with (its fixed header). */
// ponytail: the prefix "enc:v2:" holds no regex metacharacter, so it is not escaped.
const ENVELOPE_IN_TEXT = new RegExp(
  `${ENVELOPE_PREFIX}[A-Za-z0-9+/]{${Math.floor(ENVELOPE_MIN_BYTES / 3) * 4}}`,
);

/** Does any of these texts carry an envelope? Run over what the browser sent
 *  for a private turn (transcript + note), before composing: ciphertext there
 *  is a client bug, and the turn must fail rather than send it to a model. */
export function containsCiphertext(texts: readonly string[]): boolean {
  return texts.some((t) => ENVELOPE_IN_TEXT.test(t));
}

/** Messages one ciphertext append may carry (a later slice bulk-uploads a
 *  whole transcript through the same route, in calls of this size). */
export const MAX_PRIVATE_APPEND_MESSAGES = 500;

/** One message the browser stores in a private chat — ciphertext only. `id` is
 *  minted by the browser (it binds the ciphertext to it before the row exists).
 *  With `swipes`, `content` must be the SAME envelope string as
 *  `swipes[swipeId ?? 0]` (the store's `content === swipes[swipe_id]` invariant;
 *  two sealings of one text differ, so equality is on the string). */
export const PrivateMessageSchema = z
  .object({
    id: z.uuid(),
    role: z.enum(STORED_ROLES),
    content: EnvelopeSchema,
    /** ms epoch; defaults to now, clamped to now. */
    at: z.number().int().nonnegative().optional(),
    hidden: z.boolean().optional(),
    swipes: z.array(EnvelopeSchema).min(1).max(MAX_SWIPES_PER_MESSAGE).optional(),
    swipeId: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine(
    (m) =>
      m.swipes
        ? m.role === "character" && m.swipes[m.swipeId ?? 0] === m.content
        : m.swipeId === undefined,
    "swipes belong to a character message, and content must equal swipes[swipeId].",
  );
export type PrivateMessage = z.infer<typeof PrivateMessageSchema>;

/** `POST /api/chats/[id]/private/messages` — append in order. */
export const PrivateMessagesBodySchema = z
  .object({ messages: z.array(PrivateMessageSchema).min(1).max(MAX_PRIVATE_APPEND_MESSAGES) })
  .strict();
export type PrivateMessagesBody = z.infer<typeof PrivateMessagesBodySchema>;

/** The character's opener, returned by the create route for a PRIVATE chat
 *  instead of being seeded server-side (a seeded row would be plaintext). Card
 *  text, not chat text: the browser encrypts and appends it. */
export const PrivateChatSeedSchema = z.object({
  firstMessage: z.string().nullable(),
  alternateGreetings: z.array(z.string()),
});
export type PrivateChatSeed = z.infer<typeof PrivateChatSeedSchema>;

// The private TURN: the browser decrypts the history and sends it as plaintext,
// request-scoped — the server composes from it, holds it in memory for this
// request, and writes none of it.

export const PRIVATE_TURN_MODES = ["reply", "swipe", "continue"] as const;
export type PrivateTurnMode = (typeof PRIVATE_TURN_MODES)[number];

/** Messages one private turn may carry. The browser trims to the model's
 *  budget first (`GET …/private/budget`); this is the insane-input guard. */
export const MAX_PRIVATE_TRANSCRIPT_MESSAGES = 5_000;
/** Worst-case JSON bytes per character (`\uXXXX`). */
const JSON_WORST_BYTES_PER_CHAR = 6;
/** Total transcript + note characters per turn — sized so even a worst-case
 *  encoding stays under the platform body ceiling, which TRUNCATES past it
 *  (CLAUDE.md, Deployment). */
export const MAX_PRIVATE_TRANSCRIPT_CHARS = Math.floor(MAX_REQUEST_BODY_BYTES / JSON_WORST_BYTES_PER_CHAR);

/** `POST /api/chats/[id]/messages` on a PRIVATE chat (a normal chat refuses
 *  it, and a private chat refuses the normal body — both 400). */
export const PrivateTurnBodySchema = z
  .object({
    /** Oldest → newest, already decrypted by the browser. `reply` / `swipe`:
     *  ends on the turn to answer (a swipe has already dropped the reply being
     *  re-rolled). `continue`: ends on the character reply to extend. */
    transcript: z
      .array(
        z
          .object({
            role: z.enum(STORED_ROLES),
            content: z.string().max(MAX_MESSAGE_CHARS),
            hidden: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_PRIVATE_TRANSCRIPT_MESSAGES),
    mode: z.enum(PRIVATE_TURN_MODES),
    /** The chat's author's note, decrypted — replaces the stored (encrypted)
     *  one for this turn. Absent/"" = the user's settings default applies. */
    authorsNote: z.string().max(MAX_MESSAGE_CHARS).optional(),
    /** The id the browser will store the reply under (usage/trace metadata). */
    replyMessageId: z.uuid().optional(),
    fakeInference: z.custom<FakeInferenceOverride>().optional(),
  })
  .strict()
  .refine(
    (b) =>
      b.transcript.reduce((n, m) => n + m.content.length, b.authorsNote?.length ?? 0) <=
      MAX_PRIVATE_TRANSCRIPT_CHARS,
    `The conversation is too long to send (over ${MAX_PRIVATE_TRANSCRIPT_CHARS} characters).`,
  );
export type PrivateTurnBody = z.infer<typeof PrivateTurnBodySchema>;

// ── Slice 4: crossing the line (§11.3) ──────────────────────────────────────

/** 409 code of "Make private": the private copy does not check out against
 *  the original, so nothing was deleted. */
export const COPY_MISMATCH_CODE = "copy_mismatch";

/** Why "Make private" is not offered for a chat (the preflight's `reason`):
 *  the pass has lapsed · the chat is in the trash (`not_available`) · it is
 *  already private · the launch switch is off (`unavailable`) · it is over the
 *  bound a private chat can be copied out / published at (`too_long` — see
 *  `exceedsPrivateTranscriptBound`), so it would be locked in for good. */
export const MAKE_PRIVATE_REFUSALS = [
  PRIVATE_PASS_LAPSED_CODE,
  "not_available",
  "already_private",
  "unavailable",
  "too_long",
] as const;
export type MakePrivateRefusal = (typeof MAKE_PRIVATE_REFUSALS)[number];

/** `GET /api/chats/[id]/make-private` — the modal's preflight, on a NORMAL chat. */
export const MakePrivatePreflightSchema = z.object({
  eligible: z.boolean(),
  reason: z.enum(MAKE_PRIVATE_REFUSALS).optional(),
  messageCount: z.number().int().nonnegative(),
  /** Images anchored to this chat that show in My images (refused ones don't). */
  imageCount: z.number().int().nonnegative(),
  /** Blocked (screen-refused) image requests of this chat — kept as a
   *  moderation record, never deleted by "Make private". */
  blockedImageCount: z.number().int().nonnegative(),
  published: z.boolean(),
});
export type MakePrivatePreflight = z.infer<typeof MakePrivatePreflightSchema>;

/** A chat past this cannot be copied back out (`CopyToNormalBodySchema`) or
 *  published (`PublishTranscriptSchema`) once private — the same two caps.
 *  `chars` counts every message's text AND every swipe, plus title and note. */
export function exceedsPrivateTranscriptBound({ messages, chars }: { messages: number; chars: number }): boolean {
  return messages > MAX_PRIVATE_TRANSCRIPT_MESSAGES || chars > MAX_PRIVATE_TRANSCRIPT_CHARS;
}

/** `POST /api/chats/[id]/make-private` — finalize after the browser stored the
 *  sealed copy in `privateChatRef`. `originalVersion` is the original's
 *  `version` as the browser read it: the delete happens only if it still
 *  matches (every write to a chat bumps it), so nothing the browser did not
 *  copy is ever deleted. */
export const MakePrivateBodySchema = z
  .object({
    privateChatRef: z.string().min(1).max(64),
    deleteImages: z.boolean(),
    originalVersion: z.number().int().nonnegative(),
  })
  .strict();
export type MakePrivateBody = z.infer<typeof MakePrivateBodySchema>;

/** What `hardDeleteChat` did to the chat's images. */
export const HardDeleteImagesSchema = z.object({
  /** Left in My images, unanchored (unencrypted). */
  detached: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
});
export const MakePrivateResultSchema = z.object({ ok: z.literal(true), images: HardDeleteImagesSchema });
export type MakePrivateResult = z.infer<typeof MakePrivateResultSchema>;

/** Total characters a decrypted transcript may carry (copy-to-normal, publish a
 *  copy) — the private turn's bound, for the same body-ceiling reason. */
function transcriptChars(messages: ReadonlyArray<{ content: string; swipes?: readonly string[] }>): number {
  return messages.reduce(
    (n, m) => n + m.content.length + (m.swipes ?? []).reduce((s, w) => s + w.length, 0),
    0,
  );
}

/** One decrypted message the browser copies into a NORMAL chat. */
const PlainCopyMessageSchema = z
  .object({
    role: z.enum(STORED_ROLES),
    content: z.string().max(MAX_MESSAGE_CHARS),
    hidden: z.boolean().optional(),
    swipes: z.array(z.string().max(MAX_MESSAGE_CHARS)).min(1).max(MAX_SWIPES_PER_MESSAGE).optional(),
    swipeId: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine(
    (m) =>
      m.swipes
        ? m.role === "character" && m.swipes[m.swipeId ?? 0] === m.content
        : m.swipeId === undefined,
    "swipes belong to a character message, and content must equal swipes[swipeId].",
  );

/** `POST /api/chats/[id]/copy-to-normal` — PLAINTEXT, by the user's explicit
 *  act (§11.2: allowed when lapsed). The route refuses any envelope in it. */
export const CopyToNormalBodySchema = z
  .object({
    title: z.string().max(CHAT_TITLE_MAX),
    /** The chat's author's note, decrypted (absent/"" = none). */
    authorsNote: z.string().max(MAX_MESSAGE_CHARS).optional(),
    messages: z.array(PlainCopyMessageSchema).min(1).max(MAX_PRIVATE_TRANSCRIPT_MESSAGES),
  })
  .strict()
  .refine(
    (b) =>
      !exceedsPrivateTranscriptBound({
        messages: b.messages.length,
        chars: transcriptChars(b.messages) + b.title.length + (b.authorsNote?.length ?? 0),
      }),
    `The conversation is too long to copy (over ${MAX_PRIVATE_TRANSCRIPT_CHARS} characters).`,
  );
export type CopyToNormalBody = z.infer<typeof CopyToNormalBodySchema>;

/** `POST /api/community/chats` `transcript` — the decrypted visible transcript
 *  of a PRIVATE source (required then, refused for a normal one). Hidden
 *  messages and unselected swipes are the browser's to leave out. */
export const PublishTranscriptSchema = z
  .array(z.object({ role: z.enum(STORED_ROLES), content: z.string().max(MAX_MESSAGE_CHARS) }).strict())
  .min(1)
  .max(MAX_PRIVATE_TRANSCRIPT_MESSAGES)
  .refine(
    (t) => transcriptChars(t) <= MAX_PRIVATE_TRANSCRIPT_CHARS,
    `The conversation is too long to publish (over ${MAX_PRIVATE_TRANSCRIPT_CHARS} characters).`,
  );
export type PublishTranscript = z.infer<typeof PublishTranscriptSchema>;

/** A generous upper bound on characters per token, for the browser's trim:
 *  history past `inputBudgetTokens × this` characters certainly cannot fit, so
 *  dropping it loses nothing; the server's composer then trims precisely and
 *  reports what it left out (`omittedMessages` on the turn notice). */
export const CHARS_PER_TOKEN_CEILING = 8;

/** `GET /api/chats/[id]/private/budget` — numbers only, for the model the next
 *  turn would use. */
export const PrivateBudgetSchema = z.object({
  model: z.string(),
  contextWindow: z.number().int().nonnegative(),
  /** Everything the prompt may hold (card + notes + history); history alone
   *  gets less. */
  inputBudgetTokens: z.number().int().nonnegative(),
  charsPerTokenCeiling: z.number().positive(),
  maxTranscriptMessages: z.number().int().positive(),
  maxTranscriptChars: z.number().int().positive(),
});
export type PrivateBudget = z.infer<typeof PrivateBudgetSchema>;
