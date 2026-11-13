import { z } from "zod";
import { CHAT_VIEWS } from "@/lib/chat/chat-list-arrange";
import { pagedSchema } from "@/lib/validators";

/** What a private chat's row (and the usage page, admin list) calls it — the
 *  real title is chat text and is never shown outside the room. */
export const PRIVATE_CHAT_TITLE = "Private chat";

/**
 * One row of the /chats list — the ONE declaration (rule 11): the server shapes
 * it (`chat-list-page.ts`), `GET /api/chats` serves it, the client parses it.
 */
export const ChatRowSchema = z.object({
  /** The humane short refs (§10 A2) — the ONE id currency that reaches a
   *  client. They address the API as well as `chatUrl()`, and `chatRef` is
   *  unique, so it doubles as the React key: no uuid crosses the wire. */
  characterRef: z.string(),
  chatRef: z.string(),
  characterName: z.string(),
  characterAvatar: z.string(),
  title: z.string(),
  /** Plain prose (markdown already stripped by `plainExcerpt` on the server) —
   *  a `*"Nav."*` in a list row reads as a typo, not as emphasis. */
  preview: z.string(),
  messageCount: z.number().int().nonnegative(),
  updatedAt: z.number(),
  /** Real activity time — last message timestamp, falls back to createdAt. */
  activityAt: z.number(),
  /**
   * Relative-time label ("5m ago") preformatted on the server. The list lives in
   * a client component, so computing this in render there would call Date.now()
   * during hydration and drift from the SSR'd HTML — a hydration mismatch. Freeze
   * it server-side instead; it's a timestamp, staleness until refresh is fine.
   */
  activityLabel: z.string(),
  /** The full date for the label's tooltip — server-formatted for the same
   *  reason (a client Intl call would render in the viewer's zone and mismatch). */
  activityTitle: z.string(),
  isActive: z.boolean(),
  /** A private (zero-access) chat: `title` is `PRIVATE_CHAT_TITLE`, `preview`
   *  is "" and `published` is null — set by the server, never by the client. */
  private: z.boolean(),
  /** PRIVATE rows only: the chat's data key, wrapped by the user's master key
   *  (an envelope only the browser can open). Absent on a normal chat. */
  wrappedDek: z.string().optional(),
  /** PRIVATE rows only: the title as stored — an envelope the browser decrypts
   *  to replace `title` once unlocked, or "" when it has none. */
  encryptedTitle: z.string().optional(),
  isEmpty: z.boolean(),
  archived: z.boolean(),
  /** Live publication of this chat (slice 4a) — drives the Published badge +
   *  the public link. `anonymous` is owner-only information (§04), and the
   *  frozen stats ride along on the same row; `reactionCount` is the sum over
   *  the published messages (the /s index's number). */
  published: z
    .object({
      url: z.string(),
      anonymous: z.boolean(),
      viewCount: z.number(),
      forkCount: z.number(),
      reactionCount: z.number(),
    })
    .nullable(),
});
export type ChatRow = z.infer<typeof ChatRowSchema>;

/** One page of /chats: the rows of the asked view, plus what the header needs —
 *  the per-view tab counts (unfiltered by search or window, so a count never
 *  moves as you type) and how many drafts "Clear drafts" would really delete. */
export const ChatListPageSchema = pagedSchema(ChatRowSchema).extend({
  // Zod 4's record over an enum key is EXHAUSTIVE: every view must be present.
  counts: z.record(z.enum(CHAT_VIEWS), z.number().int().nonnegative()),
  clearableDrafts: z.number().int().nonnegative(),
});
export type ChatListPage = z.infer<typeof ChatListPageSchema>;
