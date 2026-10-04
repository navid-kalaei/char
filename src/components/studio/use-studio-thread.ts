"use client";

// The studio thread engine — the client half of lib/studio/turns.ts. Owns the
// session-detail SWR cache (turns), the optimistic send, and the per-turn image
// request loop (silent retry ×2 on failure, 429 wait-and-resume, abort on
// unmount — the use-image-generation discipline, retargeted at the per-turn
// endpoint that never sees a prompt).

import { useCallback, useEffect, useRef, useState } from "react";
import { mutate as globalMutate } from "swr";
import { apiGet, apiSend, ApiError, parseApiErrorBody } from "@/lib/api-client";
import { decodeError, decodeLiveText } from "@/lib/inference/protocol";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { imageListKey } from "@/components/images/image-library";
import { beginImageGeneration, endImageGeneration } from "@/lib/images/generation-activity";
import { setActivity } from "@/lib/analytics/analytics-client";
import { BalanceResponseSchema, ImageTaskResponseSchema, RateLimitedBodySchema } from "@/lib/validators";
import {
  StudioOpenerResponseSchema,
  StudioSessionDetailResponseSchema,
  StudioTurnImageResponseSchema,
  StudioTurnResponseSchema,
  type StudioSessionWire,
  type StudioTurnWire,
} from "@/lib/studio/studio-schema";
import { z } from "zod";
import { BILLING_BALANCE_API, imageTaskApi, studioSessionApi, studioOpenerApi, studioTurnImagesApi, studioTurnsApi } from "@/lib/api-urls";

/** Wait out a minute-window rate brake; longer windows surface as failure. */
const RETRY_MAX_SEC = 120;
/** Silent auto-retries per image on a platform failure (spec: ×2). */
const IMAGE_RETRIES = 2;
/** Poll cadence while a queued turn is waiting on payment / the runner. */
const QUEUE_POLL_MS = 3_000;

/** Poll a 202 render task (images/render-tasks.ts) until it resolves —
 *  delivered → the image pair, failed/expired/aborted → null. */
async function awaitImageTask(taskId: string, signal: AbortSignal): Promise<{ id: string; url: string } | null> {
  for (;;) {
    await new Promise<void>((res) => {
      const t = setTimeout(res, QUEUE_POLL_MS);
      signal.addEventListener("abort", () => { clearTimeout(t); res(); }, { once: true });
    });
    if (signal.aborted) return null;
    const task = await apiGet(imageTaskApi(taskId), ImageTaskResponseSchema, { signal });
    if (task.status === "pending") continue;
    return task.status === "delivered" ? task.image : null;
  }
}
/** A ready turn short of images with nothing in flight, no failure entry and
 *  no server-side work (`filling`) is STRANDED — the tab left mid-turn before
 *  the image loop ran (audit ST-F2). Older than this it is resumed on mount;
 *  younger, only the Retry chip offers it, because another tab's in-request
 *  loop (≤ the route's 120 s maxDuration) may still own those images. */
export const STRANDED_AFTER_MS = 3 * 60_000;

export function isStrandedTurn(t: StudioTurnWire, now: number): boolean {
  return (
    t.status === "ready" &&
    t.imagesRequested > t.images.length &&
    t.failures.length === 0 &&
    !t.filling &&
    now - t.createdAt > STRANDED_AFTER_MS
  );
}

export type SendResult = { ok: true; queued: boolean } | { ok: false; message: string };

/** ↪ Reference chip payload — the minimal client-known pair (id for the wire,
 *  url for the optimistic thumb). */
export type StudioReference = { id: string; url: string };

const DetailSchema = StudioSessionDetailResponseSchema;
type Detail = z.infer<typeof DetailSchema>;

export function detailKey(sessionRef: string): string {
  return studioSessionApi(sessionRef);
}

export interface StudioThread {
  session: StudioSessionWire;
  turns: StudioTurnWire[];
  /** The optimistic user message while its POST is in flight. */
  sendingText: string | null;
  /** The in-flight message's reference, for the optimistic bubble's thumb. */
  sendingRef: StudioReference | null;
  /** The assistant reply streaming in live for the in-flight turn ("" until
   *  the first delta; null when nothing is in flight). */
  streamingReply: string | null;
  sendTurn: (text: string, reference?: StudioReference | null) => Promise<SendResult>;
  /** In-flight image generations per turn id — one spinner tile each. */
  pendingByTurn: Readonly<Record<string, number>>;
  /** Re-run the image loop for a ready turn's missing images (the Retry chip). */
  retryTurnImages: (turnId: string) => void;
  /** Force a refresh (the top-up return poll rides this). */
  refresh: () => Promise<unknown>;
  /** Load failed vs genuinely absent stays distinguishable upstream. */
  loadError: boolean;
}

