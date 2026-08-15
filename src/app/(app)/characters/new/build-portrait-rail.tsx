"use client";

// The portrait rail (§03 pre-render + §04 candidates). The first render is
// automatic and included — this rail's priced tap only ever buys seconds and
// thirds. Tap any candidate = it's the avatar (switchable any time); the look
// line stays editable throughout (edits apply to the NEXT batch); one batch in
// flight — while rendering, the button is state, not a dead control.

import { useState } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { characterEditorUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import type { GeneratedImageView } from "@/lib/validators";
import type { CreatorBuildDetailWire } from "@/lib/characters/creator-schema";
import { Price } from "./creator-states";
import { phaseOf, SectionFailed } from "./build-section-card";

/**
 * §07: the compact portrait that rides beside the name on a phone, where the
 * right rail is gone. Read-only on purpose — it is a glance at the CURRENT
 * avatar, not a second picker; the real rail (candidates, look line, "↻ 2 more")
 * still renders below the sections, so nothing is unreachable and no state is
 * duplicated. Mirrors the rail's own three states so the two can't disagree.
 */
export function BuildPortraitThumb({ detail }: { detail: CreatorBuildDetailWire }) {
  const phase = phaseOf(detail.sections.portrait?.state);
  const src = detail.character.avatarUrl;
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route
      <img
        src={src}
        alt=""
        className="aspect-[3/4] w-full rounded-[11px] border object-cover"
      />
    );
  }
  return (
    <div className="flex aspect-[3/4] w-full items-center justify-center rounded-[11px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)] p-1.5 text-center">
      <span className="font-mono text-[9px] leading-tight text-warning">
        {phase === "failed" ? "!" : phase === "done" ? "" : "⏳ ~15s"}
      </span>
    </div>
  );
}

/** "Her/His/Their look" from the identity's free-text pronouns — mock copy
 *  made real; anything unparseable reads as Their. Shared with §05's Ready card
 *  ("her first message"), which asks the identical question of the same field. */
export function possessive(pronouns: string): string {
  const p = pronouns.trim().toLowerCase();
  if (p.startsWith("she")) return "Her";
  if (p.startsWith("he")) return "His";
  return "Their";
}

