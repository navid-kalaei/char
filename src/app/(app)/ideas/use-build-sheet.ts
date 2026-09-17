"use client";

// Creator v2 §03/§04 — the Build sheet's one stateful hook. The components are
// renders of what this returns; every mutation lives here so the cache
// discipline has a single home:
//
//  • On the CAST PAGE (`card` mode) this hook polls NOTHING on a timer except a
//    portrait batch its own card ordered: the page's one idea read is the
//    poller and the watch heartbeat (audit §3.11), a draft card fetches no
//    detail at all, and a ready card re-reads its detail only when the idea
//    read says the member moved (`refresh`).
//  • On the SHEET exactly one build detail is polled — the active tab's. Polling the
//    detail IS the watch heartbeat (it stamps `watched_at`, suppressing the
//    build_ready notification), so fetching a sibling's detail would silently
//    kill that sibling's notification. Tab chips come from the IDEA read,
//    which suppresses nothing.
//  • Every mutation path ends in a `mutateDetail(...)`: the poll interval is a
//    function of the cached detail, so a mutation that changes server state
//    without touching the cache freezes the poll mid-build (the 202 retry is
//    the canonical trap).
//  • ✎ commits round-trip the FULL card (`cardInput` from the wire) with the
//    wire's `cardId` as baseCardId — `updateCharacterCard` replaces the card,
//    and a one-field payload would wipe every field the sheet doesn't show.

import { useCallback, useEffect, useRef, useState } from "react";
import { setActivity } from "@/lib/analytics/analytics-client";
import { z } from "zod";
import { ApiError, apiSend } from "@/lib/api-client";
import { useSWRConfig } from "swr";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { ImageListResponseSchema, type GeneratedImageView } from "@/lib/validators";
import type { CharacterCardInputRaw } from "@/lib/characters/character-card";
import {
  buildHasWorkPending,
  buildIsWriting,
  creatorBuildDetailWireSchema,
  creatorIdeaDetailWireSchema,
  creatorSectionRerollWireSchema,
  type CreatorBuildDetailWire,
  type CreatorBuildSection,
  type CreatorCastMemberWire,
} from "@/lib/characters/creator-schema";
import {
  castMemberKey,
  creatorIdeaKey,
  creatorNotice,
  requiredMicroOf,
  type CreatorNotice,
} from "./creator-states";
import { castMemberPartApi, castSectionApi, lorebookEntryApi } from "@/lib/api-urls";

/** Poll cadence while the build moves — must stay well under the server's 20s
 *  watch window or the sheet stops counting as "watching". */
const POLL_MS = 3_000;

/** How long after mount sibling tabs keep polling the idea read. A sibling
 *  build finishes in ~a minute; a DRAFT older than this is abandoned, and
 *  polling it forever would tail an idle row (the creator-spark bound). */
const SIBLING_TAIL_MS = 3 * 60_000;

/** Sections whose ✎ edits a slice of the character card. Lore edits address
 *  real lorebook rows instead; portrait has no text at all. */
export const EDITABLE_SECTIONS = ["identity", "description", "personality", "story", "voice"] as const;
export type EditableSection = (typeof EDITABLE_SECTIONS)[number];

export type RerollableSection = EditableSection | "lore";

export type SaveOutcome =
  | { ok: true }
  | { ok: false; reason: "conflict" | "building" | "failed"; message: string };

/** A notice anchored to the section whose tap it refused, carrying the exact
 *  tap to re-fire — "retry" on an entry-save failure must never re-buy a
 *  reroll. */
export interface SectionNotice {
  section: CreatorBuildSection;
  body: CreatorNotice;
  retry: () => void;
}

/** The slice of the card each editable section owns — the ✎ commit patches
 *  exactly this over the full cardInput, and the pre-reroll stash captures it. */
function sliceOf(
  section: EditableSection,
  card: CharacterCardInputRaw,
): Partial<CharacterCardInputRaw> {
  switch (section) {
    case "identity":
      return { name: card.name, tags: card.tags, identity: card.identity };
    case "description":
      return { description: card.description };
    case "personality":
      return { personality: card.personality };
    case "story":
      return { scenario: card.scenario };
    case "voice":
      return {
        firstMessage: card.firstMessage,
        alternateGreetings: card.alternateGreetings,
        messageExample: card.messageExample,
      };
  }
}


