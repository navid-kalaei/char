"use client";

// The Build sheet (design §03/§04) — char-gen's live tracker re-costumed as a
// character sheet writing itself. A render of PERSISTED state plus a live
// tail: reload (or a return from the library) resumes with no client state to
// restore. The URL (`/characters/new?build=<characterRef>`) and the poll
// target are slice 4's surviving contract; the state machinery lives in
// `use-build-sheet.ts`.
//
// Tabs at 2–4 parallel builds (5+ links to the Cast grid — never scrolling
// tabs); ONLY the active tab's detail is polled (the watch heartbeat), so
// sibling chips derive from the idea read.
//
// Slice 6: when the build lands, the sheet BECOMES §05's Ready card — same
// screen, same URL, no "Create" button anywhere. The workbench is still one tap
// away behind "change portrait", which is where the rail and the per-section
// ✎/↻ live.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { chatUrl, characterEditorUrl } from "@/lib/app-urls";
import { cn } from "@/lib/utils";
import {
  CREATOR_BUILD_SECTIONS,
  CREATOR_STAGE_LABEL,
  type CreatorBuildDetailWire,
  type CreatorBuildSection,
  type CreatorCastMemberWire,
} from "@/lib/characters/creator-schema";
import { CastCard, buildSheetHref } from "./creator-cast";
import { CreatorNoticeView } from "./creator-states";
import { useBuildSheet } from "./use-build-sheet";
import { BuildIdentityBlock } from "./build-identity-block";
import { BuildSectionCard } from "./build-section-card";
import { BuildLoreCard } from "./build-lore-card";
import { BuildVoiceCard } from "./build-voice-card";
import { BuildPortraitRail, BuildPortraitThumb } from "./build-portrait-rail";
import { BuildReady } from "./build-ready";

