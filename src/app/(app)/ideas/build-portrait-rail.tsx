"use client";

// The portrait rail (§03 pre-render + §04 candidates). The first render is
// automatic and included — this rail's priced tap only ever buys seconds and
// thirds. Tap any candidate = it's the avatar (switchable any time); the look
// line stays editable throughout (edits apply to the NEXT batch); one batch in
// flight — while rendering, the button is state, not a dead control.

import { useState } from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { studioUrl } from "@/lib/app-urls";
import { usdFromMicro } from "@/components/images/price";
import { PendingImageTile } from "@/components/images/image-states";

import { cn } from "@/lib/utils";
import type { GeneratedImageView } from "@/lib/validators";
import type {
  CreatorBuildDetailWire,
  CreatorPortraitBatchWire,
} from "@/lib/characters/creator-schema";
import { Price } from "./creator-states";
import { phaseOf, SectionFailed } from "./build-section-card";

/** Intrinsic 3:4 box for every thumb here — reserves the space (no CLS); CSS
 *  sets the rendered size. */
const THUMB_W = 300;
const THUMB_H = 400;

/** Audit B9: the sheet shows at most this many candidates; the rest are one tap
 *  away in the Studio. Only the VISIBLE count is capped — every render is kept. */
export const RAIL_VISIBLE_MAX = 6;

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
        width={THUMB_W}
        height={THUMB_H}
        className="aspect-[3/4] w-full rounded-[11px] border object-cover"
      />
    );
  }
  return (
    <div className="flex aspect-[3/4] w-full items-center justify-center rounded-[11px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)] p-1.5 text-center">
      <span className="font-mono text-[9px] leading-tight text-warning">
        {phase === "failed" ? "!" : phase === "done" ? "" : "⏳"}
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

/**
 * The ONE sentence for a batch that is PARKED behind a brake rather than
 * rendering (2026-09-17). A queued batch used to pulse "rendering" whether it
 * was eight seconds into a real render or sixty seconds into a rate-limit
 * penalty box — a wait that claims to be working is the defect, not the wait.
 * Server-derived (`waiting.sec` is recomputed on every poll), so this never
 * counts down on its own and never lies about a countdown that stopped.
 *
 * ponytail: no client ticker. The sheet already polls a queued batch every few
 * seconds, so the number refreshes on its own; add one if the poll ever stops.
 */
export function waitingLabel(waiting: NonNullable<CreatorPortraitBatchWire["waiting"]>): string {
  const when = waiting.sec > 0 ? `waiting ~${waiting.sec}s` : "waiting";
  return waiting.reason === "rate_limited"
    ? `${when} — you’ve hit the per-minute render limit`
    : `${when} — the image queue is full`;
}

/** A SETTLED batch that delivered fewer than it promised: the missing renders
 *  failed (and were refunded by construction — per-image holds), so the rail
 *  says so instead of silently re-arming "↻ 2 more". Shared with §05's Ready
 *  card so the two doors can't disagree. Renders nothing otherwise.
 *
 *  Gated on "not still queued", NOT on `done`: a batch where EVERY candidate
 *  failed settles `failed`, and that used to fall through this guard and render
 *  nothing at all — a tap that visibly did nothing, with no reason given and no
 *  clue the money came back (2026-09-10). `queued` is the only status with
 *  nothing to say yet; the rail is already showing its skeletons. */
export function BatchShortNotice({ detail }: { detail: CreatorBuildDetailWire }) {
  const batch = detail.portraitBatch;
  if (!batch || batch.status === "queued" || batch.delivered >= batch.requested) return null;
  const unusable = batch.failure === "screen_refused";
  return (
    <p role="status" className="font-mono text-[10.5px] leading-relaxed text-destructive">
      {batch.delivered === 0 ?
        <>
          Nothing rendered — {unusable ? "neither came out usable" : "the renders didn’t finish"}, you
          weren’t charged. Try another batch.
        </>
      : <>
          {batch.delivered} of {batch.requested} rendered —{" "}
          {unusable ? "the other didn’t come out usable" : "the other didn’t render"}, nothing was
          charged for it
        </>
      }
    </p>
  );
}

export function BuildPortraitRail({
  detail,
  images,
  imagesError,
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
  /** The portraits list could not be loaded — its own state (rule 13), never
   *  the pre-render one: a 500 must not read as "rendering — included". */
  imagesError?: Error;
  orderingPortraits: boolean;
  busyRetry: boolean;
  notice?: React.ReactNode;
  onSaveLook: (look: string) => Promise<void>;
  onOrder: () => void;
  onChoose: (imageId: string) => void;
  onRetry: () => void;
}) {
  const phase = phaseOf(detail.sections.portrait?.state);
  const firstRendering = phase === "queued" || phase === "writing";

  return (
    <aside className="flex flex-col gap-3" aria-label="Portrait">
      <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
        Portrait
      </span>

      {images.length === 0 ? (
        <div className="flex aspect-[3/4] flex-col items-center justify-center gap-3 rounded-[13px] border-[1.5px] border-dashed bg-[radial-gradient(ellipse_at_50%_30%,hsl(var(--muted))_0%,transparent_75%)] p-4 text-center">
          <LookLine look={detail.look} pinned={detail.visualPinned} pronouns={detail.character.pronouns} onSave={onSaveLook} />
          {imagesError ? (
            // SWR retries on its own; the text just has to be honest.
            <p role="alert" className="font-mono text-[10.5px] text-destructive">
              couldn’t load the portraits — retrying
            </p>
          ) : phase === "failed" ? (
            <SectionFailed section="portrait" error={detail.sections.portrait?.error} charge={detail.charge} onRetry={onRetry} busy={busyRetry} />
          ) : firstRendering ? (
            <span role="status" className="text-[12px] font-medium text-muted-foreground">
              Painting the portrait…
            </span>
          ) : null}
        </div>
      ) : (
        <>
          <BatchShortNotice detail={detail} />
          {/* A re-render over existing thumbs still says it is painting (audit §3.4). */}
          {firstRendering ? (
            <span role="status" className="text-[12px] font-medium text-muted-foreground">
              Painting the portrait…
            </span>
          ) : null}
          {phase === "failed" ? <SectionFailed section="portrait" error={detail.sections.portrait?.error} charge={detail.charge} onRetry={onRetry} busy={busyRetry} /> : null}
          <LookLine look={detail.look} pinned={detail.visualPinned} pronouns={detail.character.pronouns} onSave={onSaveLook} />
        </>
      )}

      {/* The batch button and the studio link only EXIST once the first render
          has landed. While the build writes they used to sit here disabled —
          controls the flip to Ready then yanked away unclicked, which read as
          "I never got to use that". Absent, the rail is honest: it's progress
          now, controls later (here or on the Ready card, where there's time). */}
      {phase === "done" ? (
        <>
          <OrderPortraitsButton
            detail={detail}
            orderingPortraits={orderingPortraits}
            onOrder={onOrder}
          />

          {/* Opens the Studio EMPTY (no `?prompt=`): it's a conversation, and
              every turn already carries the look server-side. Pre-birth (no
              characterRef) it lands on the studio home. */}
          <Link
            href={studioUrl(detail.characterRef ?? undefined)}
            className="self-start text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
          >
            tweak the look →
          </Link>
        </>
      ) : null}

      {notice}

      {/* Last on purpose (audit B9): the grid can grow, so it must never push
          the state and actions above it out of reach. */}
      {images.length > 0 ? (
        <PortraitCandidateGrid detail={detail} images={images} onChoose={onChoose} />
      ) : null}
    </aside>
  );
}

/** The candidate thumbnails (tap = it's the avatar) plus the in-flight
 *  placeholders of a queued batch. Capped at RAIL_VISIBLE_MAX with the current
 *  pick first; past the cap, "all N in the Studio" is the door to the rest. */
export function PortraitCandidateGrid({
  detail,
  images,
  onChoose,
}: {
  detail: CreatorBuildDetailWire;
  images: GeneratedImageView[];
  onChoose: (imageId: string) => void;
}) {
  const batch = detail.portraitBatch;
  const inFlight =
    batch?.status === "queued" ? Math.max(0, batch.requested - batch.delivered) : 0;
  if (images.length === 0 && inFlight === 0) return null;
  const waiting = batch?.waiting ?? null;
  const avatarHash = detail.character.avatarHash;
  const pick = images.find((img) => img.hash === avatarHash);
  const ordered = pick ? [pick, ...images.filter((img) => img !== pick)] : images;
  const visible = ordered.slice(0, RAIL_VISIBLE_MAX);
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        {/* The rail's cell is wide enough to SAY why it is waiting, so the
            sentence rides the tile here; the Ready card's 71px cell can't, and
            puts the same sentence under its strip. One tile, two widths. */}
        {Array.from({ length: inFlight }, (_, i) => (
          <PendingImageTile
            key={`inflight-${i}`}
            waiting={waiting !== null}
            className="rounded-[11px] border-[1.5px] bg-transparent"
          >
            <span className="px-1 text-center font-mono text-[10px] leading-tight text-warning">
              {waiting ? waitingLabel(waiting) : "rendering…"}
            </span>
          </PendingImageTile>
        ))}
        {visible.map((img) => {
          const chosen = img.hash === avatarHash;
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
              <img
                src={img.url}
                alt=""
                width={THUMB_W}
                height={THUMB_H}
                className="h-full w-full object-cover"
              />
              {chosen ? (
                <span className="absolute bottom-[7px] left-[7px] rounded-[5px] bg-primary px-1.5 py-0.5 text-[9.5px] font-semibold text-primary-foreground">
                  ✓ avatar
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      {images.length > RAIL_VISIBLE_MAX ? (
        <Link
          href={studioUrl(detail.characterRef ?? undefined)}
          className="self-start text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground pointer-coarse:min-h-11"
        >
          all {images.length} in the Studio →
        </Link>
      ) : null}
    </div>
  );
}

/** The priced "↻ 2 more" tap — state while a batch renders, never a dead
 *  control. Shared by the rail and §05's Ready card. An unpriced batch is an
 *  unarmed one: the server 503s the tap when it can't resolve an image model,
 *  so the button must not invite it (and must never stand in for the missing
 *  price with a free-looking "✦ $0.00"). */
export function OrderPortraitsButton({
  detail,
  orderingPortraits,
  onOrder,
  className,
  compact = false,
}: {
  detail: CreatorBuildDetailWire;
  orderingPortraits: boolean;
  onOrder: () => void;
  /** Geometry override; the armed/disabled palettes stay this button's. */
  className?: string;
  /** The Ready card's ADD-TILE form: a dashed thumb-sized "+2 · price" cell
   *  that rides at the end of the portrait's candidate strip — the gallery
   *  "add more" idiom, so WHAT gets generated (more of these portraits) is
   *  said by placement instead of a sentence. The rail keeps the full-width
   *  labelled button. */
  compact?: boolean;
}) {
  const phase = phaseOf(detail.sections.portrait?.state);
  const batchQueued = detail.portraitBatch?.status === "queued";
  const waiting = batchQueued ? (detail.portraitBatch?.waiting ?? null) : null;
  const batchMicro = detail.estimate.portraitBatchMicro;
  const armed = phase === "done" && !batchQueued && !orderingPortraits && batchMicro !== null;
  if (compact) {
    // An unpriced tile is ABSENT, never "n/a" (rule 13 — an unloaded price is
    // not $0 and not a label): a paid tap with no figure has nothing to say.
    if (batchMicro === null && !batchQueued && !orderingPortraits) return null;
    return (
      <button
        type="button"
        disabled={!armed}
        onClick={onOrder}
        aria-label={
          waiting
            ? `2 more portraits — ${waitingLabel(waiting)}`
            : batchQueued || orderingPortraits
              ? "Rendering 2 more portraits"
              : // The label overrides the text, so it carries the price too.
                `Render 2 more portraits${batchMicro !== null ? ` — ${usdFromMicro(batchMicro)}` : ""}`
        }
        className={cn(
          // Always visible directly ON the artwork (the strip's scrim is
          // hover-only), so it carries its own blur backdrop and white-based
          // palette instead of theme tokens.
          "flex aspect-[3/4] w-[52px] flex-none flex-col items-center justify-center gap-0.5 rounded-[8px] border-[1.5px] border-dashed backdrop-blur-md text-[12px] font-semibold transition-colors",
          // Dark GLASS, not paint — the same base the zoom button uses on
          // this artwork (bg-black + blur), so the tile sits IN the photo
          // instead of on top of it. The AI accent rides the dashed border
          // and the lavender text; a solid violet fill read as a sticker.
          armed
            ? "border-remix/70 bg-black/45 text-remix hover:bg-remix-deep/70"
            : "border-white/40 bg-black/40 text-white/80",
        )}
      >
        {batchQueued || orderingPortraits ? (
          <>
            {/* Parked behind a brake: the spinner stops too. A spinning tile
                over a 60 s penalty box is the same lie as the word. */}
            <RefreshCw
              className={cn("h-3.5 w-3.5 text-warning", !waiting && "animate-spin")}
              aria-hidden
            />
            <span className="font-mono text-[9px] text-warning">
              {waiting ? `${waiting.sec > 0 ? `~${waiting.sec}s` : "soon"}` : "rendering"}
            </span>
          </>
        ) : (
          <>
            {/* "↻ 2", not "+2" (2026-09-18). This tile sits ~60px from the
                strip's "+N" overflow card, and on a member with exactly 5
                portraits BOTH read "+2" — one costs money, one opens a
                lightbox. `↻` is already this action's glyph on the rail's
                full-width twin ("↻ 2 more · price"), so the same action now
                wears the same mark on both doors and the collision is gone. */}
            <span>↻ 2</span>
            {/* The price stays (a one-tap PAID action must wear its cost —
                pricing rule: never a free-looking button) but muted: it is
                information here, not the highlight. */}
            {batchMicro !== null ? (
              <span className="font-mono text-[9px] font-medium text-remix/80">
                {usdFromMicro(batchMicro)}
              </span>
            ) : null}
          </>
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      disabled={!armed}
      onClick={onOrder}
      className={cn(
        "rounded-[10px] border px-3.5 py-2.5 text-[12.5px] font-medium transition-colors pointer-coarse:min-h-11",
        armed
          ? "border-remix/45 bg-remix/10 text-remix hover:bg-remix/20"
          : "text-muted-foreground opacity-70",
        className,
      )}
    >
      {batchQueued || orderingPortraits ? (
        <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] text-warning">
          <RefreshCw className={cn("h-3 w-3", !waiting && "animate-spin")} />{" "}
          {waiting ? waitingLabel(waiting) : "rendering 2…"}
        </span>
      ) : batchMicro === null ? (
        <span className="font-mono text-[11.5px]">↻ 2 more · price unavailable</span>
      ) : (
        <span>
          ↻ 2 more · <Price micro={batchMicro} />
        </span>
      )}
    </button>
  );
}

/** The editable one-line look — mono, commits on blur, live at all times
 *  (edits apply to the next batch; the server allows it mid-flight). */
function LookLine({
  look,
  pinned,
  pronouns,
  onSave,
}: {
  look: string | null;
  /** A pinned visual identity renders read-only: every image derives from the
   *  record, so a free-text edit would be a lie (the route answers 409). */
  pinned: boolean;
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
  if (pinned) {
    return (
      <div className="flex w-full flex-col gap-1.5">
        <span className="text-[11px] text-muted-foreground">{possessive(pronouns)} look, pinned:</span>
        <p className="w-full rounded-[9px] border bg-muted/40 px-2.5 py-2 text-center font-mono text-[10.5px] leading-relaxed text-foreground/85">
          {look}
        </p>
        <span className="text-[10.5px] text-muted-foreground">
          every image renders from this — explore other looks in the Studio
        </span>
      </div>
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
