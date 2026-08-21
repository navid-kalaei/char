"use client";

// The model picker's data layer: which sources to enumerate (Char's managed
// catalog + the active source + every provider the user has a stored key for +
// every saved profile's source), and the per-source model fetches. Lifted out of
// ModelPickerDialog so the component is left with rendering + selection.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { PROVIDERS, MANAGED_SOURCE } from "@/lib/connection/providers";
import { ConnectionKeysSchema, ModelsResponseSchema } from "@/lib/validators";
import type { PickerProfile, SourceState } from "@/components/model-picker-sections";
import { CONNECTION_KEY_API, connectionModelsApi } from "@/lib/api-urls";

export function useModelSources(
  open: boolean,
  activeSource: string,
  profiles: PickerProfile[],
): { bySource: Record<string, SourceState>; anyLoading: boolean } {
  const [bySource, setBySource] = useState<Record<string, SourceState>>({});
  // Latch so the model list loads only once per open (not state — a ref avoids a
  // synchronous setState in the load effect below).
  const loadedOnceRef = useRef(false);

  // The set of providers the user has a stored key for — drives which non-active
  // sources we enumerate. Loaded once per open and cached across re-opens by SWR
  // (keys for all providers coexist server-side, so listing a non-active source
  // reuses its saved key).
  const { data: keyData, error: keyError } = useApiQuery(
    open ? CONNECTION_KEY_API : null,
    ConnectionKeysSchema,
    { revalidateOnFocus: false }
  );
  const configured = useMemo(() => {
    const keys = keyData?.keys ?? {};
    return PROVIDERS.filter(
      (p) => p.secretKey && Array.isArray(keys[p.secretKey]) && (keys[p.secretKey]?.length ?? 0) > 0
    ).map((p) => p.id);
  }, [keyData]);

  // Which sources to enumerate. Fetched per source (progressively, so each
  // section fills in as it resolves).
  const loadModels = useCallback(async () => {
    const sources = Array.from(
      new Set<string>([
        MANAGED_SOURCE,
        activeSource,
        ...configured,
        ...profiles.map((p) => p.source),
      ])
    ).filter(Boolean);

    setBySource(
      Object.fromEntries(sources.map((s) => [s, { models: [], loading: true, error: false }]))
    );

    await Promise.all(
      sources.map(async (source) => {
        try {
          const data = await apiGet(
            connectionModelsApi(source),
            ModelsResponseSchema
          );
          const models = Array.isArray(data.models) ? data.models : [];
          setBySource((prev) => ({ ...prev, [source]: { models, loading: false, error: false } }));
        } catch {
          setBySource((prev) => ({ ...prev, [source]: { models: [], loading: false, error: true } }));
        }
      })
    );
  }, [activeSource, profiles, configured]);

  // Load sources once the key listing has settled (resolved OR failed), so BYOK
  // provider sections aren't dropped by racing ahead of the key list — exactly
  // the sequential order the single combined fetch used to guarantee.
  const keysSettled = keyData !== undefined || keyError !== undefined;
  useEffect(() => {
    if (open && !loadedOnceRef.current && keysSettled) {
      loadedOnceRef.current = true;
      void loadModels();
    }
  }, [open, keysSettled, loadModels]);

  // True while any enumerated source is still resolving — distinguishes a genuine
  // "nothing to show" empty state from a list that just hasn't loaded yet.
  const anyLoading = useMemo(
    () => Object.values(bySource).some((s) => s.loading),
    [bySource]
  );

  return { bySource, anyLoading };
}
