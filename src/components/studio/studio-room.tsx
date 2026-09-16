"use client";

// The studio room — the single client boundary under the RSC pages (design
// 5a, "converged studio"): NO page header. Desktop: canvas stage (← floats on
// it) + filmstrip on the left, the 350px rail on the right — the rail OWNS
// identity (avatar + name ▾, session caption, ⚙, "Continue chat →"). Mobile:
// one column — rail header (with its own ←), pinned recents strip, thread,
// composer; the canvas actions live in the lightbox instead. NO balance figure anywhere:
// money speaks only through the amber ⚙ tint, the one dashed aside, and the
// send button's ✦ TOP UP morph.

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, MessagesSquare } from "lucide-react";
import { apiSend } from "@/lib/api-client";
import { chatUrl } from "@/lib/app-urls";
import { StudioCanvas } from "@/components/studio/studio-canvas";
import { StudioThread } from "@/components/studio/studio-thread";
import { StudioComposer } from "@/components/studio/studio-composer";
import { SessionPill } from "@/components/studio/session-pill";
import { StudioCharacterPicker } from "@/components/studio/studio-character-picker";
import { StudioSettingsPill } from "@/components/studio/studio-settings-pill";
import { TopUpSheet } from "@/components/studio/top-up-sheet";
import { StudioLibraryModal } from "@/components/studio/studio-library-modal";
import { useStudioThread, type StudioReference } from "@/components/studio/use-studio-thread";
import { ImageFilmstrip, imageListKey } from "@/components/images/image-library";
import { ImageLightbox } from "@/components/ui/image-lightbox";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { useCoarsePointer } from "@/lib/hooks/use-coarse-pointer";
import {
  BalanceResponseSchema,
  ImageListResponseSchema,
  type GeneratedImageView,
} from "@/lib/validators";
import type { StudioRoomData } from "@/app/studio/[characterRef]/load-studio";
import type { StudioSessionListItem } from "@/lib/studio/studio-schema";
import { StudioSessionListResponseSchema } from "@/lib/studio/studio-schema";
import { BILLING_BALANCE_API, studioSessionApi, studioSessionsForApi } from "@/lib/api-urls";
import { modelsForTier } from "@/lib/studio/tier";

/** Amber threshold: about this many images left at the current tier price. */
const LOW_IMAGES_LEFT = 2;

