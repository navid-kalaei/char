"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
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
    <>
      <header className="mb-6 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Import</h1>
      </header>

      <div role="tablist" aria-label="What to import" className="mb-4 flex gap-1 border-b">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            id={`import-tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`import-panel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={cn(
              "-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors",
              tab === t.id
                ? "border-foreground text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <p className="mb-8 border-b pb-6 text-sm text-muted-foreground">{active?.blurb}</p>

      <div
        role="tabpanel"
        id={`import-panel-${tab}`}
        aria-labelledby={`import-tab-${tab}`}
      >
        {tab === "character" ? (
          <ImportPanel allowUnsafeFormats={allowUnsafeFormats} />
        ) : (
          <ChatImportPanel onGoToCharacters={() => setTab("character")} />
        )}
      </div>
    </>
  );
}
