"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { personaEditorUrl } from "@/lib/app-urls";
import { PERSONA_ACTIVE_API, personaApi } from "@/lib/api-urls";

export function PersonaListActions({
  personaRef,
  isActive,
  isDefault,
  isPublished = false,
}: {
  /** The persona's humane short ref — §10 A2's one id: the Edit link's URL and
   *  the API mutations below both name it by this. NOT spelled `ref`: React
   *  reserves that prop name. */
  personaRef: string;
  isActive: boolean;
  isDefault: boolean;
  /** Live on a public page — deleting then leaves a permanent tombstone (§1.3). */
  isPublished?: boolean;
}) {
  const router = useRouter();
  const activate = useAsyncAction(async (body: { activeId: string } | { defaultId: string }) => {
    await apiSend("PUT", PERSONA_ACTIVE_API, body);
    router.refresh();
  });
  const [confirming, setConfirming] = useState(false);
  // A failed delete keeps the dialog open with the reason in it, so the confirm
  // button is the retry (rule 13).
  const remove = useAsyncAction(async () => {
    await apiSend("DELETE", personaApi(personaRef));
    setConfirming(false);
    router.refresh();
  });
  // Which of the two PUT buttons is in flight — they share one action.
  const [pressed, setPressed] = useState<"activate" | "default" | null>(null);
  const busy = activate.busy || remove.busy;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Link href={personaEditorUrl(personaRef)}>
          <Button variant="outline" size="sm">
            Edit
          </Button>
        </Link>
        {!isActive ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setPressed("activate");
              void activate.run({ activeId: personaRef });
            }}
            disabled={busy}
          >
            {/* "Make active", not "Use this persona": since slice 3b the latter
                is the public page's COPY action, and two different meanings on
                one word in one product is a bug report waiting to happen. */}
            {activate.busy && pressed === "activate" ? "…" : "Make active"}
          </Button>
        ) : null}
        {!isDefault ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setPressed("default");
              void activate.run({ defaultId: personaRef });
            }}
            disabled={busy}
          >
            {activate.busy && pressed === "default" ? "…" : "Set as default"}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            remove.reset();
            setConfirming(true);
          }}
          disabled={busy}
          className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
        >
          Delete
        </Button>
      </div>
      {/* The buttons above stay the retry (rule 13). */}
      {activate.error ? (
        <p role="alert" className="text-xs text-destructive">
          {pressed === "default" ? "Couldn’t set the default persona" : "Couldn’t make this persona active"}: {activate.error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title="Delete this persona?"
        description={
          <>
            {isPublished
              ? "Its public page becomes a permanent, attributed tombstone. This can’t be undone."
              : "This can’t be undone."}
            {remove.error ? (
              <span role="alert" className="mt-2 block text-destructive">
                {remove.error}
              </span>
            ) : null}
          </>
        }
        confirmLabel="Delete persona"
        destructive
        busy={remove.busy}
        onConfirm={() => void remove.run()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
