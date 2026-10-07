"use client";

// The image-generation engine, shared by the studio and the chat's image mode.
//
// It is the POST loop plus everything that has to be true around it: the
// per-user rate brake (a 429 inside the minute window WAITS and resumes rather
// than failing), the 402/422/other → notice mapping, the in-flight tile count,
// the wallet read that both surfaces gate on, and the rule-12 teardown that
// aborts every request when the host unmounts. Duplicating that per surface is
// how one of them quietly loses the retry or the abort — so there is one copy.
//
// Requests are tagged: the studio uses one anonymous bucket, the chat tags each
// result card so its own skeleton tiles resolve independently of a sibling card.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiSend, ApiError } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { beginImageGeneration, endImageGeneration } from "@/lib/images/generation-activity";
import { BILLING_BALANCE_API, IMAGES_API, imageTaskApi } from "@/lib/api-urls";
import {
  BalanceResponseSchema,
  GenerateImageResponseSchema,
  ImageTaskResponseSchema,
  RateLimitedBodySchema,
  type GenerateImageResponse,
  type PublicImageModel,
} from "@/lib/validators";

/** Exactly one subject per generation (§10.2) — the API refuses anything else. */
/** The generation's subject, by humane SHORT ref (§10 A2). */
export type ImageSubject = { characterRef: string } | { personaRef: string };
/** Chat image mode: where the result card sits — persisted on the row so a
 *  reload rebuilds the card (`GeneratedImageView.anchor`). */
export type ImageAnchor = { chatRef: string; afterIndex: number };

/** The money/safety notices. Generation is not a phase but a COUNT: Generate
 *  stays live during a run and every extra press queues more requests. */
export type ImageNotice = "idle" | "failed" | "refused" | "insufficient";

/** Poll cadence for a durable render task (the server-side sweeper ticks every
 *  5 s; the job itself usually lands within a minute). */
const TASK_POLL_MS = 3_000;

/** Poll a 202 task until it resolves. Delivered → the image, in the SAME shape
 *  the POST returns (hash + classifier stamps ride on the task read, audit
 *  CH-L5); failed/expired → null with the server's message applied by the
 *  caller; aborted → null. */
