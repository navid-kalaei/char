"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { lorebookEditorUrl } from "@/lib/app-urls";
import { lorebookApi } from "@/lib/api-urls";

export function LorebookListActions({
  lorebookRef,
}: {
  /** The book's humane short ref — §10 A2's one id: the Open link's URL and the
   *  DELETE below both name it by this. NOT `ref`: React reserves that prop. */
  lorebookRef: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!confirm("Delete this lorebook and all its entries?")) return;
    setBusy(true);
    try {
      await apiSend("DELETE", lorebookApi(lorebookRef));
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex gap-2">
      <Link href={lorebookEditorUrl(lorebookRef)}>
        <Button variant="outline" size="sm">
          Open
        </Button>
      </Link>
      <Button
        variant="ghost"
        size="sm"
        onClick={remove}
        disabled={busy}
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        {busy ? "…" : "Delete"}
      </Button>
    </div>
  );
}