export interface BuildSheet {
  detail: CreatorBuildDetailWire | undefined;
  detailError: Error | undefined;
  /** Re-read the detail now (card mode: the idea read saw this member move). */
  refresh: () => void;
  /** The idea's cast, for the tab strip (empty until the idea read lands). */
  cast: CreatorCastMemberWire[];
  /** Every render for this character, newest first (the portrait rail). */
  images: GeneratedImageView[];
  /** The portraits list failed to load (rule 13: NOT the pre-render empty
   *  state — the rail says "couldn't load", never "rendering"). */
  imagesError: Error | undefined;
  /** The section a reroll/retry currently occupies — busy THAT section only. */
  busySection: CreatorBuildSection | null;
  /** A card PUT is in flight (commits are serialized). */
  saving: boolean;
  /** A portrait-batch order is in flight (the tap itself, not the render). */
  orderingPortraits: boolean;
  notice: SectionNotice | null;
  dismissNotice: () => void;
  /** The pipeline holds exclusive write — hide every ✎/↻ (server enforces
   *  the same via 409 build_in_progress; this is the honest affordance). */
  pipelineWriting: boolean;
  canEdit: boolean;
  hasStash: (section: EditableSection) => boolean;
  saveCard: (section: EditableSection, patch: Partial<CharacterCardInputRaw>) => Promise<SaveOutcome>;
  reroll: (section: RerollableSection) => void;
  retrySection: (section: CreatorBuildSection) => void;
  restoreSection: (section: EditableSection) => void;
  restoreLore: () => void;
  saveLook: (look: string) => Promise<void>;
  orderPortraits: () => void;
  chooseAvatar: (imageId: string) => void;
  saveLoreEntry: (entryId: string, patch: { title: string; keys: string[]; content: string }) => Promise<void>;
  deleteLoreEntry: (entryId: string) => Promise<void>;
}

/** Cast-page mode: `ideaKey` is the page's ONE polled idea read (revalidated
 *  after a retry, since this hook's own poll is off); `ready` gates the detail
 *  fetch — a draft card renders from the idea read alone. */
export interface BuildSheetCard {
  ideaKey: string;
  ready: boolean;
}

