import { z } from "zod";
import { STORED_ROLES } from "@/lib/inference/message-roles";
import { pagedSchema } from "@/lib/validators";

/**
 * The admin chat viewer's wire shapes (rule 11: ONE declaration, read by the
 * server module that builds them and the client that parses them). Pure and
 * client-safe — the server half is `admin-chat-list.ts`.
 */

/** One row of the paged list: what the left pane shows, never the messages. */
export const AdminChatRowSchema = z.object({
  chatRef: z.string(),
  /** `adminChatLabel` — the title, else the first user line. */
  title: z.string(),
  /** The pinned snapshot this chat composes against (the name's fallback). */
  characterId: z.string(),
  characterName: z.string().nullable(),
  messageCount: z.number().int().nonnegative(),
  lastActivityAt: z.number(),
  /** Distinct chat models, in first-use order (the model timeline, rolled up). */
  modelSummary: z.array(z.string()),
  archived: z.boolean(),
  deleted: z.boolean(),
  /** A private (zero-access) chat: the viewer shows metadata only — `title` is
   *  the fixed "Private chat" label, and a transcript's `messages` is [] and
   *  `summary` is "". There is no text for an admin to read. */
  private: z.boolean(),
});
export type AdminChatRow = z.infer<typeof AdminChatRowSchema>;

export const AdminChatListPageSchema = pagedSchema(AdminChatRowSchema);
export type AdminChatListPage = z.infer<typeof AdminChatListPageSchema>;

/** A message as the export carries it (`toExportedMessage`), minus the
 *  per-generation metrics the viewer never renders. */
const AdminChatMessageSchema = z.object({
  id: z.string().optional(),
  role: z.enum(STORED_ROLES),
  content: z.string(),
  at: z.number(),
  hidden: z.boolean().optional(),
  swipes: z.array(z.string()).optional(),
  swipe_id: z.number().int().optional(),
});

/** ONE chat, loaded when an admin opens it. */
export const AdminChatTranscriptSchema = z.object({
  chat: AdminChatRowSchema.omit({ modelSummary: true, lastActivityAt: true }).extend({
    createdAt: z.number(),
    summary: z.string(),
    messages: z.array(AdminChatMessageSchema),
  }),
  /** The chat's inference timeline (`chatModelTimelines`), oldest first. */
  timeline: z.array(z.object({ model: z.string(), atMs: z.number() })),
});
export type AdminChatTranscript = z.infer<typeof AdminChatTranscriptSchema>;

const LABEL_MAX = 50;

/** The row's label: the chat's title, else its first user line, clipped —
 *  the old viewer's `chatLabel`, now applied on the server. */
export function adminChatLabel(title: string, firstUserLine: string | null | undefined): string {
  if (title.trim()) return title;
  if (firstUserLine == null) return "Untitled chat";
  const clean = firstUserLine.replace(/\s+/g, " ").trim();
  return clean.length > LABEL_MAX ? clean.slice(0, LABEL_MAX - 3) + "…" : clean || "Untitled chat";
}
