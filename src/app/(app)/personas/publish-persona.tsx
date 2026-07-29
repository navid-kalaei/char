"use client";

// The personas-page publish section (community slice 3a, persona wireframe
// §01). The actual confirm → avatar-gate → generate steps live in the shared
// PersonaPublishFlow (extracted in 4a so the chat-publish persona gate mounts
// the same flow); this section owns the trigger, the removed-publication card
// and the success/link modal.

import * as React from "react";
import Link from "next/link";
import { type PersonaPublished } from "@/lib/community/validators";
import { personaUrl } from "@/lib/community/urls";
import type { Persona } from "@/lib/personas/persona-types";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { PersonaPublishFlow } from "@/components/community/persona-publish-flow";

export interface PublishedState {
  publicId: string;
  currentSeq: number;
  removed: boolean;
}

export function PublishPersonaSection({
  persona,
  published,
  publisher,
  dirty,
}: {
  /** The SAVED persona — what the server would actually publish. */
  persona: Persona;
  published: PublishedState | null;
  /** The signed-in identity the publish will be attributed to. */
  publisher: { name: string; handle: string | null };
  /** Unsaved edits in the form — publishing then would surprise (the server
   *  snapshots the saved row), so the CTA asks for a save first. */
  dirty: boolean;
}) {
  const [flowActive, setFlowActive] = React.useState(false);
  const [done, setDone] = React.useState<PersonaPublished | null>(null);
  const [copied, setCopied] = React.useState(false);

  const isRepublish = published !== null && !published.removed;
  const nextSeq = isRepublish ? published.currentSeq + 1 : 1;

  if (published?.removed) {
    return (
      <section className="space-y-2 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Community</h2>
        <p className="text-sm text-muted-foreground">
          This persona&rsquo;s public page was removed. It can&rsquo;t be republished.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">Community</h2>
      {isRepublish && published ? (
        <p className="text-sm text-muted-foreground">
          Published as{" "}
          <Link
            href={personaUrl(published.publicId, persona.name)}
            className="font-medium underline underline-offset-4 hover:text-foreground"
          >
            v{published.currentSeq} — view the public page
          </Link>
          . Publishing again adds v{nextSeq}; every version stays frozen and public.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          Publishing puts this persona on a public page anyone can view. It&rsquo;s permanent.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => setFlowActive(true)} disabled={dirty}>
          {isRepublish ? `Publish update (v${nextSeq})` : "Publish persona →"}
        </Button>
        {dirty ? (
          <span className="text-xs text-muted-foreground">Save your changes first.</span>
        ) : null}
      </div>

      <PersonaPublishFlow
        persona={{
          id: persona.id,
          name: persona.name,
          description: persona.description,
          avatarPath: persona.avatarPath ?? null,
        }}
        publisher={publisher}
        nextSeq={nextSeq}
        active={flowActive}
        onClose={() => setFlowActive(false)}
        onPublished={(res) => {
          setFlowActive(false);
          setDone(res);
          setCopied(false);
        }}
      />

      {/* Success card (wireframe §01): quiet, links the new public page. */}
      <Modal
        open={done !== null}
        onClose={() => setDone(null)}
        title={`${persona.name} is live`}
        className="sm:max-w-md"
      >
        {done ? (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {done.seq === 1 ? (
                <>Your persona now has a public page.</>
              ) : (
                <>
                  Version {done.seq} is now the public version. Older versions stay visible in the
                  page&rsquo;s history.
                </>
              )}
            </p>
            <p className="rounded-lg border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground">
              {done.url}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(new URL(done.url, window.location.origin).href);
                    setCopied(true);
                  } catch {
                    // Clipboard denied — the URL is visible above to copy by hand.
                  }
                }}
              >
                {copied ? "Copied ✓" : "Copy link"}
              </Button>
              <Link href={done.url}>
                <Button type="button">View persona page</Button>
              </Link>
            </div>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
