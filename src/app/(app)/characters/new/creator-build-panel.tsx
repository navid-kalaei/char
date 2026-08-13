"use client";

// INTERIM Build screen (design §03 is slice 5's). This is deliberately the
// smallest honest render of the build: the stage strip in plain language and the
// one finish line. It exists so slice 4's bar has somewhere true to route — the
// URL (`/characters/new?build=<characterRef>`) and the poll target are the parts
// meant to survive; slice 5 replaces the body with the real sheet.
//
// The sheet is a render of PERSISTED state plus a live tail, so a reload (or a
// return from the library) resumes with no client state to restore.

import Link from "next/link";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { Button } from "@/components/ui/button";
import { chatUrl, characterEditorUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  CREATOR_BUILD_SECTIONS,
  creatorBuildDetailWireSchema,
  type CreatorBuildSection,
} from "@/lib/characters/creator-schema";
import { creatorBuildKey } from "./creator-states";

const POLL_MS = 3_000;

/** The user-facing stage names — no pipeline vocabulary on screen. */
const STAGE_LABEL: Record<CreatorBuildSection, string> = {
  identity: "Identity",
  description: "Description",
  personality: "Personality",
  story: "Story",
  lore: "Lore",
  voice: "Voice & greeting",
  portrait: "Portrait",
};

export function CreatorBuildPanel({ characterRef }: { characterRef: string }) {
  const { data, error } = useApiQuery(creatorBuildKey(characterRef), creatorBuildDetailWireSchema, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => {
      if (!latest) return POLL_MS;
      const states = CREATOR_BUILD_SECTIONS.map((key) => latest.sections[key]?.state);
      // Nothing started yet, or something is still moving — including a portrait
      // that keeps rendering after the character is already chattable.
      return states.some((s) => s == null || s === "pending" || s === "running") ? POLL_MS : 0;
    },
  });

  if (!data) {
    return error ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn&rsquo;t load this build — it is still running on the server.{" "}
        <Link href="/library" className="text-primary hover:underline">
          Open my characters
        </Link>
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }

  const ready = data.status === "ready";
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1.5">
        <h1 className="text-[26px] font-bold leading-tight tracking-tight">
          {ready ? `${data.character.name} is ready` : `Building ${data.character.name}…`}
        </h1>
        {data.character.hook ? (
          <p className="text-sm italic text-muted-foreground">{data.character.hook}</p>
        ) : null}
        <p className="font-mono text-[10.5px] text-muted-foreground">
          your idea: &laquo;{data.ideaText || "pure inspiration"}&raquo;
        </p>
      </div>

      <ul className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {CREATOR_BUILD_SECTIONS.map((key) => {
          const state = data.sections[key]?.state;
          return (
            <li
              key={key}
              className={cn(
                "font-mono text-[11px]",
                state === "done" && "text-success",
                state === "running" && "font-bold text-warning",
                state === "failed" && "text-destructive",
                (state == null || state === "pending") && "text-muted-foreground",
              )}
            >
              {state === "done" ? "✓" : state === "running" ? "⏳" : state === "failed" ? "!" : "·"}{" "}
              {STAGE_LABEL[key]}
            </li>
          );
        })}
      </ul>

      {data.charge === "refunded" ? (
        <p role="status" className="text-sm text-success">
          Nothing could be written this time — you were not charged.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-4">
        <Link href={ready ? chatUrl(characterRef) : "#"} tabIndex={ready ? undefined : -1}>
          <Button type="button" size="lg" disabled={!ready}>
            Start chat →
          </Button>
        </Link>
        <Link
          href={characterEditorUrl(characterRef)}
          className="text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
        >
          open full editor
        </Link>
      </div>
      <p className="font-mono text-[10px] text-muted-foreground">
        enables when Voice lands — a still-rendering portrait never blocks chat
      </p>
    </div>
  );
}
