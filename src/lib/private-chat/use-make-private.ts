"use client";

// "Make private" in the browser: wires the real WebCrypto, key session and
// network into `runMakePrivate` (make-private.ts holds the sequencing and the
// failure rules) and exposes it as React state for the dialog.
//
// A lock is reported as a failure with `code: "locked"` — the dialog shows the
// unlock prompt (`PrivateUnlockDialog`) and calls `retry()` once unlocked.
// Plaintext of the original lives in the run (a ref) from `encrypting` until
// the run ends or the component unmounts.

import { useEffect, useRef, useState } from "react";
import { apiGet, apiSend } from "@/lib/api-client";
import { chatMakePrivateApi } from "@/lib/api-urls";
import { createChatKey, openText, sealText } from "@/lib/private-chat/crypto";
import { dekFor, getKeyStatus, getMasterKey, LockedError, usePrivateKeys } from "@/lib/private-chat/key-session";
import { uuid } from "@/lib/utils";
import {
  discardCopy,
  MakePrivatePreflightSchema,
  newMakePrivateRun,
  runMakePrivate,
  type MakePrivateDeps,
  type MakePrivateFailure,
  type MakePrivatePreflight,
  type MakePrivateRun,
  type MakePrivateStep,
} from "@/lib/private-chat/make-private";

export type { MakePrivateFailure, MakePrivateStep } from "@/lib/private-chat/make-private";

export type MakePrivatePreflightState =
  | { status: "loading" }
  | { status: "failed" }
  | ({ status: "ready" } & MakePrivatePreflight);

type Outcome = { ok: true; privateChatRef: string } | { ok: false };

/** Between these, closing the tab leaves a half-made copy (or an unfinished
 *  removal) — the browser asks first. */
const UNSAFE_STEPS: ReadonlySet<MakePrivateStep> = new Set(["saving", "verifying", "removing"]);

export function useMakePrivate({ chatRef, characterRef }: { chatRef: string; characterRef: string }): {
  preflight: MakePrivatePreflightState;
  step: MakePrivateStep;
  progress: { done: number; total: number } | null;
  failure: MakePrivateFailure | null;
  start(opts: { deleteImages: boolean }): Promise<Outcome>;
  retry(): Promise<Outcome>;
  /** Explicit abandon: deletes the half-made private COPY (never the
   *  original). Resolves whether a copy was deleted; rejects if it failed. */
  cancel(): Promise<boolean>;
  reloadPreflight(): void;
} {
  const [preflightKey, setPreflightKey] = useState(0);
  // Keyed by what it was loaded for: a new chat or a reload reads "loading"
  // until its own answer lands (no reset inside the effect).
  const loadKey = `${chatRef}|${preflightKey}`;
  const [loaded, setLoaded] = useState<{ key: string; state: MakePrivatePreflightState } | null>(null);
  const preflight: MakePrivatePreflightState = loaded?.key === loadKey ? loaded.state : { status: "loading" };
  const [step, setStep] = useState<MakePrivateStep>("idle");
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [failure, setFailure] = useState<MakePrivateFailure | null>(null);
  // Subscribing hydrates the key session (a page without the room may not).
  usePrivateKeys();
  const run = useRef<MakePrivateRun | null>(null);
  /** The run in flight and its controller (aborted by cancel or unmount). */
  const inflight = useRef<{ ctrl: AbortController; done: Promise<Outcome> } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      inflight.current?.ctrl.abort();
    };
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    apiGet(chatMakePrivateApi(chatRef), MakePrivatePreflightSchema, { cache: "no-store", signal: ctrl.signal }).then(
      (p) => setLoaded({ key: loadKey, state: { status: "ready", ...p } }),
      () => {
        if (!ctrl.signal.aborted) setLoaded({ key: loadKey, state: { status: "failed" } });
      },
    );
    return () => ctrl.abort();
  }, [chatRef, loadKey]);

  useEffect(() => {
    if (!UNSAFE_STEPS.has(step) || failure) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [step, failure]);

  function deps(signal: AbortSignal): MakePrivateDeps {
    return {
      get: (url) => apiGet(url, undefined, { cache: "no-store", signal }),
      send: (method, url, body) => apiSend(method, url, body, undefined, { signal }),
      newId: () => uuid(),
      isUnlocked: () => getKeyStatus() === "unlocked",
      newWrappedDek: async () => {
        const masterKey = getMasterKey();
        if (!masterKey) throw new LockedError();
        return (await createChatKey(masterKey)).wrappedDek;
      },
      keysFor: async (ref, wrappedDek) => {
        const dek = await dekFor(ref, wrappedDek);
        return { seal: (b, t) => sealText(dek, b, t), open: (b, e) => openText(dek, b, e) };
      },
      onStep: setStep,
      onProgress: setProgress,
      signal,
    };
  }

  async function execute(current: MakePrivateRun, signal: AbortSignal): Promise<Outcome> {
    setFailure(null);
    const result = await runMakePrivate(deps(signal), current);
    if (signal.aborted) return { ok: false };
    if (!result.ok) {
      setFailure(result.failure);
      return { ok: false };
    }
    setStep("done");
    run.current = null;
    return { ok: true, privateChatRef: result.privateChatRef };
  }

  function go(): Promise<Outcome> {
    const current = run.current;
    if (!current || inflight.current || !mounted.current) return Promise.resolve({ ok: false });
    const ctrl = new AbortController();
    const done = execute(current, ctrl.signal).finally(() => {
      inflight.current = null;
    });
    inflight.current = { ctrl, done };
    return done;
  }

  return {
    preflight,
    step,
    progress,
    failure,
    start({ deleteImages }) {
      if (inflight.current) return Promise.resolve({ ok: false });
      run.current = newMakePrivateRun({ originalRef: chatRef, characterRef, deleteImages });
      setProgress(null);
      return go();
    },
    retry: go,
    async cancel() {
      const current = run.current;
      if (!current) return false;
      // Stop a run in flight first (between requests), then clean up after it.
      const live = inflight.current;
      if (live) {
        live.ctrl.abort();
        await live.done;
      }
      const deleted = await discardCopy(deps(new AbortController().signal), current);
      run.current = null;
      setStep("idle");
      setProgress(null);
      setFailure(null);
      return deleted;
    },
    reloadPreflight: () => setPreflightKey((k) => k + 1),
  };
}
