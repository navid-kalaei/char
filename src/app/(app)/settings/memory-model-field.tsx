"use client";

// The optional "memory extraction model" override control (Concern 3, decision
// (a)+(b) in docs/archive/memory/memory-extraction-improvements.md). A cost lever for
// BYOK users: extraction defaults to their chat model (zero-config, guaranteed
// NSFW-permissive), and this lets them point it at a cheaper JSON-capable model
// on their OWN provider. Leaving it unset ("") = use the chat model — the server
// resolves memoryModel → summaryModel → connection.model (entity-extraction.ts),
// and a picked model that refuses is caught by the refusal→turn-model router, so
// this only ever degrades cost, never correctness.
//
// Kept as its own focused component (not inlined into SettingsForm) because it
// owns a client fetch — the same GET /api/connection/models source that powers
// the chat model picker — while the form stays a plain controlled orchestrator.

import { useMemo } from "react";
import { useApiQuery } from "@/lib/hooks/use-api-query";
import { ModelsResponseSchema } from "@/lib/validators";
import { ModelSelect, type ModelOption } from "@/components/ui/model-select";
import { Button } from "@/components/ui/button";
import { connectionModelsApi } from "@/lib/api-urls";

export function MemoryModelField({
  value,
  source,
  onChange,
}: {
  value: string;
  /** The active connection source whose models to list (e.g. "openrouter"). */
  source: string;
  onChange: (id: string) => void;
}) {
  // List the active source's models — the same endpoint the model picker uses.
  // It never probes a keyless BYOK provider (returns curated suggestions or an
  // empty list instead), so the error/empty path below is a real, reachable state.
  const { data, error, isLoading } = useApiQuery(
    connectionModelsApi(source),
    ModelsResponseSchema,
    { revalidateOnFocus: false }
  );

  const options = useMemo<ModelOption[]>(() => {
    const opts = (data?.models ?? []).map((m) => ({ id: m.id, name: m.name }));
    // Keep the currently-saved override selectable even when the live list
    // doesn't include it (a model configured elsewhere, or a source we can't
    // enumerate) — so opening the control never silently drops the saved value.
    if (value && !opts.some((o) => o.id === value)) opts.unshift({ id: value, name: undefined });
    return opts;
  }, [data, value]);

  const noModels = !isLoading && options.length === 0;

  return (
    <div className="space-y-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <ModelSelect
            value={value}
            options={options}
            onChange={onChange}
            disabled={isLoading || noModels}
            placeholder={isLoading ? "Loading models…" : "Use chat model (default)"}
          />
        </div>
        {value ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onChange("")}
          >
            Use chat model
          </Button>
        ) : null}
      </div>
      {error ? (
        <p className="text-xs text-muted-foreground">
          Couldn’t load models for “{source}”. Extraction will use your chat model
          until a model is picked.
        </p>
      ) : noModels ? (
        <p className="text-xs text-muted-foreground">
          No models to list for “{source}”. Add a key on the Connection page to
          pick a cheaper extractor, or leave this on your chat model.
        </p>
      ) : null}
    </div>
  );
}
