"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IDEA_NEW_PATH } from "@/lib/app-urls";
import { stashStartFromIdea } from "@/lib/start-from-idea";

/**
 * "Start from this idea" on a public character page: the published origin
 * sentence lands in the VIEWER'S Spark box, prefilled and editable, with the
 * ordinary presses (suggest / create as written). Nothing is written on their
 * account until they press — and nothing about the publisher is reachable:
 * the page carries the sentence only, never the publisher's idea ref, so a
 * stranger can never open the publisher's cast or idea page (those 404 for
 * anyone but their owner). The owner tapping this simply gets their own
 * sentence back in Spark, which reopens their idea on press.
 *
 * `text` is the RAW stored sentence (`{{user}}` intact) so the copy keeps the
 * macro the creator pipeline resolves; the surface shows the templated form
 * beside it. A guest goes to sign in and comes back here.
 */
export function StartFromIdea({
  text,
  signedIn,
  returnTo,
}: {
  text: string;
  signedIn: boolean;
  returnTo: string;
}) {
  const router = useRouter();

  if (!signedIn) {
    return (
      <Link
        href={`/login?next=${encodeURIComponent(returnTo)}`}
        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        Sign in to start from this idea
        <ArrowRight className="h-3 w-3" aria-hidden />
      </Link>
    );
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="gap-1.5"
      onClick={() => {
        // A refused stash still opens Spark (blank) — the door is never
        // stranded on a storage nicety.
        stashStartFromIdea(text);
        router.push(IDEA_NEW_PATH);
      }}
    >
      Start from this idea
      <ArrowRight className="h-3.5 w-3.5" aria-hidden />
    </Button>
  );
}