export function BuildPortraitRail({
  detail,
  images,
  orderingPortraits,
  busyRetry,
  notice,
  onSaveLook,
  onOrder,
  onChoose,
  onRetry,
}: {
  detail: CreatorBuildDetailWire;
  images: GeneratedImageView[];
  orderingPortraits: boolean;
  busyRetry: boolean;
  notice?: React.ReactNode;
  onSaveLook: (look: string) => Promise<void>;
  onOrder: () => void;
  onChoose: (imageId: string) => void;
  onRetry: () => void;
}) {
  const phase = phaseOf(detail.sections.portrait?.state);
  const batch = detail.portraitBatch;
  const batchQueued = batch?.status === "queued";
  const inFlight = batchQueued ? Math.max(0, batch.requested - batch.delivered) : 0;
  const firstRendering = phase === "queued" || phase === "writing";
  // An unpriced batch is an unarmed one: the server 503s the tap when it can't
  // resolve an image model, so the button must not invite it (and must never
  // stand in for the missing price with a free-looking "✦ $0.00").
  const batchMicro = detail.estimate.portraitBatchMicro;
  const armed = phase === "done" && !batchQueued && !orderingPortraits && batchMicro !== null;

  return (
    <aside className="flex flex-col gap-3" aria-label="Portrait">
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
        Portrait
      </span>

      {images.length === 0 ? (
        <div className="flex aspect-[3/4] flex-col items-center justify-center gap-3 rounded-[13px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)] p-4 text-center">
          <LookLine look={detail.look} pronouns={detail.character.pronouns} onSave={onSaveLook} />
          {phase === "failed" ? (
            <SectionFailed onRetry={onRetry} busy={busyRetry} />
          ) : firstRendering ? (
            <span className="font-mono text-[10.5px] text-warning">
              ⏳ rendering — included, ~15s
            </span>
          ) : null}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {Array.from({ length: inFlight }, (_, i) => (
              <div
                key={`inflight-${i}`}
                className="flex aspect-[3/4] items-center justify-center rounded-[11px] border-[1.5px] border-dashed"
              >
                <span className="text-center font-mono text-[10px] text-warning">
                  rendering…
                  <br />
                  ~15s
                </span>
              </div>
            ))}
            {images.map((img) => {
              const chosen = img.hash === detail.character.avatarHash;
              return (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => onChoose(img.id)}
                  aria-pressed={chosen}
                  aria-label={chosen ? "Current avatar" : "Make this the avatar"}
                  className={cn(
                    "relative aspect-[3/4] overflow-hidden rounded-[11px] border transition-shadow",
                    chosen
                      ? "border-2 border-primary shadow-[0_0_0_3px_hsl(var(--primary)/0.2)]"
                      : "hover:shadow-[0_0_0_2px_hsl(var(--primary)/0.25)]",
                  )}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- /img/<hash> is an authorizing route */}
                  <img src={img.url} alt="" className="h-full w-full object-cover" />
                  {chosen ? (
                    <span className="absolute bottom-[7px] left-[7px] rounded-[5px] bg-primary px-1.5 py-0.5 text-[9.5px] font-semibold text-primary-foreground">
                      ✓ avatar
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {phase === "failed" ? <SectionFailed onRetry={onRetry} busy={busyRetry} /> : null}
          <LookLine look={detail.look} pronouns={detail.character.pronouns} onSave={onSaveLook} />
        </>
      )}

      <button
        type="button"
        disabled={!armed}
        onClick={onOrder}
        className={cn(
          "rounded-[10px] border px-3.5 py-2.5 text-[12.5px] font-medium transition-colors pointer-coarse:min-h-11",
          armed
            ? "border-remix/45 bg-remix/10 text-remix hover:bg-remix/20"
            : "text-muted-foreground opacity-70",
        )}
      >
        {batchQueued || orderingPortraits ? (
          <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-warning">
            <RefreshCw className="h-3 w-3 animate-spin" /> rendering 2… ~15s
          </span>
        ) : batchMicro === null ? (
          <span className="font-mono text-[11.5px]">↻ 2 more · price unavailable</span>
        ) : (
          <span>
            ↻ 2 more · <Price micro={batchMicro} />
          </span>
        )}
      </button>

      {notice}

      <Link
        href={`${characterEditorUrl(detail.characterRef, "images")}?prompt=${encodeURIComponent(detail.look ?? "")}`}
        className="self-start text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
      >
        tweak the look →
      </Link>
    </aside>
  );
}

/** The editable one-line look — mono, commits on blur, live at all times
 *  (edits apply to the next batch; the server allows it mid-flight). */
function LookLine({
  look,
  pronouns,
  onSave,
}: {
  look: string | null;
  pronouns: string;
  onSave: (look: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (look == null) {
    return (
      <p className="font-mono text-[10.5px] text-muted-foreground">
        the look line arrives with the description…
      </p>
    );
  }
  return (
    <div className="flex w-full flex-col gap-1.5">
      <span className="text-[11px] text-muted-foreground">
        {possessive(pronouns)} look, from appearance:
      </span>
      {/* A textarea, not an input: the look line is ONE line of meaning but
          routinely three lines of text in a 270px rail, and an input clips it
          to whatever fits (the hi-fi wraps it). Rows follow the text so the
          box never scrolls. Enter commits rather than inserting a newline. */}
      <textarea
        value={draft ?? look}
        rows={Math.min(6, Math.max(2, Math.ceil((draft ?? look).length / 26)))}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft != null && draft !== look) void onSave(draft);
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        aria-label="Look line"
        className="w-full resize-none rounded-[9px] border bg-background px-2.5 py-2 text-center font-mono text-[10.5px] leading-relaxed text-foreground/85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
    </div>
  );
}