export function useBuildSheet(ideaRef: string, memberRef: string, card?: BuildSheetCard): BuildSheet {
  const memberKey = card && !card.ready ? null : castMemberKey(ideaRef, memberRef);
  const cardMode = card != null;
  const { mutate: mutateKey } = useSWRConfig();
  const [busySection, setBusySection] = useState<CreatorBuildSection | null>(null);
  const [saving, setSaving] = useState(false);
  const [orderingPortraits, setOrderingPortraits] = useState(false);
  const [notice, setNotice] = useState<SectionNotice | null>(null);

  const aborts = useRef(new Set<AbortController>());
  useEffect(() => {
    const set = aborts.current;
    return () => set.forEach((c) => c.abort());
  }, []);

  const withAbort = useCallback(async <T,>(run: (signal: AbortSignal) => Promise<T>) => {
    const controller = new AbortController();
    aborts.current.add(controller);
    try {
      return await run(controller.signal);
    } finally {
      aborts.current.delete(controller);
    }
  }, []);

  const {
    data: detail,
    error: detailError,
    mutate: mutateDetail,
  } = useApiQuery(memberKey, creatorBuildDetailWireSchema, {
    revalidateOnFocus: false,
    refreshInterval: (latest) => {
      // Card mode: section progress arrives through the page's idea read; only
      // a queued portrait batch (not on that read) is this card's to follow.
      if (card) return latest?.portraitBatch?.status === "queued" ? POLL_MS : 0;
      if (!latest) return POLL_MS;
      // The ONE watcher predicate (creator-schema): also goes idle on a
      // STALLED build (a section failed, nothing moving until the retry tap,
      // which mutates the detail and re-arms this) and on a refunded/abandoned
      // one — never polls forever.
      return buildHasWorkPending(latest.sections, latest.charge) ||
        latest.portraitBatch?.status === "queued"
        ? POLL_MS
        : 0;
    },
  });

  // Layer-4 exit state: while the build (or its portrait batch) has work
  // pending, every analytics event — crucially $pageleave — carries the
  // "building" activity, so leaving mid-build is a queryable fact. The effect
  // destructor clears it on completion AND on unmount (rule 12).
  const building = detail
    ? buildHasWorkPending(detail.sections, detail.charge) || detail.portraitBatch?.status === "queued"
    : false;
  useEffect(() => {
    // Card mode: the cast page owns the activity (N cards would stomp it).
    if (!building || cardMode) return;
    setActivity({ name: "creator_build", status: "building", job_id: memberRef });
    return () => setActivity(null);
  }, [building, memberRef, cardMode]);

  // A "still working" refusal is about the work in flight — when that work
  // lands, the sentence is no longer true, so it goes with it.
  // (Adjusted DURING render — the prev-value pattern; a data transition, not
  // a side effect.)
  const [prevBuilding, setPrevBuilding] = useState(building);
  if (building !== prevBuilding) {
    setPrevBuilding(building);
    if (!building && notice?.body.kind === "busy") setNotice(null);
  }

  // Latest detail for commit-time reads: a blur handler must build its payload
  // from the freshest cardId/cardInput, not from its render closure.
  const detailRef = useRef<CreatorBuildDetailWire | undefined>(detail);
  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  // Sibling data — the idea read, which does NOT stamp any watch state.
  const mountedAt = useRef(Date.now());
  const { data: ideaDetail } = useApiQuery(
    // Card mode: the page already holds the idea read — no second subscriber.
    card ? null : creatorIdeaKey(ideaRef),
    creatorIdeaDetailWireSchema,
    {
      revalidateOnFocus: false,
      refreshInterval: (latest) => {
        if (!latest) return 0;
        // `status === "draft"` is the WRONG question here: a sibling flips
        // `ready` when its Voice lands and renders its portrait afterwards, so
        // this stopped polling one render early and the sibling's cast cell
        // never got its avatar. Ask "is any work still coming?" instead.
        const siblingBuilding = latest.cast.some(
          (m) => m.memberRef !== memberRef && buildHasWorkPending(m.sections, m.charge),
        );
        return siblingBuilding && Date.now() - mountedAt.current < SIBLING_TAIL_MS ? POLL_MS : 0;
      },
    },
  );

  // Candidate images — the member-scoped list (same GeneratedImageView shape
  // as the library's) — no interval of its own; the detail poll is the newness
  // signal (effect below).
  const imagesKey = memberKey ? castMemberPartApi(ideaRef, memberRef, "portraits") : null;
  const {
    data: imageList,
    error: imagesError,
    mutate: mutateImages,
  } = useApiQuery(imagesKey, ImageListResponseSchema, {
    revalidateOnFocus: false,
  });
  const delivered = detail?.portraitBatch?.delivered;
  const portraitState = detail?.sections.portrait?.state;
  const avatarHash = detail?.character.avatarHash;
  useEffect(() => {
    if (imagesKey) void mutateImages();
  }, [imagesKey, delivered, portraitState, avatarHash, mutateImages]);

  // Pre-reroll stash: the old slice, captured at fire time, PUT back on
  // "restore previous". Session-scoped by design — the history API is
  // metadata-only, so the durable trail stays in the full editor's History.
  const stashRef = useRef<Partial<Record<EditableSection, Partial<CharacterCardInputRaw>>>>({});

  const savingRef = useRef(false);

  async function saveCard(
    section: EditableSection,
    patch: Partial<CharacterCardInputRaw>,
  ): Promise<SaveOutcome> {
    if (savingRef.current) {
      return { ok: false, reason: "failed", message: "Another save is still running." };
    }
    savingRef.current = true;
    setSaving(true);
    try {
      // One rebase-and-retry on a CAS miss: something (a landing section, an
      // avatar pick) moved the card under us; the one-field patch reapplies
      // cleanly onto the fresh cardInput.
      for (let attempt = 0; attempt < 2; attempt++) {
        const d = detailRef.current;
        if (!d) return { ok: false, reason: "failed", message: "The build hasn't loaded yet." };
        const fd = new FormData();
        fd.append("payload", JSON.stringify({ ...d.cardInput, ...patch }));
        fd.append("baseCardId", d.cardId);
        try {
          await withAbort((signal) =>
            apiSend("PUT", castMemberPartApi(ideaRef, memberRef, "card"), fd, undefined, {
              signal,
            }),
          );
          await mutateDetail();
          return { ok: true };
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            if (err.code === "build_in_progress") {
              return {
                ok: false,
                reason: "building",
                message: "Still writing — your text is kept; save again once this section lands.",
              };
            }
            // Rebase onto what the refetch RETURNED: `detailRef` only catches
            // up after React re-renders, which is later than this microtask —
            // reading it here re-sent the stale baseCardId, so the "silent
            // retry" conflicted again every time.
            const fresh = await mutateDetail();
            if (fresh) detailRef.current = fresh;
            if (attempt === 0) continue;
            return {
              ok: false,
              reason: "conflict",
              message: "This character changed elsewhere — save again to keep your version.",
            };
          }
          const message = err instanceof Error && err.message ? err.message : "Couldn't save.";
          return { ok: false, reason: "failed", message };
        }
      }
      return { ok: false, reason: "failed", message: "Couldn't save." };
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function reroll(section: RerollableSection): void {
    const d = detailRef.current;
    if (!d || busySection) return;
    // The outgoing version (lore restores server-side instead) — captured now,
    // stashed only once the reroll LANDS: a refused reroll (409/402/429) used
    // to overwrite the stash with the current text, destroying the one version
    // "restore previous" existed to bring back.
    const outgoing = section === "lore" ? null : sliceOf(section, d.cardInput);
    setBusySection(section);
    setNotice(null);
    void (async () => {
      try {
        const res = await withAbort((signal) =>
          apiSend(
            "POST",
            castSectionApi(ideaRef, memberRef, section, "reroll"),
            undefined,
            creatorSectionRerollWireSchema,
            { signal },
          ),
        );
        // Populate, don't refetch: SWR discards any poll dispatched before
        // this, so the old section can't repaint over the fresh one.
        await mutateDetail(res.detail, { revalidate: false });
        if (section !== "lore" && outgoing) stashRef.current[section] = outgoing;
      } catch (err) {
        // A 409 here is `build_busy` — the server refuses a reroll while ANY
        // section is running, the still-rendering portrait included (both a
        // reroll and the portrait's avatar-apply write the card). The state
        // that explains it is invisible in the sheet, so SAY it: swallowing
        // this made the tap look like a dead button. Refetch too, in case the
        // truth already moved on.
        if (err instanceof ApiError && err.status === 409) void mutateDetail();
        setNotice({
          section,
          retry: () => reroll(section),
          body: creatorNotice(err, {
            count: 1,
            priceMicro: requiredMicroOf(err, 0),
            noun: "reroll",
          }),
        });
      } finally {
        setBusySection(null);
      }
    })();
  }

  function retrySection(section: CreatorBuildSection): void {
    // No detail needed: the cast card offers this from the idea read's copy
    // before the member's detail lands, and the server re-checks the section.
    if (busySection) return;
    setBusySection(section);
    setNotice(null);
    void (async () => {
      try {
        await withAbort((signal) =>
          apiSend("POST", castSectionApi(ideaRef, memberRef, section, "retry"), undefined, undefined, {
            signal,
          }),
        );
      } catch (err) {
        // Same as reroll: `build_busy` is invisible in the sheet, so say it
        // rather than leaving a tap that does nothing.
        setNotice({
          section,
          retry: () => retrySection(section),
          body: creatorNotice(err, {
            count: 1,
            priceMicro: requiredMicroOf(err, 0),
            noun: "retry",
          }),
        });
      } finally {
        // ALWAYS refresh: the 202 changed server state the poll predicate
        // reads from cache — skip this and the sheet freezes mid-build. In card
        // mode that predicate lives on the page's idea read.
        void mutateDetail();
        if (card) void mutateKey(card.ideaKey);
        setBusySection(null);
      }
    })();
  }

  function restoreSection(section: EditableSection): void {
    const stash = stashRef.current[section];
    const d = detailRef.current;
    if (!stash || !d) return;
    const current = sliceOf(section, d.cardInput);
    void saveCard(section, stash).then((out) => {
      // Swap: restoring keeps the replaced version restorable — a toggle.
      if (out.ok) stashRef.current[section] = current;
      // A failed restore says so (rule 13) — never a tap that did nothing.
      else setNotice({ section, retry: () => restoreSection(section), body: { kind: "failed", message: out.message } });
    });
  }

  function restoreLore(): void {
    const d = detailRef.current;
    if (!d || busySection) return;
    setBusySection("lore");
    void (async () => {
      try {
        await withAbort((signal) =>
          apiSend("POST", castSectionApi(ideaRef, memberRef, "lore", "restore"), undefined, undefined, {
            signal,
          }),
        );
      } catch (err) {
        setNotice({
          section: "lore",
          retry: () => restoreLore(),
          body: creatorNotice(err, { count: 1, priceMicro: 0, noun: "restore" }),
        });
      } finally {
        void mutateDetail();
        setBusySection(null);
      }
    })();
  }

  async function saveLook(look: string): Promise<void> {
    const d = detailRef.current;
    if (!d || look === (d.look ?? "")) return;
    try {
      await withAbort((signal) =>
        apiSend("PATCH", castMemberPartApi(ideaRef, memberRef, "look"), { look }, undefined, { signal }),
      );
      void mutateDetail();
    } catch (err) {
      setNotice({
        section: "portrait",
        retry: () => void saveLook(look),
        body: creatorNotice(err, { count: 1, priceMicro: 0, noun: "look" }),
      });
    }
  }

  function orderPortraits(): void {
    const d = detailRef.current;
    if (!d || orderingPortraits) return;
    setOrderingPortraits(true);
    setNotice(null);
    void (async () => {
      try {
        await withAbort((signal) =>
          apiSend("POST", castMemberPartApi(ideaRef, memberRef, "portrait"), undefined, undefined, {
            signal,
          }),
        );
        await mutateDetail();
      } catch (err) {
        // The ONE 409 that stays quiet: `batch_in_flight` means the render the
        // user asked for is already happening, and the button itself says so
        // ("rendering 2…"). A notice would be noise, not news.
        if (err instanceof ApiError && err.status === 409) void mutateDetail();
        else
          setNotice({
            section: "portrait",
            retry: () => orderPortraits(),
            body: creatorNotice(err, {
              count: 1,
              // The server's own `requiredMicro` wins; the local estimate is
              // only the fallback, and `?? 0` here is safe because a null price
              // means the button was never armed to produce this error.
              priceMicro: requiredMicroOf(err, d.estimate.portraitBatchMicro ?? 0),
              noun: "portrait batch",
            }),
          });
      } finally {
        setOrderingPortraits(false);
      }
    })();
  }

  function chooseAvatar(imageId: string): void {
    const d = detailRef.current;
    if (!d) return;
    void (async () => {
      try {
        await withAbort((signal) =>
          apiSend("POST", castMemberPartApi(ideaRef, memberRef, "avatar"), { imageId }, undefined, { signal }),
        );
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 409)) {
          setNotice({
            section: "portrait",
            retry: () => chooseAvatar(imageId),
            body: creatorNotice(err, { count: 1, priceMicro: 0, noun: "avatar" }),
          });
        }
      }
      // Always: setting the avatar writes a NEW card snapshot — the wire's
      // cardId is stale the moment this returns.
      await mutateDetail();
      void mutateImages();
    })();
  }

  async function saveLoreEntry(
    entryId: string,
    patch: { title: string; keys: string[]; content: string },
  ): Promise<void> {
    const lore = detailRef.current?.lore;
    if (!lore) return;
    try {
      await withAbort((signal) =>
        apiSend(
          "PUT",
          lorebookEntryApi(lore.bookRef, entryId),
          patch,
          undefined,
          { signal },
        ),
      );
    } catch (err) {
      setNotice({
        section: "lore",
        retry: () => void saveLoreEntry(entryId, patch),
        body: creatorNotice(err, { count: 1, priceMicro: 0, noun: "entry" }),
      });
    }
    void mutateDetail();
  }

  async function deleteLoreEntry(entryId: string): Promise<void> {
    const lore = detailRef.current?.lore;
    if (!lore) return;
    try {
      await withAbort((signal) =>
        apiSend(
          "DELETE",
          lorebookEntryApi(lore.bookRef, entryId),
          undefined,
          undefined,
          { signal },
        ),
      );
    } catch (err) {
      setNotice({
        section: "lore",
        retry: () => void deleteLoreEntry(entryId),
        body: creatorNotice(err, { count: 1, priceMicro: 0, noun: "entry" }),
      });
    }
    void mutateDetail();
  }

  // The ONE predicate (creator-schema) — the same answer the cast cell and the
  // library's pending card give, so the three surfaces can never disagree about
  // whether the pipeline still holds this card.
  const pipelineWriting = !!detail && buildIsWriting(detail.sections, detail.charge);

  return {
    detail,
    detailError,
    refresh: () => void mutateDetail(),
    cast: ideaDetail?.cast ?? [],
    images: imageList?.images ?? [],
    imagesError,
    busySection,
    saving,
    orderingPortraits,
    notice,
    dismissNotice: () => setNotice(null),
    pipelineWriting,
    canEdit: !pipelineWriting && busySection == null && !saving,
    hasStash: (section) => stashRef.current[section] != null,
    saveCard,
    reroll,
    retrySection,
    restoreSection,
    restoreLore,
    saveLook,
    orderPortraits,
    chooseAvatar,
    saveLoreEntry,
    deleteLoreEntry,
  };
}