export function useStudioThread(args: {
  sessionRef: string;
  lineageId: string;
  /** The same character's humane SHORT ref — what the images list is keyed by. */
  lineageRef: string;
  fallback: { session: StudioSessionWire; turns: StudioTurnWire[] };
  /** Fired per delivered image (canvas auto-follow). */
  onImageDelivered?: (image: { id: string; url: string }) => void;
}): StudioThread {
  const { sessionRef, lineageId, lineageRef } = args;
  const [sendingText, setSendingText] = useState<string | null>(null);
  const [sendingRef, setSendingRef] = useState<StudioReference | null>(null);
  const [streamingReply, setStreamingReply] = useState<string | null>(null);
  const [pendingByTurn, setPendingByTurn] = useState<Readonly<Record<string, number>>>({});

  /** A GET of the detail has landed in SWR's cache (see `patchDetail`). */
  const loadedRef = useRef(false);
  const {
    data,
    error,
    mutate,
  } = useApiQuery(detailKey(sessionRef), DetailSchema, {
    fallbackData: { session: args.fallback.session, turns: args.fallback.turns },
    revalidateOnFocus: false,
    onSuccess: () => {
      loadedRef.current = true;
    },
    // Poll while a queued turn waits on payment, and while the server is still
    // producing a turn's images (`filling`: the queue runner's lease or a live
    // durable render task) — the wire says so, no tail-window guessing.
    refreshInterval: (latest) => {
      const turns = latest?.turns ?? [];
      return turns.some((t) => t.status === "queued" || t.filling) ? QUEUE_POLL_MS : 0;
    },
  });

  // Same schema'd read as every balance consumer (shared-key discipline —
  // balance-schema.test.ts): the mutate is how each outcome refreshes money.
  const { mutate: refreshBalance } = useApiQuery(
    BILLING_BALANCE_API,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );

  const onDeliveredRef = useRef(args.onImageDelivered);
  const fallbackRef = useRef<Detail>(args.fallback);
  useEffect(() => {
    onDeliveredRef.current = args.onImageDelivered;
    fallbackRef.current = args.fallback;
  });

  /**
   * Apply a local change to the cached session detail — the ONE way this hook
   * edits it. `fallbackData` renders but is never written to SWR's cache, so
   * until a GET lands (or when it failed) an updater receives `undefined`.
   * Returning that used to wipe the change AND make SWR discard the in-flight
   * GET as older than the mutation, leaving the cache empty for the page's
   * life: the first turn never reached the thread (VT-126). So an empty cache
   * is patched from the server snapshot the page is showing, and — since a
   * mutation drops any load it races — every patch re-reads until one GET has
   * actually landed, which also heals a stale snapshot.
   */
  const patchDetail = useCallback(
    (update: (detail: Detail) => Detail) => {
      void mutate((cur: Detail | undefined) => update(cur ?? fallbackRef.current), {
        revalidate: !loadedRef.current,
      });
    },
    [mutate],
  );

  // Images can also arrive SERVER-side (the zero-balance queue runner fills a
  // fired turn while we merely poll) — when the polled thread grows images,
  // the library strip and the balance must follow, same as a local delivery.
  const serverImageCount = (data?.turns ?? []).reduce((n, t) => n + t.images.length, 0);
  const prevImageCount = useRef(serverImageCount);
  useEffect(() => {
    if (serverImageCount === prevImageCount.current) return;
    prevImageCount.current = serverImageCount;
    void globalMutate(imageListKey({ kind: "character", lineageRef }));
    void refreshBalance();
  }, [serverImageCount, lineageRef, refreshBalance]);

  const bump = useCallback((turnId: string, delta: number) => {
    setPendingByTurn((p) => {
      const next = (p[turnId] ?? 0) + delta;
      if (next > 0) return { ...p, [turnId]: next };
      const rest = { ...p };
      delete rest[turnId];
      return rest;
    });
  }, []);

  // Rule 12: nothing outlives the component — every request and wait aborts.
  const abortsRef = useRef(new Set<AbortController>());
  useEffect(() => {
    const aborts = abortsRef.current;
    return () => aborts.forEach((c) => c.abort());
  }, []);

  // LLM lore-hook opener (slice 5): fire once, in the background, when the
  // thread is genuinely empty and no opener has landed yet. Never blocks the
  // room's first paint (the deterministic client text already renders); a
  // null/failed response just leaves that fallback in place.
  const openerRequestedRef = useRef(false);
  useEffect(() => {
    if (openerRequestedRef.current) return;
    if (!data) return;
    if (data.turns.length > 0 || data.session.openerText) return;
    openerRequestedRef.current = true;
    const controller = new AbortController();
    abortsRef.current.add(controller);
    apiSend("POST", studioOpenerApi(sessionRef), {}, StudioOpenerResponseSchema, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.opener) return;
        const { opener } = res;
        patchDetail((cur) => ({ ...cur, session: { ...cur.session, openerText: opener } }));
      })
      .catch(() => {}) // silent — the deterministic fallback stays
      .finally(() => abortsRef.current.delete(controller));
  }, [data, patchDetail, sessionRef]);

  /** Append one delivered image to its turn in the cached detail (no refetch). */
  const attachImage = useCallback(
    (turnId: string, image: { id: string; url: string }) => {
      patchDetail((cur) => ({
        ...cur,
        turns: cur.turns.map((t) => (t.id === turnId ? { ...t, images: [...t.images, image] } : t)),
      }));
      // The filmstrip/canvas/grid all share the library key.
      void globalMutate(imageListKey({ kind: "character", lineageRef }));
      onDeliveredRef.current?.(image);
    },
    [patchDetail, lineageRef],
  );

  const generateOne = useCallback(
    async (turnId: string) => {
      bump(turnId, 1);
      beginImageGeneration();
      const controller = new AbortController();
      abortsRef.current.add(controller);
      try {
        let failures = 0;
        for (;;) {
          try {
            const res = await apiSend(
              "POST",
              studioTurnImagesApi(turnId),
              {},
              StudioTurnImageResponseSchema,
              { signal: controller.signal },
            );
            if ("pending" in res) {
              // 202: the job outlived the request; the sweeper appends the image
              // to the turn server-side. Poll the task so the tile resolves in
              // place instead of waiting for the next detail revalidate.
              const image = await awaitImageTask(res.taskId, controller.signal);
              if (controller.signal.aborted) return;
              if (image) attachImage(turnId, image);
              else void mutate(); // failed/expired: the persisted failure entry shows
              return;
            }
            attachImage(turnId, res.image);
            return;
          } catch (err) {
            if (controller.signal.aborted) return;
            // 429 = per-user rate brake; 503 busy = the global concurrency cap
            // (both carry retryAfterSec — wait it out, the tile stays).
            if (err instanceof ApiError && (err.status === 429 || err.status === 503)) {
              const retry = RateLimitedBodySchema.safeParse(err.body);
              if (retry.success && retry.data.retryAfterSec <= RETRY_MAX_SEC) {
                await new Promise<void>((res) => {
                  const t = setTimeout(res, retry.data.retryAfterSec * 1000);
                  controller.signal.addEventListener(
                    "abort",
                    () => {
                      clearTimeout(t);
                      res();
                    },
                    { once: true },
                  );
                });
                if (controller.signal.aborted) return;
                continue; // rate-braked, not failed — the tile stays
              }
            }
            // Platform failure: retry silently ×2 (spec), then leave it to the
            // persisted failure entry (the revalidate below picks it up).
            if (err instanceof ApiError && err.status === 502 && failures < IMAGE_RETRIES) {
              failures += 1;
              continue;
            }
            void mutate(); // pick up server-recorded failures / refusals
            void refreshBalance();
            return;
          }
        }
      } finally {
        abortsRef.current.delete(controller);
        endImageGeneration();
        if (!controller.signal.aborted) {
          bump(turnId, -1);
          void refreshBalance();
        }
      }
    },
    [bump, attachImage, mutate, refreshBalance],
  );

  const runTurnImages = useCallback(
    (turn: StudioTurnWire) => {
      const missing = turn.imagesRequested - turn.images.length;
      for (let i = 0; i < missing; i++) void generateOne(turn.id);
    },
    [generateOne],
  );

  const sendTurn = useCallback(
    async (rawText: string, reference?: StudioReference | null): Promise<SendResult> => {
      const text = rawText.trim();
      if (!text) return { ok: false, message: "" };
      setSendingText(text);
      setSendingRef(reference ?? null);
      // Exit state: a $pageleave while this is set = left during the studio
      // assistant turn (image renders then take over via generation-activity).
      setActivity({ name: "studio_turn", status: "rendering", job_id: sessionRef });
      // Rule 12: the stream read aborts with the component.
      const controller = new AbortController();
      abortsRef.current.add(controller);
      try {
        // Raw fetch, not api-client: the reply streams live over the chat wire
        // protocol (deltas, then FINAL_MARKER + the {turn, queued} JSON;
        // failures ride ERROR_MARKER) — see the turns route.
        const res = await fetch(studioTurnsApi(sessionRef, { stream: true }), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, ...(reference ? { referenceImageRef: reference.id } : {}) }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          // Pre-stream rejection (bad body, dead session) — plain JSON error.
          const body: unknown = await res.json().catch(() => ({}));
          return {
            ok: false,
            message: parseApiErrorBody(body).error || "Couldn't reach the studio — your message wasn't sent.",
          };
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let acc = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          acc += decoder.decode(value, { stream: true });
          const live = decodeLiveText(acc);
          // Once FINAL lands, `live.text` is the turn JSON — never render it.
          if (!live.finalReceived && !decodeError(acc)) setStreamingReply(live.text);
        }
        const streamErr = decodeError(acc);
        if (streamErr) {
          if (streamErr.code === "assistant_failed") {
            // The turn persisted server-side as failed — show it in-thread.
            void mutate();
            return { ok: true, queued: false };
          }
          return {
            ok: false,
            message: streamErr.message || "Couldn't reach the studio — your message wasn't sent.",
          };
        }
        const live = decodeLiveText(acc);
        // The FINAL payload is a wire boundary — safeParse, never trust (rule 4).
        let parsed: z.infer<typeof StudioTurnResponseSchema> | null = null;
        if (live.finalReceived) {
          try {
            const r = StudioTurnResponseSchema.safeParse(JSON.parse(live.text));
            parsed = r.success ? r.data : null;
          } catch {
            parsed = null;
          }
        }
        if (!parsed) {
          // Truncated/garbled stream: the turn may still have persisted —
          // revalidate so it shows up rather than silently vanishing.
          void mutate();
          return { ok: false, message: "The studio's answer got cut off — check the thread." };
        }
        const { turn, queued } = parsed;
        patchDetail((cur) => ({ ...cur, turns: [...cur.turns, turn] }));
        if (!queued && turn.status === "ready" && turn.imagesRequested > 0) {
          runTurnImages(turn);
        }
        return { ok: true, queued };
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof ApiError && err.message
              ? err.message
              : "Couldn't reach the studio — your message wasn't sent.",
        };
      } finally {
        abortsRef.current.delete(controller);
        setSendingText(null);
        setSendingRef(null);
        setStreamingReply(null);
        setActivity(null);
      }
    },
    [sessionRef, mutate, patchDetail, runTurnImages],
  );

  const retryTurnImages = useCallback(
    (turnId: string) => {
      const turn = data?.turns.find((t) => t.id === turnId);
      if (turn) runTurnImages(turn);
    },
    [data, runTurnImages],
  );

  // ST-F2: resume a stranded turn's image loop once per mount (the LLM half
  // was paid for; the images were never even requested). Tracked per turn id
  // so a revalidate mid-loop cannot fire it twice.
  const resumedRef = useRef(new Set<string>());
  useEffect(() => {
    const now = Date.now();
    for (const t of data?.turns ?? []) {
      if (resumedRef.current.has(t.id) || !isStrandedTurn(t, now)) continue;
      resumedRef.current.add(t.id);
      runTurnImages(t);
    }
  }, [data, runTurnImages]);

  return {
    session: data?.session ?? args.fallback.session,
    turns: data?.turns ?? args.fallback.turns,
    sendingText,
    sendingRef,
    streamingReply,
    sendTurn,
    pendingByTurn,
    retryTurnImages,
    refresh: () => mutate(),
    loadError: !data && Boolean(error),
  };
}
