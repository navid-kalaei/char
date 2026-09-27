// Chat message type scale — shared by the chat room (client) and the public
// story page (server), so this module stays free of "use client": a server
// component importing a constant from a client module gets a reference, not
// the string. Scale: body 14 › speaker 13 › meta 12.

/** Message body. Capped at a readable measure (~80 characters a line, zen's own; the
 *  desktop column ran to ~120); zen's 70ch column is already the measure, so
 *  the cap lifts there and zen (audit Z2) steps the size up from lg. Line
 *  height is the paragraph's own (MessageContent), not set here. */
export const MESSAGE_BODY_TEXT = "max-w-[54ch] text-[14px] zen:max-w-none zen:lg:text-[15px] zen:2xl:text-[16px]";

/** Speaker name above a character reply. */
export const MESSAGE_SPEAKER_TEXT = "text-[13px] font-semibold text-foreground";

/** Timestamps, markers and other small meta beside a message. */
export const MESSAGE_META_TEXT = "text-[12px]";
