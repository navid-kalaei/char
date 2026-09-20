"use client";

// The personas-page publish section (community slice 3a, persona wireframe
// §01). The actual confirm → avatar-gate → generate steps live in the shared
// PersonaPublishFlow (extracted in 4a so the chat-publish persona gate mounts
// the same flow); this section owns the trigger, the removed-publication card
// and the success/link modal.

import * as React from "react";
import Link from "next/link";
import { type PersonaPublished } from "@/lib/community/validators";
import { ogImageUrl, personaUrl } from "@/lib/community/urls";
import type { EntityViewProps } from "@/lib/community/analytics";
import type { Persona } from "@/lib/personas/persona-types";
import { Button, buttonVariants } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { PersonaPublishFlow } from "@/components/community/persona-publish-flow";
import { SharePanel } from "@/components/community/share-sheet";
import { cn } from "@/lib/utils";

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

  const isRepublish = published !== null && !published.removed;
  const nextSeq = isRepublish ? published.currentSeq + 1 : 1;

  if (published?.removed) {
    return (
      <section className="space-y-2 rounded-xl border bg-card p-6">
        <h2 className="text-lg font-semibold">Community</h2>
        <p className="text-sm text-muted-foreground">
          This persona’s public page was removed. It can’t be republished.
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
          Publishing puts this persona on a public page anyone can view. It’s permanent.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={() => setFlowActive(true)} disabled={dirty} data-attr="publish:persona-entry">
          {isRepublish ? `Publish update (v${nextSeq})` : "Publish persona →"}
        </Button>
        {dirty ? (
          <span className="text-xs text-muted-foreground">Save your changes first.</span>
        ) : null}
      </div>

      <PersonaPublishFlow
        persona={{
          ref: persona.id,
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
        }}
      />

      {/* Success card (hi-fi §01): a green ✓, the share sheet the public page
          itself mounts, and the one blue action that takes them to it.

          §01's second button was "Share", and this file used to note that it
          couldn't have one because the §9 entity contract wasn't in scope. It
          is — publicId, name and the publisher handle are all right here — so
          the deviation is closed: `SharePanel` is the SAME component the
          persona's public page mounts, which also fixes the raw site-relative
          path that used to be printed as if it were the link. */}
      <Modal
        open={done !== null}
        onClose={() => setDone(null)}
        title={
          <span className="flex items-center gap-2.5">
            <span
              aria-hidden
              className="flex size-6.5 shrink-0 items-center justify-center rounded-7 bg-success/20 text-[13px] text-success"
            >
              ✓
            </span>
            {persona.name} is live
          </span>
        }
        className="sm:max-w-md"
      >
        {done ? (
          <div className="ph-no-capture space-y-3">
            <p aria-live="polite" className="text-sm text-muted-foreground">
              {done.seq === 1 ? (
                <>Your persona now has a public page.</>
              ) : (
                <>
                  Version {done.seq} is now the public version. Older versions stay visible in the
                  page’s history.
                </>
              )}
            </p>
            {/* Negative inset + hairline frame: the panel's rows are edge-to-edge
                by design, and Modal's body carries its own padding. */}
            <div className="-mx-1.5 overflow-hidden rounded-xl border">
              <SharePanel
                path={done.url}
                ogPath={ogImageUrl("p", done.publicId)}
                title={persona.name}
                entity={personaEntity(done.publicId, persona.name, publisher.handle)}
              />
            </div>
            <Link
              href={done.url}
              onClick={() => setDone(null)}
              className={cn(buttonVariants(), "w-full")}
            >
              View persona page
            </Link>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}

/** The §9 entity contract for a persona page — the same shape `/p/[id]` hands
 *  TrackEntityView, so a share from here and a share from there aggregate on
 *  one key (rule 11). */
function personaEntity(publicId: string, name: string, handle: string | null): EntityViewProps {
  return { entity_kind: "persona", entity_id: publicId, entity_name: name, creator_handle: handle };
}