async function awaitImageTask(taskId: string, signal: AbortSignal): Promise<GenerateImageResponse | null> {
  for (;;) {
    // The listener is REMOVED on the normal path, not just `once`-fired: this
    // loop runs until the sweeper resolves the task (up to the render-task
    // retention window at a 3 s cadence), and a listener left behind per tick
    // piles hundreds onto one controller that a whole batch shares.
    await new Promise<void>((res) => {
      const t = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        res();
      }, TASK_POLL_MS);
      function onAbort() {
        clearTimeout(t);
        res();
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
    if (signal.aborted) return null;
    const task = await apiGet(imageTaskApi(taskId), ImageTaskResponseSchema, { signal });
    if (task.status === "pending") continue;
    return task.status === "delivered" ? task.image : null;
  }
}

/** A queued generation that trips the rate brake waits out the server's
 *  Retry-After and resumes. Only up to this ceiling: a minute-window 429 is a
 *  short wait, a day-window one (hours) surfaces as the failure it is. */
const RETRY_MAX_SEC = 120;

/** The anonymous bucket for callers that don't tag (the studio). */
const DEFAULT_TAG = "";

export interface ImageGeneration {
  /** Queue `count` sibling generations, each with its own tile and abort. */
  generate: (
    prompt: string,
    model: PublicImageModel,
    count: number,
    tag?: string,
    anchor?: ImageAnchor,
  ) => void;
  /** In-flight generations per tag — one skeleton tile each. */
  pending: Readonly<Record<string, number>>;
  pendingTotal: number;
  notice: ImageNotice;
  setNotice: (n: ImageNotice) => void;
  /** The sanitized failure/refusal text behind `failed` / `refused`. */
  message: string;
  /** Null while unknown — an unknown balance must never disable Generate
   *  (rule 13); the server re-checks and answers 402. */
  availableMicro: number | null;
}

export function useImageGeneration(
  subject: ImageSubject,
  /** Awaited before the generation's skeleton tile is released, so a tile never
   *  vanishes before the image it becomes is on screen. */
  onDelivered?: (image: GenerateImageResponse, tag: string) => void | Promise<void>,
  /**
   * The other half of `onDelivered`: this generation is never arriving. The
   * caller needs it PER TAG, because the shared `notice` below lives wherever
   * the caller renders it — and the chat renders it in a bar the user can
   * close, so a batch that lost an image would otherwise just quietly have
   * fewer tiles (rule 13: a failed load is its own state, not the empty one).
   */
  onFailed?: (tag: string, message: string) => void,
): ImageGeneration {
  const [pending, setPending] = useState<Readonly<Record<string, number>>>({});
  const [notice, setNotice] = useState<ImageNotice>("idle");
  const [message, setMessage] = useState("");

  const { data: balance, mutate: refreshBalance } = useApiQuery(
    BILLING_BALANCE_API,
    BalanceResponseSchema,
    { revalidateOnFocus: false },
  );

  // Latest callback without making it a `generate` dependency (a caller that
  // re-creates its handler each render would otherwise churn the whole engine).
  const deliveredRef = useRef(onDelivered);
  const failedRef = useRef(onFailed);
  useEffect(() => {
    deliveredRef.current = onDelivered;
    failedRef.current = onFailed;
  });

  const bump = useCallback((tag: string, delta: number) => {
    setPending((p) => {
      const next = (p[tag] ?? 0) + delta;
      if (next > 0) return { ...p, [tag]: next };
      const rest = { ...p };
      delete rest[tag];
      return rest;
    });
  }, []);

  // Rule 12: no request outlives the component. Several can be in flight at
  // once, so the unmount teardown aborts the whole set.
  const abortsRef = useRef(new Set<AbortController>());
  useEffect(() => {
    const aborts = abortsRef.current;
    return () => aborts.forEach((c) => c.abort());
  }, []);

  const generateOne = useCallback(
    async (promptText: string, model: PublicImageModel, tag: string, anchor?: ImageAnchor) => {
      bump(tag, 1);
      // The sidebar's live spinner is a sibling of every surface that can
      // generate, so "a batch is running" is announced globally, not threaded
      // through props (lib/images/generation-activity.ts).
      beginImageGeneration();
      const controller = new AbortController();
      abortsRef.current.add(controller);
      try {
        for (;;) {
          try {
            const res = await apiSend(
              "POST",
              IMAGES_API,
              { modelId: model.id, subject, prompt: promptText, ...(anchor ? { anchor } : {}) },
              GenerateImageResponseSchema,
              { signal: controller.signal },
            );
            // 202: the provider job outlived the request (novita-outage §6.2).
            // The hold is kept server-side; poll the task until it resolves.
            // The tile stays up the whole time — nothing was lost, only late.
            const image = "pending" in res ? await awaitImageTask(res.taskId, controller.signal) : res;
            if (!image) {
              if (controller.signal.aborted) return;
              const late = "The image model took too long to answer. Try again in a moment.";
              setMessage(late);
              setNotice("failed");
              failedRef.current?.(tag, late);
              break;
            }
            await deliveredRef.current?.(image, tag);
            break;
          } catch (err) {
            if (controller.signal.aborted) return; // unmounted — nothing to render into
            // 429 = the per-user rate brake; 503 busy = the GLOBAL concurrency
            // cap (§3.1). Both carry retryAfterSec and both mean "a short wait,
            // then go again" — the tile stays, nothing was charged.
            if (err instanceof ApiError && (err.status === 429 || err.status === 503)) {
              const retry = RateLimitedBodySchema.safeParse(err.body);
              if (retry.success && retry.data.retryAfterSec <= RETRY_MAX_SEC) {
                // Rate-braked, not failed: keep the tile, wait out the window,
                // go again. The sleep aborts with the component (rule 12).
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
                continue;
              }
            }
            if (err instanceof ApiError && err.status === 402) {
              setNotice("insufficient");
              failedRef.current?.(tag, "You ran out of credit before this one.");
            } else if (err instanceof ApiError && err.status === 422) {
              // Screen refusal: prompt kept, calm copy, nothing charged.
              setMessage(err.message);
              setNotice("refused");
              failedRef.current?.(tag, err.message);
            } else {
              const text =
                err instanceof Error && err.message
                  ? err.message
                  : "Something went wrong on our side.";
              setMessage(text);
              setNotice("failed");
              failedRef.current?.(tag, text);
            }
            break;
          }
        }
      } finally {
        abortsRef.current.delete(controller);
        endImageGeneration();
        if (!controller.signal.aborted) {
          bump(tag, -1);
          // Every outcome moves the balance or proves it didn't: refetch either
          // way, so the refund the copy promises is visible rather than asserted.
          void refreshBalance();
        }
      }
    },
    [subject, bump, refreshBalance],
  );

  const generate = useCallback(
    (promptText: string, model: PublicImageModel, count: number, tag = DEFAULT_TAG, anchor?: ImageAnchor) => {
      const text = promptText.trim();
      if (!text) return;
      // Deliberately NOT gated on an in-flight request: pressing again queues
      // more (prompt + model captured here, so editing meanwhile never changes
      // what was paid for).
      setNotice("idle");
      setMessage("");
      for (let i = 0; i < count; i++) void generateOne(text, model, tag, anchor);
    },
    [generateOne],
  );

  return {
    generate,
    pending,
    pendingTotal: Object.values(pending).reduce((a, b) => a + b, 0),
    notice,
    setNotice,
    message,
    availableMicro: balance?.availableMicro ?? null,
  };
}
