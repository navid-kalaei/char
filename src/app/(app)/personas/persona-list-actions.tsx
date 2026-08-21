"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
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
  const [busy, setBusy] = useState<null | "activate" | "default" | "delete">(null);

  async function makeActive() {
    setBusy("activate");
    try {
      await apiSend("PUT", PERSONA_ACTIVE_API, { activeId: personaRef });
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  async function makeDefault() {
    setBusy("default");
    try {
      await apiSend("PUT", PERSONA_ACTIVE_API, { defaultId: personaRef });
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const warning = isPublished
      ? "Delete this persona? Its public page becomes a permanent, attributed tombstone — this can't be undone."
      : "Delete this persona?";
    if (!confirm(warning)) return;
    setBusy("delete");
    try {
      await apiSend("DELETE", personaApi(personaRef));
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(null);
    }
  }

  return (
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
          onClick={makeActive}
          disabled={busy !== null}
        >
          {/* "Make active", not "Use this persona": since slice 3b the latter
              is the public page's COPY action, and two different meanings on
              one word in one product is a bug report waiting to happen. */}
          {busy === "activate" ? "…" : "Make active"}
        </Button>
      ) : null}
      {!isDefault ? (
        <Button
          variant="ghost"
          size="sm"
          onClick={makeDefault}
          disabled={busy !== null}
        >
          {busy === "default" ? "…" : "Set as default"}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        onClick={remove}
        disabled={busy !== null}
        className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        {busy === "delete" ? "…" : "Delete"}
      </Button>
    </div>
  );
}
