"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function ChatHistoryRailActions({ characterId }: { characterId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function newChat() {
    setBusy(true);
    try {
      const res = await fetch(`/api/chats/${encodeURIComponent(characterId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "new" }),
      });
      if (!res.ok) {
        alert("Failed to start a new chat");
        return;
      }
      const data = (await res.json()) as { chat?: { id?: string } };
      const newId = data.chat?.id;
      if (newId) {
        router.push(
          `/chat/${encodeURIComponent(characterId)}/${encodeURIComponent(newId)}`
        );
      } else {
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button size="sm" variant="outline" onClick={newChat} disabled={busy}>
      {busy ? "…" : "+ New"}
    </Button>
  );
}