export function StudioRoom(props: StudioRoomData) {
  const { character } = props;
  const router = useRouter();
  const params = useSearchParams();
  const coarse = useCoarsePointer();

  // ── settings (optimistic client copy of the server-persisted prefs) ───────
  const [quality, setQuality] = useState(props.quality);
  const [imagesPerTurn, setImagesPerTurn] = useState<number>(props.imagesPerTurn);

  // ── canvas selection: null = follow the newest ────────────────────────────
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const userNavigatedRef = useRef(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [mobileViewerId, setMobileViewerId] = useState<string | null>(null);
  // `?prompt=` deep link ("Regenerate like this", creator look handoff) seeds
  // the composer once on mount; chip taps reuse the same slot afterwards.
  const [composerSeed, setComposerSeed] = useState<string | undefined>(
    () => params.get("prompt") ?? undefined,
  );
  // Strip the consumed `?prompt=` from the URL (the top-up pattern below):
  // prompts can be explicit, so they must not linger in the address bar or
  // history — and a stripped URL can't re-seed the composer on reload.
  useEffect(() => {
    if (!params.get("prompt")) return;
    const rest = new URLSearchParams(params);
    rest.delete("prompt");
    const qs = rest.toString();
    router.replace(window.location.pathname + (qs ? `?${qs}` : ""), { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot on mount
  }, []);
  // ↪ Reference: ONE nullable slot — picking another image REPLACES it (swap,
  // never stack; multi-reference doesn't exist).
  const [refImage, setRefImage] = useState<StudioReference | null>(null);

  // ── shared data: library, balance, session list ───────────────────────────
  const libraryKey = imageListKey({ kind: "character", lineageRef: character.ref });
  const {
    data: libraryData,
    error: libraryError,
    mutate: mutateLibrary,
  } = useApiQuery(libraryKey, ImageListResponseSchema, { revalidateOnFocus: false });
  const images: GeneratedImageView[] = libraryData?.images ?? [];

  const { data: balance, mutate: mutateBalance } = useApiQuery(
    BILLING_BALANCE_API,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );

  const { data: sessionsData, mutate: mutateSessions } = useApiQuery(
    studioSessionsForApi(character.ref),
    StudioSessionListResponseSchema,
    {
      fallbackData: { sessions: props.sessions, activeSessionRef: props.session.id },
      revalidateOnFocus: false,
    },
  );
  const sessions: StudioSessionListItem[] = sessionsData?.sessions ?? props.sessions;

  const thread = useStudioThread({
    sessionRef: props.session.id,
    lineageId: character.lineageId,
    lineageRef: character.ref,
    fallback: { session: props.session, turns: props.turns },
    onImageDelivered: () => {
      // Canvas auto-follows the newest image unless the user walked away.
      if (!userNavigatedRef.current) setSelectedId(null);
    },
  });

  // ── money math (client mirror of tierPriceMicro — max of the tier, same
  //    empty-tier fallback as the server, via the ONE rule in studio/tier.ts) ──
  const tierModels = modelsForTier(props.models, quality);
  const tierPrice =
    tierModels.length > 0 ? Math.max(...tierModels.map((m) => m.priceMicroPerImage)) : null;
  const availableMicro = balance?.availableMicro ?? null;
  // Unknown balance/price NEVER disables anything (rule 13).
  const low =
    tierPrice != null && availableMicro != null
      ? availableMicro < LOW_IMAGES_LEFT * tierPrice * imagesPerTurn
      : false;
  const zeroBalance =
    tierPrice != null && availableMicro != null ? availableMicro < tierPrice : false;
  const hasQueuedTurn = thread.turns.some((t) => t.status === "queued");

  // ── top-up return poll (the billing-form pattern) ─────────────────────────
  const polledRef = useRef(false);
  useEffect(() => {
    if (polledRef.current) return;
    if (params.get("topup") !== "success") return;
    polledRef.current = true;
    let cancelled = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (cancelled) return;
      await Promise.all([mutateBalance(), thread.refresh(), mutateLibrary()]);
      if (!cancelled && ++tries < 5) timer = setTimeout(() => void tick(), 1500);
    };
    void tick();
    // Drop the query param so a reload doesn't re-poll.
    router.replace(window.location.pathname, { scroll: false });
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot on mount/param
  }, [params]);

  // Best-image session thumb (slice 5): fire-and-forget — a dropped write just
  // leaves the thumbnail on its "latest image" fallback, never user-visible.
  function persistLastSelected(id: string) {
    void apiSend("PATCH", studioSessionApi(props.session.id), {
      lastSelectedImageId: id,
    }).catch(() => {});
  }

  function selectImage(id: string) {
    userNavigatedRef.current = true;
    setSelectedId(id);
    if (coarse) setMobileViewerId(id);
    persistLastSelected(id);
  }

  function pickReference(image: { id: string; url: string }) {
    setRefImage({ id: image.id, url: image.url });
    setMobileViewerId(null); // a lightbox pick returns to the composer
  }

  const pendingTotal = Object.values(thread.pendingByTurn).reduce((a, b) => a + b, 0);
  const shownMobile = images.find((i) => i.id === mobileViewerId) ?? null;

  const rail = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:w-[350px] lg:flex-none lg:border-l">
      {/* 5a rail header: identity row (avatar + name ▾ over the mono session
          caption, ⚙ at the end), then the full-width chat door. min-w-0 so a
          long name/title truncates instead of overflowing the rail. */}
      <div className="flex flex-none flex-col gap-2.5 border-b p-3">
        <div className="flex items-center gap-2">
          {/* The canvas (and its ←) is desktop-only — mobile keeps ← here. */}
          <button
            type="button"
            onClick={() => {
              if (window.history.length > 1) router.back();
              else router.push("/");
            }}
            aria-label="Back"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11 lg:hidden"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </button>
          <div className="flex min-w-0 flex-1 flex-col">
            <StudioCharacterPicker
              bare
              current={{ name: character.name, avatarPath: character.avatarPath }}
              characters={props.pickerCharacters}
              community={props.communityCharacters}
            />
            <div className="min-w-0 pl-[46px]">
              <SessionPill
                bare
                characterRef={character.ref}
                sessions={sessions}
                currentRef={props.session.id}
                currentTitle={thread.session.title}
                onChanged={() => {
                  void mutateSessions();
                  router.refresh();
                }}
              />
            </div>
          </div>
          <StudioSettingsPill
            quality={quality}
            imagesPerTurn={imagesPerTurn}
            low={low}
            onChange={(next) => {
              setQuality(next.quality);
              setImagesPerTurn(next.imagesPerTurn);
            }}
          />
        </div>
        {/* Surface switch — character-level. chatUrl(ref) resumes the
            character's active chat, the /chat door. */}
        <Link
          href={chatUrl(character.ref)}
          className="flex min-h-9 items-center justify-center gap-1.5 rounded-lg border bg-card text-sm font-medium transition-colors hover:bg-accent pointer-coarse:min-h-11"
        >
          <MessagesSquare className="h-4 w-4 text-muted-foreground" aria-hidden />
          Continue chat
          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
        </Link>
      </div>
      {/* Mobile: pinned recents strip above the thread. */}
      <div className="flex-none lg:hidden">
        <ImageFilmstrip
          images={images}
          pending={pendingTotal}
          currentId={null}
          selected={new Set()}
          onToggleSelect={() => setLibraryOpen(true)}
          onOpen={(img) => setMobileViewerId(img.id)}
          onOpenGrid={() => setLibraryOpen(true)}
          onReference={pickReference}
        />
      </div>
      <StudioThread
        characterName={character.name}
        descriptionSnippet={character.descriptionSnippet}
        openerText={thread.session.openerText}
        freeFirstImage={props.freeFirstImage}
        turns={thread.turns}
        sendingText={thread.sendingText}
        sendingRef={thread.sendingRef}
        streamingReply={thread.streamingReply}
        pendingByTurn={thread.pendingByTurn}
        onSelectImage={selectImage}
        onRetryImages={thread.retryTurnImages}
        onResend={(text, reference) => void thread.sendTurn(text, reference)}
        onChip={(text) => setComposerSeed(text)}
        onTopUp={() => setTopUpOpen(true)}
        onReference={pickReference}
      />
      <StudioComposer
        onSend={async (text) => {
          const res = await thread.sendTurn(text, refImage);
          if (res.ok) setRefImage(null); // consumed; kept on failure (like the draft)
          return res;
        }}
        sending={thread.sendingText !== null}
        // Assistant chips lead (context-aware, written as real prompts by the
        // studio_turn template); the weighted server list stands in when a
        // turn offers none.
        chips={thread.turns.at(-1)?.assistant?.chips ?? []}
        // First run has its own suggestion stack in the thread — the composer
        // stays input + send only until a first turn exists (hi-fi v3 §04).
        defaultChips={thread.turns.length > 0 ? props.defaultChips : []}
        aiChips
        zeroBalance={zeroBalance}
        onTopUp={() => setTopUpOpen(true)}
        seed={composerSeed}
        onSeedConsumed={() => setComposerSeed(undefined)}
        reference={refImage}
        onClearReference={() => setRefImage(null)}
      />
    </div>
  );

  return (
    // ph-no-capture: same rationale as the chat room — prompts, titles, and
    // generated art ride this whole surface (attributes are never masked).
    <div className="ph-no-capture flex h-full min-h-0 w-full flex-col lg:h-dvh lg:overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Desktop: canvas + filmstrip. Hidden below lg (the strip stands in). */}
        <div className="hidden min-h-0 min-w-0 flex-1 flex-col lg:flex">
          <StudioCanvas
            images={images}
            selectedId={selectedId}
            onSelect={(id) => {
              userNavigatedRef.current = id !== null;
              setSelectedId(id);
              if (id) persistLastSelected(id);
            }}
            characterName={character.name}
            avatarPath={character.avatarPath}
            avatarHash={character.avatarHash}
            lineageRef={character.ref}
            publish={props.publish}
            onDeleted={() => {
              setSelectedId(null);
              void mutateLibrary();
            }}
            onReference={pickReference}
            loadError={!libraryData && Boolean(libraryError)}
          />
          <ImageFilmstrip
            images={images}
            pending={pendingTotal}
            currentId={selectedId ?? images[0]?.id ?? null}
            selected={new Set()}
            onToggleSelect={() => setLibraryOpen(true)}
            onOpen={(img) => selectImage(img.id)}
            onOpenGrid={() => setLibraryOpen(true)}
            onReference={pickReference}
            trailing={null}
          />
        </div>

        {rail}
      </div>

      <TopUpSheet
        open={topUpOpen}
        onClose={() => setTopUpOpen(false)}
        tierPriceMicro={tierPrice}
        hasQueuedTurn={hasQueuedTurn}
        onPaid={() => {
          // In-sheet payment landed (the sheet already polled the shared
          // balance key): nudge the thread + library once — the thread hook
          // keeps polling on its own while a queued turn is firing.
          void thread.refresh();
          void mutateLibrary();
        }}
      />
      <StudioLibraryModal
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        characterName={character.name}
        images={images}
        pending={pendingTotal}
        publish={props.publish}
        onOpenImage={(img) => selectImage(img.id)}
        onChanged={() => void mutateLibrary()}
        onReference={pickReference}
      />
      {/* Mobile fullscreen viewer — the canvas actions live here on touch. */}
      {shownMobile ? (
        <ImageLightbox
          src={shownMobile.url}
          alt={`Image of ${character.name}`}
          open
          onClose={() => setMobileViewerId(null)}
          nav={{
            index: images.findIndex((i) => i.id === shownMobile.id),
            count: images.length,
            onPrev: () => {
              const i = images.findIndex((im) => im.id === shownMobile.id);
              const prev = images[(i - 1 + images.length) % images.length];
              if (prev) setMobileViewerId(prev.id);
            },
            onNext: () => {
              const i = images.findIndex((im) => im.id === shownMobile.id);
              const next = images[(i + 1) % images.length];
              if (next) setMobileViewerId(next.id);
            },
          }}
          action={
            // The no-hover ↪ path: touch users pick a reference from here.
            <button
              type="button"
              onClick={() => pickReference(shownMobile)}
              className="min-h-11 rounded-full border border-remix/50 bg-remix-deep/90 px-4 text-xs font-medium text-white transition-colors hover:bg-remix-deep"
            >
              ✨ More like this
            </button>
          }
        />
      ) : null}
    </div>
  );
}