export function CreatorBuildPanel({
  characterRef,
  viewer,
}: {
  characterRef: string;
  /** Who is looking — resolved on the server page. Only §05's Ready card reads
   *  it (publish attribution + the {{user}} substitution in the first message). */
  viewer: { name: string; handle: string | null; personaName: string };
}) {
  const router = useRouter();
  const search = useSearchParams();
  const sheet = useBuildSheet(characterRef);
  const { detail } = sheet;
  // Ready is the resting state of a landed build; "Change portrait" opens the
  // workbench back up. Local state, seeded once from `?sheet=1`: a SIBLING
  // card's "Change portrait" navigates here (the panel is keyed by ref, so it
  // remounts) and the param is what carries "open the workbench" across that
  // remount. The back button strips it so a reload lands on the finish line.
  const [sheetOpen, setSheetOpen] = useState(search.get("sheet") === "1");

  // Newest-landed autoscroll on the sheet's OWN scroll container (§03:
  // "newest section auto-scrolls into view"; scrollTo, never scrollIntoView —
  // that would drag the page). First data only seeds the diff: a reloaded
  // half-built sheet must not jump.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const prevStates = useRef<Partial<Record<CreatorBuildSection, string | undefined>> | null>(null);
  useEffect(() => {
    if (!detail) return;
    const cur: Partial<Record<CreatorBuildSection, string | undefined>> = {};
    for (const key of CREATOR_BUILD_SECTIONS) cur[key] = detail.sections[key]?.state;
    const prev = prevStates.current;
    prevStates.current = cur;
    if (!prev) return;
    // Never yank the viewport out from under an open editor.
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) return;
    let landed: CreatorBuildSection | null = null;
    for (const key of CREATOR_BUILD_SECTIONS) {
      if (key === "portrait") continue;
      if (cur[key] === "done" && prev[key] !== "done") landed = key;
    }
    const container = scrollRef.current;
    const el =
      container && landed
        ? container.querySelector<HTMLElement>(`[data-build-section="${landed}"]`)
        : null;
    if (container && el) {
      container.scrollTo({ top: Math.max(0, el.offsetTop - 16), behavior: "smooth" });
    }
  }, [detail]);

  if (!detail) {
    return sheet.detailError ? (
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

  const ready = detail.status === "ready";
  const c = detail.character;
  const cast = [...sheet.cast].sort((a, b) => a.createdAt - b.createdAt);
  const onReady = ready && !sheetOpen;
  // On Ready every landed cast member gets the SAME full card, stacked — the
  // active build first (its detail is the polled, freshest copy), then each
  // ready sibling rendering its own detail. No hero/thumbnail split: the owner
  // ruled the strip treatment out ("keep all of the cards like the first one").
  const readySiblings = cast.filter((m) => m.characterRef !== characterRef && m.status === "ready");
  const buildingSiblings = cast.filter(
    (m) => m.characterRef !== characterRef && m.status !== "ready",
  );
  // Tabs are the WORKBENCH's zoom level; on Ready the stack names everyone.
  const showTabs = !onReady && cast.length >= 2 && cast.length <= 4;

  const noticeFor = (section: CreatorBuildSection) =>
    sheet.notice?.section === section ? (
      <CreatorNoticeView
        notice={sheet.notice.body}
        onRetry={sheet.notice.retry}
        onDismiss={sheet.dismissNotice}
      />
    ) : null;

  return (
    <div className="flex flex-col">
      {/* The strip scrolls INSIDE itself on a narrow screen — the page body
          must never scroll sideways. (§03's "never scrolling tabs" is about the
          5+ case, which routes to the Cast grid below, not about a phone-width
          strip of two to four.) */}
      {showTabs ? (
        <div
          role="tablist"
          aria-label="Characters building"
          className="flex items-end gap-1 overflow-x-auto px-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {cast.map((member) => (
            <BuildTab
              key={member.characterRef}
              member={member}
              active={member.characterRef === characterRef}
              detail={member.characterRef === characterRef ? detail : null}
              onSelect={() =>
                router.replace(`/characters/new?build=${encodeURIComponent(member.characterRef)}`)
              }
            />
          ))}
        </div>
      ) : null}
      {cast.length > 4 ? (
        <div className="px-2 pb-1.5">
          <Link
            href={`/characters/new?idea=${encodeURIComponent(detail.ideaRef)}&view=cast`}
            className="text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
          >
            view all {cast.length} in the cast →
          </Link>
        </div>
      ) : null}

      {onReady ? (
        <div className="flex flex-col gap-4">
          <div className="rounded-2xl border bg-card p-5 shadow-lg sm:p-7">
            <BuildReady
              detail={detail}
              viewer={viewer}
              images={sheet.images}
              orderingPortraits={sheet.orderingPortraits}
              onOrderPortraits={sheet.orderPortraits}
              onChoosePortrait={sheet.chooseAvatar}
              notice={noticeFor("portrait")}
              onChangePortrait={() => setSheetOpen(true)}
            />
          </div>
          {readySiblings.map((m) => (
            <div key={m.characterRef} className="rounded-2xl border bg-card p-5 shadow-lg sm:p-7">
              <SiblingReadyCard characterRef={m.characterRef} viewer={viewer} />
            </div>
          ))}
          {buildingSiblings.length > 0 ? (
            <div className="flex flex-col gap-2.5 pt-1">
              <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
                <span className="text-warning">⏳ still building · {buildingSiblings.length}</span>{" "}
                — each becomes a full card here when it lands
              </span>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,180px)]">
                {buildingSiblings.map((m) => (
                  <CastCard key={m.characterRef} member={m} />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        /* NO `overflow-hidden` here, deliberately: it would make this card the
           scroll container for the sticky Start-chat bar below and quietly turn
           the bar static on mobile. The two children with their own background
           round their own outer corners instead. */
        <div className="rounded-2xl border bg-card shadow-lg">
          <>
        {/* Stage strip — plain language, zero pipeline vocabulary. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-t-2xl border-b bg-muted/30 px-5 py-2.5">
          {CREATOR_BUILD_SECTIONS.map((key) => {
            const state = detail.sections[key]?.state;
            const writing = state === "running" || sheet.busySection === key;
            return (
              <span
                key={key}
                className={cn(
                  "font-mono text-[11px]",
                  writing && "font-bold text-warning",
                  !writing && state === "done" && "text-success",
                  !writing && state === "failed" && "text-destructive",
                  !writing && (state == null || state === "pending") && "text-muted-foreground",
                )}
              >
                {writing ? "⏳" : state === "done" ? "✓" : state === "failed" ? "!" : "·"}{" "}
                {CREATOR_STAGE_LABEL[key]}
              </span>
            );
          })}
          <span className="ml-auto max-w-[45%] truncate font-mono text-[10px] text-muted-foreground">
            ~1 min · your idea: &laquo;{detail.ideaText || "pure inspiration"}&raquo;
          </span>
        </div>

        <div className="md:grid md:grid-cols-[minmax(0,1fr)_270px]">
          {/* The sheet — its own scroll container (autoscroll target). */}
          <div
            ref={scrollRef}
            className="relative flex flex-col gap-4 p-5 sm:p-6 md:max-h-[calc(100dvh-280px)] md:min-h-[420px] md:overflow-y-auto"
          >
            {detail.charge === "refunded" ? (
              <div
                role="status"
                className="rounded-lg border border-warning/35 bg-warning/10 px-3 py-2.5 text-xs leading-relaxed"
              >
                <span className="text-warning">Nothing could be written this time.</span>{" "}
                <span className="font-medium text-success">You were not charged.</span>{" "}
                <span className="text-muted-foreground">
                  Retrying a section below runs the build again — it re-reserves the flat price.
                </span>
              </div>
            ) : null}

            <BuildIdentityBlock
              state={detail.sections.identity?.state}
              name={c.name}
              age={c.age}
              pronouns={c.pronouns}
              hook={c.hook}
              tags={c.tags}
              canEdit={sheet.canEdit}
              busy={sheet.busySection === "identity"}
              hasStash={sheet.hasStash("identity")}
              notice={noticeFor("identity")}
              onCommit={(patch) => sheet.saveCard("identity", patch)}
              onReroll={() => sheet.reroll("identity")}
              onRetry={() => sheet.retrySection("identity")}
              onRestore={() => sheet.restoreSection("identity")}
              media={<BuildPortraitThumb detail={detail} />}
            />

            <BuildSectionCard
              title="Description"
              promise="queued — who they are on the page: what you'd notice, what they do, what they carry"
              state={detail.sections.description?.state}
              text={c.description}
              canEdit={sheet.canEdit}
              busy={sheet.busySection === "description"}
              hasStash={sheet.hasStash("description")}
              notice={noticeFor("description")}
              onCommit={(text) => sheet.saveCard("description", { description: text })}
              onReroll={() => sheet.reroll("description")}
              onRetry={() => sheet.retrySection("description")}
              onRestore={() => sheet.restoreSection("description")}
              dataSection="description"
            />

            <BuildSectionCard
              title="Personality"
              promise="queued — how they talk, what they want, what they hide"
              state={detail.sections.personality?.state}
              text={c.personality}
              canEdit={sheet.canEdit}
              busy={sheet.busySection === "personality"}
              hasStash={sheet.hasStash("personality")}
              notice={noticeFor("personality")}
              onCommit={(text) => sheet.saveCard("personality", { personality: text })}
              onReroll={() => sheet.reroll("personality")}
              onRetry={() => sheet.retrySection("personality")}
              onRestore={() => sheet.restoreSection("personality")}
              dataSection="personality"
            />

            <BuildSectionCard
              title="Story & scenario"
              promise="queued — the scenario you meet them in, grown from your idea"
              state={detail.sections.story?.state}
              text={c.scenario}
              canEdit={sheet.canEdit}
              busy={sheet.busySection === "story"}
              hasStash={sheet.hasStash("story")}
              notice={noticeFor("story")}
              onCommit={(text) => sheet.saveCard("story", { scenario: text })}
              onReroll={() => sheet.reroll("story")}
              onRetry={() => sheet.retrySection("story")}
              onRestore={() => sheet.restoreSection("story")}
              dataSection="story"
            />

            <BuildLoreCard
              state={detail.sections.lore?.state}
              lore={detail.lore}
              loreRestorable={detail.loreRestorable}
              canEdit={sheet.canEdit}
              busy={sheet.busySection === "lore"}
              notice={noticeFor("lore")}
              onReroll={() => sheet.reroll("lore")}
              onRetry={() => sheet.retrySection("lore")}
              onRestore={sheet.restoreLore}
              onSaveEntry={sheet.saveLoreEntry}
              onDeleteEntry={sheet.deleteLoreEntry}
              dataSection="lore"
            />

            <BuildVoiceCard
              state={detail.sections.voice?.state}
              firstMessage={c.firstMessage}
              alternateGreetings={c.alternateGreetings}
              messageExample={c.messageExample}
              canEdit={sheet.canEdit}
              busy={sheet.busySection === "voice"}
              hasStash={sheet.hasStash("voice")}
              notice={noticeFor("voice")}
              onCommit={(patch) => sheet.saveCard("voice", patch)}
              onReroll={() => sheet.reroll("voice")}
              onRetry={() => sheet.retrySection("voice")}
              onRestore={() => sheet.restoreSection("voice")}
              dataSection="voice"
            />
          </div>

          <div className="border-t p-5 md:border-l md:border-t-0">
            <BuildPortraitRail
              detail={detail}
              images={sheet.images}
              orderingPortraits={sheet.orderingPortraits}
              busyRetry={sheet.busySection === "portrait"}
              notice={noticeFor("portrait")}
              onSaveLook={sheet.saveLook}
              onOrder={sheet.orderPortraits}
              onChoose={sheet.chooseAvatar}
              onRetry={() => sheet.retrySection("portrait")}
            />
          </div>
        </div>

        {/* Bottom bar — Start chat gates on the FULL card, portrait included
            (owner ruling, Phase-4 rework: `ready` flips only when every
            section AND the avatar landed — in practice the portrait finishes
            inside the text window, so this costs ~0s).
            §07: sticky on a phone (the sheet is tall and this is the exit),
            parked above AppNav's mobile tab bar and safe-area aware; ordinary
            flow again from `sm` up. Opaque, not `/20`, while sticky — sheet
            content scrolls UNDER it and must not read through. */}
        <div className="sticky bottom-[calc(64px+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-b-2xl border-t bg-card/95 px-5 py-4 backdrop-blur-sm sm:static sm:bg-muted/20 sm:backdrop-blur-none">
          <Link href={ready ? chatUrl(characterRef) : "#"} tabIndex={ready ? undefined : -1}>
            <Button type="button" size="lg" disabled={!ready}>
              Start chat →
            </Button>
          </Link>
          <span className="font-mono text-[10px] text-muted-foreground">
            enables when the whole card — portrait included — is ready
          </span>
          {/* Only once there IS a finish line to go back to. */}
          {ready ? (
            <button
              type="button"
              onClick={() => {
                setSheetOpen(false);
                // Drop a `?sheet=1` so a reload lands on the finish line.
                if (search.get("sheet")) router.replace(buildSheetHref(characterRef));
              }}
              className="text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
            >
              ← back to {c.name || "the finish line"}
            </button>
          ) : null}
          <Link
            href={characterEditorUrl(characterRef)}
            className="ml-auto text-[11px] text-muted-foreground underline decoration-border underline-offset-[3px] hover:text-foreground"
          >
            open full editor
          </Link>
        </div>
          </>
        </div>
      )}
    </div>
  );
}

/**
 * A landed sibling's card on the Ready stack — the SAME BuildReady, fed by its
 * own build-sheet hook so the portrait grid and "↻ 2 more" work right on the
 * card. Its "Change portrait" navigates to the sibling's own build URL with
 * `?sheet=1`, which the remounted panel reads as "open the workbench".
 */
function SiblingReadyCard({
  characterRef,
  viewer,
}: {
  characterRef: string;
  viewer: { name: string; handle: string | null; personaName: string };
}) {
  const router = useRouter();
  const sheet = useBuildSheet(characterRef);
  if (!sheet.detail) {
    // "Couldn't load" is its own state, never a silently missing character.
    return sheet.detailError ? (
      <p role="alert" className="text-sm text-muted-foreground">
        Couldn&rsquo;t load this character —{" "}
        <Link href={buildSheetHref(characterRef)} className="text-primary hover:underline">
          open it directly
        </Link>
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">Loading…</p>
    );
  }
  return (
    <BuildReady
      detail={sheet.detail}
      viewer={viewer}
      images={sheet.images}
      orderingPortraits={sheet.orderingPortraits}
      onOrderPortraits={sheet.orderPortraits}
      onChoosePortrait={sheet.chooseAvatar}
      notice={
        sheet.notice?.section === "portrait" ? (
          <CreatorNoticeView
            notice={sheet.notice.body}
            onRetry={sheet.notice.retry}
            onDismiss={sheet.dismissNotice}
          />
        ) : null
      }
      onChangePortrait={() => router.replace(`${buildSheetHref(characterRef)}&sheet=1`)}
    />
  );
}

/** One character tab: name + live state chip. Active = top blue inset bar;
 *  the active chip reads the (fresher) detail, siblings read the idea's cast. */
function BuildTab({
  member,
  active,
  detail,
  onSelect,
}: {
  member: CreatorCastMemberWire;
  active: boolean;
  detail: CreatorBuildDetailWire | null;
  onSelect: () => void;
}) {
  const status = detail?.status ?? member.status;
  const sections = detail?.sections ?? member.sections;
  let chip: React.ReactNode;
  if (status === "ready") {
    chip = <span className="text-success">✓ ready</span>;
  } else {
    const moving =
      CREATOR_BUILD_SECTIONS.find((k) => sections[k]?.state === "running") ??
      CREATOR_BUILD_SECTIONS.find((k) => sections[k]?.state === "pending");
    const failed = CREATOR_BUILD_SECTIONS.find((k) => sections[k]?.state === "failed");
    chip = moving ? (
      <span className="text-warning">⏳ {moving}</span>
    ) : failed ? (
      <span className="text-destructive">! {failed}</span>
    ) : (
      <span className="text-muted-foreground">· draft</span>
    );
  }
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      className={cn(
        "flex shrink-0 items-center gap-2 px-3 py-2 text-[12.5px] sm:px-4 pointer-coarse:min-h-11",
        active
          ? "rounded-t-[10px] border border-b-0 bg-card font-semibold shadow-[inset_0_2px_0_hsl(var(--primary))]"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <span className="max-w-24 truncate sm:max-w-36">{member.name || "New character"}</span>
      <span className="font-mono text-[10px]">{chip}</span>
    </button>
  );
}
