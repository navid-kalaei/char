"use client";

import { useEffect, useState } from "react";
import { apiSend, ApiError } from "@/lib/api-client";
import { ConnectionTestResponseSchema } from "@/lib/validators";
import type { ProviderDef } from "@/lib/providers";
import type { ConnectionSettings } from "@/lib/settings";
import type { KeyState, ModelInfo, TestState } from "@/lib/connection-types";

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

  // Auto-load the live model list on page load and whenever the provider
  // changes, so the dropdown is populated without a manual "Test" click. Only
  // for sources that enumerate models (free /status call) and that have usable
  // credentials — never auto-probe non-listing sources (that costs tokens).
  useEffect(() => {
    if (!provider.listsModels) return;
    const ready =
      hasSavedKey ||
      provider.id === "pollinations" ||
      (provider.id === "custom" && form.customUrl.trim().length > 0);
    if (!ready) return;

    let cancelled = false;
    // The load (including its loading-flag flip) runs inside an async boundary so
    // it isn't a synchronous setState in the effect body.
    void (async () => {
      setLoadingModels(true);
      try {
        const data = await apiSend(
          "POST",
          "/api/connection/test",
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
    // Re-fetch on provider switch or once a key becomes available. Intentionally
    // not depending on the whole form to avoid refetching on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider.id, hasSavedKey]);

  async function runTest() {
    setTest({ kind: "testing" });
    clearSaved();
    try {
      const data = await apiSend(
        "POST",
        "/api/connection/test",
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
      if (found.length > 0 && !found.some((m) => m.id === form.model)) {
        setModel(found[0].id);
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
