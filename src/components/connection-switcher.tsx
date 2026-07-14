"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { AppliedConnection, ModelRef } from "@/components/model-picker-dialog";

// The command-palette model picker is ~536 LOC and only opens on a header tap —
// lazy-load it so it isn't in the chat route's initial JS (FE-9).
const ModelPickerDialog = dynamic(
  () => import("@/components/model-picker-dialog").then((m) => m.ModelPickerDialog),
  { ssr: false },
);

export interface SwitcherProfile {
  id: string;
  name: string;
  source: string;
  model: string;
}

/** The live connection as the header needs it. Named (and exported) so callers —
 *  chat-panel, and the server component feeding it — can pass it as ONE plain,
 *  RSC-serializable object instead of seven parallel props that only ever travel
 *  together. */
export interface ConnectionSwitcherProps {
  profiles: SwitcherProfile[];
  activeProfileId: string;
  activeSource: string;
  activeSourceLabel: string;
  activeModel: string;
  favorites: ModelRef[];
  recents: ModelRef[];
}

/**
 * In-chat connection picker (chat header). The pill shows the live model; tapping
 * it opens the command-palette ModelPickerDialog, which lists every configured
 * source at once (favorites, recents, Char's managed catalog, saved connections,
 * and each BYOK provider). Selecting a row rewrites the live connection via
 * /api/connection/active; the next message picks it up — no settings-page trip.
 */
export function ConnectionSwitcher({
  profiles,
  activeProfileId,
  activeSource,
  activeSourceLabel,
  activeModel,
  favorites,
  recents,
}: ConnectionSwitcherProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // Local mirror of the live connection so the pill updates the instant a switch
  // lands, without waiting on the server-component refresh.
  const [profileId, setProfileId] = useState(activeProfileId);
  const [source, setSource] = useState(activeSource);
  const [sourceLabel, setSourceLabel] = useState(activeSourceLabel);
  const [model, setModel] = useState(activeModel);

  const activeProfile = profiles.find((p) => p.id === profileId);
  const label = activeProfile?.name || model || sourceLabel;

  function onApplied(data: AppliedConnection) {
    setProfileId(data.activeProfileId);
    setSource(data.source);
    setSourceLabel(data.sourceLabel);
    setModel(data.model);
    // Refresh server components so anything reading the connection (e.g. an
    // error banner's settings hint, the recents list) reconciles with the switch.
    router.refresh();
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
        className="max-w-[45vw] gap-1.5 sm:max-w-[16rem]"
        title={`${sourceLabel} · ${model}`}
      >
        <span className="truncate text-xs">{label}</span>
        <span aria-hidden className="text-muted-foreground">
          ▾
        </span>
      </Button>
      <ModelPickerDialog
        open={open}
        onClose={() => setOpen(false)}
        profiles={profiles}
        activeProfileId={profileId}
        activeSource={source}
        activeModel={model}
        initialFavorites={favorites}
        initialRecents={recents}
        onApplied={onApplied}
      />
    </>
  );
}
