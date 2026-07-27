"use client";

// The persona publish flow (community slice 3a, persona wireframe §01): the
// first IrreversibilityModal mount, plus the §10.2 avatar-gate step — when the
// server refuses non-generated avatar bytes, the user generates one inline
// (persona-rooted 2c modal) or explicitly publishes avatar-less. Never a
// dead-end: every path out of the gate can still publish.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ApiError, apiSend } from "@/lib/api-client";
import { PersonaPublishedSchema, type PersonaPublished } from "@/lib/community/validators";
import type { Persona } from "@/lib/personas/persona-types";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { IrreversibilityModal } from "@/components/community/irreversibility-modal";
import { PersonaAvatarModal } from "@/components/images/avatar-generation-modal";

export interface PublishedState {
  publicId: string;
  currentSeq: number;
  removed: boolean;
}

type Step = null | "confirm" | "avatarGate" | "generate" | "done";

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
  const router = useRouter();
  const [step, setStep] = React.useState<Step>(null);
  const [gateBusy, setGateBusy] = React.useState(false);
  const [gateError, setGateError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<PersonaPublished | null>(null);
  const [copied, setCopied] = React.useState(false);

  const isRepublish = published !== null && !published.removed;
  const nextSeq = isRepublish ? published.currentSeq + 1 : 1;

  const publish = React.useCallback(
    async (avatarless: boolean) => {
      const res = await apiSend(
        "POST",
        `/api/community/personas/${encodeURIComponent(persona.id)}/publish`,
        { avatarless },
        PersonaPublishedSchema,
      );
      setDone(res);
      setCopied(false);
      setStep("done");
      router.refresh();
    },
    [persona.id, router],
  );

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

  const preview = (
    <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
      <Avatar className="h-11 w-11 shrink-0 border border-border">
        {persona.avatarPath ? <AvatarImage src={persona.avatarPath} alt="" /> : null}
        <AvatarFallback className="text-sm font-semibold">
          {(persona.name || "?").slice(0, 2).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{persona.name}</p>
        <p className="line-clamp-3 text-xs leading-relaxed text-muted-foreground">
          {persona.description || <span className="italic">No description.</span>}
        </p>
        <p className="mt-1.5 text-[11px] text-muted-foreground/70">
          published as{" "}
          <span className="font-medium text-muted-foreground">
            {publisher.name}
            {publisher.handle ? ` · @${publisher.handle}` : ""}
          </span>
        </p>
      </div>
    </div>
  );

  return (
    <section className="space-y-3 rounded-xl border bg-card p-6">
      <h2 className="text-lg font-semibold">Community</h2>
      {isRepublish && published ? (
        <p className="text-sm text-muted-foreground">
          Published as{" "}
          <Link
            href={`/p/${encodeURIComponent(published.publicId)}`}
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
        <Button type="button" onClick={() => setStep("confirm")} disabled={dirty}>
          {isRepublish ? `Publish update (v${nextSeq})` : "Publish persona →"}
        </Button>
        {dirty ? (
          <span className="text-xs text-muted-foreground">Save your changes first.</span>
        ) : null}
      </div>

      <IrreversibilityModal
        open={step === "confirm"}
        onClose={() => setStep(null)}
        title={isRepublish ? "Publish an update — permanently" : "Publish this persona — permanently"}
        preview={preview}
        consequences={[
          { icon: "✕", text: <>Can <strong>never</strong> be made private again.</> },
          { icon: "✕", text: "Deleting later leaves a permanent, attributed tombstone." },
          { icon: "◱", text: "Anyone can view it, and future community features let anyone copy it." },
          {
            icon: "⎘",
            text: (
              <>
                This becomes <strong>version {nextSeq}</strong> — future edits publish as new
                versions; every version stays frozen &amp; public.
              </>
            ),
          },
        ]}
        agreeLabel="I understand publishing is permanent."
        confirmLabel={isRepublish ? `Publish v${nextSeq}` : "Publish persona"}
        onConfirm={async () => {
          try {
            await publish(false);
          } catch (err) {
            // The §10.2 gate is a fork in the flow, not an error to display.
            if (err instanceof ApiError && err.code === "avatar_not_generated") {
              setGateError(null);
              setStep("avatarGate");
              return;
            }
            throw err; // screen refusal / outage — shown in place, inputs kept
          }
        }}
      />

      {/* §10.2 avatar gate — two ways forward, never a dead end. */}
      <Modal
        open={step === "avatarGate"}
        onClose={() => setStep(null)}
        title="This avatar can't go public"
        className="sm:max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Public avatars must be generated on Char — uploaded images can&rsquo;t be published.
            Generate an avatar for <span className="font-medium text-foreground">{persona.name}</span>,
            or publish without one (the page shows a neutral avatar).
          </p>
          {gateError ? (
            <p role="alert" className="text-sm text-destructive">
              {gateError}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setStep(null)} disabled={gateBusy}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={gateBusy}
              onClick={async () => {
                setGateBusy(true);
                setGateError(null);
                try {
                  await publish(true);
                } catch (err) {
                  setGateError(err instanceof Error ? err.message : "Publishing failed. Try again.");
                } finally {
                  setGateBusy(false);
                }
              }}
            >
              {gateBusy ? "Publishing…" : "Publish without avatar"}
            </Button>
            <Button type="button" onClick={() => setStep("generate")} disabled={gateBusy}>
              Generate an avatar
            </Button>
          </div>
        </div>
      </Modal>

      <PersonaAvatarModal
        open={step === "generate"}
        // The modal calls onApply THEN onClose on success, so a successful
        // apply has already moved us to "confirm" by the time this runs — a
        // plain setStep("avatarGate") here would clobber it back to the gate.
        // Only a real cancel (no apply) returns to the gate.
        onClose={() => setStep((prev) => (prev === "confirm" ? prev : "avatarGate"))}
        personaId={persona.id}
        name={persona.name}
        description={persona.description}
        reason="Publishing needs a generated avatar."
        onApplied={() => {
          // Applied to the persona (the §10.3 byte copy) — back to the confirm
          // step, whose preview now shows the new avatar. The user re-confirms;
          // the gate will pass.
          router.refresh();
          setStep("confirm");
        }}
      />

      {/* Success card (wireframe §01): quiet, links the new public page. */}
      <Modal
        open={step === "done" && done !== null}
        onClose={() => setStep(null)}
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
