"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";

export function LorebookListActions({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!confirm("Delete this lorebook and all its entries?")) return;
    setBusy(true);
    try {
      await apiSend("DELETE", `/api/lorebooks/${id}`);
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex gap-2">
      <Link href={`/lorebooks/${id}`}>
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
