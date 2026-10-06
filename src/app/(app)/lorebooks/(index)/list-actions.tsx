"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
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
  const [confirming, setConfirming] = useState(false);
  // A failed delete keeps the dialog open with the reason in it, so the confirm
  // button is the retry (rule 13).
  const remove = useAsyncAction(async () => {
    await apiSend("DELETE", lorebookApi(lorebookRef));
    setConfirming(false);
    router.refresh();
  });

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
        onClick={() => {
          remove.reset();
          setConfirming(true);
        }}
        className="text-destructive hover:bg-destructive/10 hover:text-destructive"
      >
        Delete
      </Button>
      <ConfirmDialog
        open={confirming}
        title="Delete this lorebook?"
        description={
          <>
            All its entries are deleted with it. This can’t be undone.
            {remove.error ? (
              <span role="alert" className="mt-2 block text-destructive">
                {remove.error}
              </span>
            ) : null}
          </>
        }
        confirmLabel="Delete lorebook"
        destructive
        busy={remove.busy}
        onConfirm={() => void remove.run()}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
