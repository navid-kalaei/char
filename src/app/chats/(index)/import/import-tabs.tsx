"use client";

import { PageTitle } from "@/components/page";
import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ImportPanel } from "./import-panel";
import { ChatImportPanel } from "./chat-import-panel";

type Tab = "character" | "chats";

const TABS: Array<{ id: Tab; label: string; blurb: string }> = [
  {
    id: "character",
    label: "Character",
    blurb:
      "Upload a character card file, or import one by URL from chub.ai, characterhub, janitorai, pygmalion.chat, AICharacterCards, RisuAI, or Perchance.",
  },
  {
    id: "chats",
    label: "Chats",
    blurb:
      "Bring your SillyTavern conversations over. Drop the .jsonl chat files and pick which character each one belongs to.",
  },
];

/**
 * The two halves of "bring my stuff over" in one place. They're tabs rather than
 * separate pages because they're a sequence, not alternatives: a chat can't be
 * imported until its CHARACTER exists, so the chat tab's dead end ("you need the card
 * first") has to be one click from the fix, not one navigation away.
 */
export function ImportTabs({ allowUnsafeFormats }: { allowUnsafeFormats: boolean }) {
  const [tab, setTab] = useState<Tab>("character");
  const active = TABS.find((t) => t.id === tab) ?? TABS[0];

  return (
    <Tabs value={tab} onValueChange={(v) => setTab(v === "chats" ? "chats" : "character")}>
      <header className="mb-6 space-y-1">
        <PageTitle>Import</PageTitle>
      </header>

      <TabsList aria-label="What to import" className="mb-4">
        {TABS.map((t) => (
          <TabsTrigger key={t.id} value={t.id}>
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>

      <p className="mb-5 border-b pb-4 text-sm text-muted-foreground sm:mb-8 sm:pb-6">{active?.blurb}</p>

      <TabsContent value="character">
        <ImportPanel allowUnsafeFormats={allowUnsafeFormats} />
      </TabsContent>
      <TabsContent value="chats">
        <ChatImportPanel onGoToCharacters={() => setTab("character")} />
      </TabsContent>
    </Tabs>
  );
}
