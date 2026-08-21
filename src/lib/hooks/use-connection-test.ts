"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { apiSend, ApiError } from "@/lib/api-client";
import { ConnectionTestResponseSchema } from "@/lib/validators";
import type { ProviderDef } from "@/lib/connection/providers";
import type { ConnectionSettings } from "@/lib/settings/settings";
import type { KeyState, ModelInfo, TestState } from "@/lib/connection/connection-types";
import { CONNECTION_TEST_API } from "@/lib/api-urls";

function maskKey(value: string): string {
  if (value.length <= 10) return "*".repeat(10);
  return "*".repeat(7) + value.slice(-3);
}

/**
 * The BYOK connection-test / probe flow plus the auto-load of the live model
 * list. Both hit POST /api/connection/test (200 even on a logical `ok:false`;
 * 4xx/5xx carry an `{ error }` body that api-client surfaces as ApiError). The
 * caller owns form/apiKey/savedKeys; this hook owns the probe result + the
 * fetched model list, and calls back to reflect a just-saved key and to
 * auto-select a model when the saved one isn't in a fresh list.
 */
export function useConnectionTest({
  form,
  apiKey,
  provider,
  hasSavedKey,
  setApiKey,
  setSavedKeys,
  setModel,
  clearSaved,
}: {
  form: ConnectionSettings;
  apiKey: string;
  provider: ProviderDef;
  hasSavedKey: boolean;
  setApiKey: (v: string) => void;
  setSavedKeys: (fn: (prev: KeyState) => KeyState) => void;
  setModel: (id: string) => void;
  clearSaved: () => void;
}) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [test, setTest] = useState<TestState>({ kind: "idle" });

  // The actual load, reading the *latest* form at trigger time. Kept out of the
  // effect's reactive surface (via useEffectEvent) so typing in the form never
  // re-fetches — only a provider switch / key becoming available does. Returns
  // the cancel cleanup the effect hands back.
  const loadModels = useEffectEvent(() => {
    // `custom` can't list until it has a base URL; the effect already gated on
    // credentials for the other listing sources.
    if (provider.id === "custom" && form.customUrl.trim().length === 0) return;

    let cancelled = false;
    // The load (including its loading-flag flip) runs inside an async boundary so
    // it isn't a synchronous setState in the effect body.
    void (async () => {
      setLoadingModels(true);
      try {
        const data = await apiSend(
          "POST",
          CONNECTION_TEST_API,
          form,
          ConnectionTestResponseSchema,
        );
        if (!cancelled && data.ok && Array.isArray(data.models)) {
          setModels(data.models);
        }
      } catch {
        /* surfaced via the manual Test button, not the silent auto-load */
      } finally {
        if (!cancelled) setLoadingModels(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // Auto-load the live model list on page load and whenever the provider
  // changes, so the dropdown is populated without a manual "Test" click. Only
  // for sources that enumerate models (free /status call) and that have usable
  // credentials — never auto-probe non-listing sources (that costs tokens).
  useEffect(() => {
    if (!provider.listsModels) return;
    const ready =
      hasSavedKey || provider.id === "pollinations" || provider.id === "custom";
    if (!ready) return;
    return loadModels();
  }, [provider.id, hasSavedKey, provider.listsModels]);

  async function runTest() {
    setTest({ kind: "testing" });
    clearSaved();
    try {
      const data = await apiSend(
        "POST",
        CONNECTION_TEST_API,
        { ...form, apiKey: apiKey.trim() || undefined },
        ConnectionTestResponseSchema,
      );
      if (!data.ok) {
        setTest({ kind: "error", message: data.error ?? "Connection failed", detail: data.detail });
        return;
      }
      const found = data.models ?? [];
      setModels(found);
      // If the saved model isn't in a freshly-fetched list, pick the first.
      const first = found[0];
      if (first && !found.some((m) => m.id === form.model)) {
        setModel(first.id);
      }
      setTest({ kind: "ok", count: found.length, listed: Boolean(data.listed) });
      // The key was just written server-side — reflect that and clear the input.
      if (apiKey.trim()) {
        setSavedKeys((prev) => ({
          ...prev,
          [provider.secretKey]: [
            { id: "new", value: maskKey(apiKey.trim()), label: `${provider.label} (Char)`, active: true },
          ],
        }));
        setApiKey("");
      }
    } catch (err) {
      // An ApiError (4xx/5xx) carries the server's message; anything else is
      // browser plumbing ("Failed to fetch") — not actionable.
      setTest({
        kind: "error",
        message:
          err instanceof ApiError
            ? err.message
            : "Couldn't reach the server — check your internet connection and try again.",
      });
    }
  }

  return { models, setModels, loadingModels, test, setTest, runTest };
}
