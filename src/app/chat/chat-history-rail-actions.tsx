"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiSend } from "@/lib/api-client";
import { Button } from "@/components/ui/button";

export function ChatHistoryRailActions({ characterId }: { characterId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function newChat() {
    setBusy(true);
    try {
      const data = await apiSend<{ chat?: { id?: string } }>(
        "POST",
        `/api/chats/${encodeURIComponent(characterId)}`,
        { action: "new" },
      );
      const newId = data.chat?.id;
      if (newId) {
        router.push(
          `/chat/${encodeURIComponent(characterId)}/${encodeURIComponent(newId)}`
        );
      } else {
        router.refresh();
      }
    } catch {
      alert("Failed to start a new chat");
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
