import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * The AI-disclosure line (legal L5 — EU AI Act Art. 50(1), Cal. SB 243, NY GBL
 * Art. 47): the person in a conversation must be told, in the conversation,
 * that the other side is an AI. The ONE wording lives here (fragility rule 3);
 * every surface mounts this component, guarded by `ai-disclosure.test.ts`.
 *
 * No user content in it, so it needs no `ph-no-capture` of its own.
 */
export const AI_DISCLOSURE = "You’re chatting with an AI character, not a real person.";

/** The short form for tight chrome (the published-story ribbon). */
export const AI_DISCLOSURE_SHORT = "AI-generated fiction";

/** The wellbeing section of /terms — the helpline + the self-harm statement. */
export const SAFETY_HREF = "/terms#safety";

/**
 * Under the chat composer: present on every viewport, in zen and in image
 * mode — the header collapses on scroll and zen removes it, so the composer
 * strip is the one place that is always on screen.
 */
export function AiDisclosure({ className }: { className?: string }) {
  return (
    <p data-testid="ai-disclosure" className={cn("text-center text-[11px] leading-4 text-muted-foreground", className)}>
      {AI_DISCLOSURE}{" "}
      <Link href={SAFETY_HREF} className="underline underline-offset-2 transition-colors hover:text-foreground">
        Safety
      </Link>
    </p>
  );
}
