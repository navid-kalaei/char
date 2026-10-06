"use client";

// Prompt playground — test the EDITOR'S current template+model against sample
// variables before saving: the server validates the variables with the task's
// zod schema, calls the model on the dedicated TEST credential (platform-paid,
// marked as test cost in analytics), judges the output with the task's output
// contract, and records the run as the activation gate's evidence. Comparing
// models = one request per selected model, in parallel; each card shows
// pass/fail + output + cost/latency/provider.

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiGet, apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { adminPromptRunsApi, adminPromptTestApi, ADMIN_PROMPT_IMAGES_API } from "@/lib/api-urls";
import {
  PlaygroundImagesResponseSchema,
  PlaygroundTestResponseSchema,
  type PlaygroundImageRow,
  type PlaygroundTestResult,
} from "@/lib/validators";
import { PLAYGROUND_SAMPLES } from "@/lib/prompts/playground-samples";
import type { LlmTask } from "@/lib/prompts/tasks";
import type { ModelChoice, PromptRun } from "@/lib/prompts/admin-prompts";

type RunState =
  | { status: "running" }
  | { status: "done"; result: PlaygroundTestResult }
  | { status: "error"; message: string };

function formatCost(micro: number | null): string {
  if (micro == null) return "—";
  return `$${(micro / MICRO_PER_USD).toFixed(4)}`;
}

/** File → bare base64 (no data: prefix) for the JSON upload field. */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Could not read the file."));
    reader.readAsDataURL(file);
  });
}

export function PlaygroundPanel({
  task,
  template,
  model,
  models,
  variables,
}: {
  task: LlmTask;
  /** The editor's CURRENT draft template — tests run against exactly this text. */
  template: string;
  /** The editor's current primary model pick. */
  model: string;
  models: ModelChoice[];
  variables: { key: string; optional: boolean }[];
}) {
  const [vars, setVars] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const v of variables) init[v.key] = "";
    return init;
  });
  const [compare, setCompare] = useState<string[]>([]);
  const [results, setResults] = useState<Record<string, RunState>>({});
  const [image, setImage] = useState<{ ref?: string; base64?: string; label: string } | null>(null);

  const isScreen = task === "image_screen" || task === "publish_screen";
  const modelsToRun = [model, ...compare.filter((m) => m !== model)];
  const running = Object.values(results).some((r) => r.status === "running");
  const anyPassed = Object.values(results).some((r) => r.status === "done" && r.result.passed);

  const loadSample = () => setVars({ ...PLAYGROUND_SAMPLES[task] });

  const run = () => {
    setResults(Object.fromEntries(modelsToRun.map((m) => [m, { status: "running" as const }])));
    for (const m of modelsToRun) {
      void apiSend(
        "POST",
        adminPromptTestApi(task),
        {
          template,
          model: m,
          variables: vars,
          ...(image ? { image: { ref: image.ref, base64: image.base64 } } : {}),
        },
        PlaygroundTestResponseSchema,
      )
        .then((d) => setResults((r) => ({ ...r, [m]: { status: "done", result: d.result } })))
        .catch((err: unknown) =>
          setResults((r) => ({
            ...r,
            [m]: { status: "error", message: err instanceof Error ? err.message : "Test failed" },
          })),
        );
    }
  };

  return (
    <div className="space-y-3 rounded-md border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Playground</h3>
        <span className="text-xs text-muted-foreground">
          Runs on the dedicated test key — a version needs one passing test of its exact
          template + model before it can be activated.
        </span>
      </div>

      {/* Variables — hand-editable; prefill from the canned sample or a real run. */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs text-muted-foreground">Test variables</Label>
          <Button size="sm" variant="ghost" onClick={loadSample}>
            Load sample
          </Button>
          <ReplayPicker task={task} onPick={(v) => setVars(mergeVars(variables, v))} />
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {variables.map((v) => (
            <div key={v.key} className="space-y-0.5">
              <Label className="font-mono text-[11px] text-muted-foreground">
                {`{{${v.key}}}`}
                {v.optional ? "" : " *"}
              </Label>
              <Textarea
                rows={2}
                className="sm:text-xs"
                value={vars[v.key] ?? ""}
                onChange={(e) => setVars((s) => ({ ...s, [v.key]: e.target.value }))}
              />
            </div>
          ))}
        </div>
      </div>

      {/* Multimodal input for the screens (required for image_screen). */}
      {isScreen && (
        <ImageInput required={task === "image_screen"} image={image} onChange={setImage} />
      )}

      {/* Model comparison — the editor's pick always runs; add others beside it. */}
      {models.length > 1 && (
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Compare against</Label>
          <div className="flex flex-wrap gap-2">
            {models
              .filter((m) => m.id !== model)
              .map((m) => (
                <label key={m.id} className="flex cursor-pointer items-center gap-1 text-xs">
                  <input
                    type="checkbox"
                    checked={compare.includes(m.id)}
                    onChange={(e) =>
                      setCompare((c) => (e.target.checked ? [...c, m.id] : c.filter((x) => x !== m.id)))
                    }
                  />
                  {m.id}
                </label>
              ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={running || !template.trim() || !model || (task === "image_screen" && !image)}
          onClick={run}
        >
          {running
            ? "Testing…"
            : modelsToRun.length > 1
              ? `Test on ${modelsToRun.length} models`
              : `Test on ${model}`}
        </Button>
        {anyPassed && (
          <span className="text-xs text-success">
            ✓ passing test recorded — save this version and it can be activated.
          </span>
        )}
      </div>

      {/* One card per model — side-by-side comparison. */}
      {Object.keys(results).length > 0 && (
        <div className="grid gap-2 lg:grid-cols-2">
          {modelsToRun.map((m) => {
            const r = results[m];
            if (!r) return null;
            return <ResultCard key={m} model={m} state={r} />;
          })}
        </div>
      )}
    </div>
  );
}

/** Keep only DECLARED keys from a replayed run's variables, stringified — a run
 *  recorded under an older schema must not smuggle unknown keys into the form. */
function mergeVars(
  declared: { key: string }[],
  replayed: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { key } of declared) {
    const v = replayed[key];
    out[key] = typeof v === "string" ? v : v == null ? "" : String(v);
  }
  return out;
}

/** "From a real run…" — fetches the R15-gated runs reveal (server-logged) and
 *  offers the ones that recorded variables (rows predating the column can't replay). */
function ReplayPicker({
  task,
  onPick,
}: {
  task: string;
  onPick: (vars: Record<string, unknown>) => void;
}) {
  const [runs, setRuns] = useState<PromptRun[] | null>(null);
  const [open, setOpen] = useState(false);
  const load = useAsyncAction(async () => {
    const d = await apiGet<{ runs: PromptRun[] }>(adminPromptRunsApi(task));
    setRuns(d.runs.filter((r) => r.variables != null));
    setOpen(true);
  });

  if (!open) {
    return (
      <>
        <Button size="sm" variant="ghost" disabled={load.busy} onClick={() => load.run()}>
          {load.busy ? "Loading…" : "From a real run…"}
        </Button>
        {load.error && <span className="text-xs text-destructive">✗ {load.error}</span>}
      </>
    );
  }
  return (
    <div className="w-full space-y-1 rounded-md border bg-muted/20 p-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">
          {runs?.length ? "Pick a run to replay its inputs (reveal is audit-logged):" : "No replayable runs — older runs predate variable recording."}
        </span>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          ✕
        </Button>
      </div>
      <ul className="max-h-40 space-y-1 overflow-auto">
        {(runs ?? []).map((r) => (
          <li key={r.id}>
            <button
              type="button"
              className="w-full truncate rounded px-2 py-1 text-left text-xs hover:bg-muted"
              onClick={() => {
                if (r.variables) onPick(r.variables);
                setOpen(false);
              }}
            >
              v{r.version ?? "?"} · {r.model} · {Object.values(r.variables ?? {}).map(String).join(" · ").slice(0, 120)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Image source for the screen tasks: pick a recent generated image (fetched on
 *  demand — the listing is a logged raw-content reveal) or upload a file. */
function ImageInput({
  required,
  image,
  onChange,
}: {
  required: boolean;
  image: { ref?: string; base64?: string; label: string } | null;
  onChange: (v: { ref?: string; base64?: string; label: string } | null) => void;
}) {
  const [rows, setRows] = useState<PlaygroundImageRow[] | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const load = useAsyncAction(async () => {
    const d = await apiGet(ADMIN_PROMPT_IMAGES_API, PlaygroundImagesResponseSchema);
    setRows(d.images);
  });

  return (
    <div className="space-y-1">
      <Label className="text-xs text-muted-foreground">
        Test image{required ? " * (image_screen judges an image)" : " (optional — judged with the text)"}
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        {image ? (
          <>
            <StatusBadge variant="info" size="xs">
              {image.label}
            </StatusBadge>
            <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
              Clear
            </Button>
          </>
        ) : (
          <>
            {rows === null && (
              <Button size="sm" variant="outline" disabled={load.busy} onClick={() => load.run()}>
                {load.busy ? "Loading…" : "Pick a recent image…"}
              </Button>
            )}
            <label className="cursor-pointer text-xs underline">
              upload
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  setUploadError(null);
                  fileToBase64(f)
                    .then((base64) => onChange({ base64, label: f.name }))
                    .catch((err: unknown) =>
                      setUploadError(err instanceof Error ? err.message : "Upload failed"),
                    );
                }}
              />
            </label>
          </>
        )}
      </div>
      {load.error && <p className="text-xs text-destructive">✗ {load.error}</p>}
      {uploadError && <p className="text-xs text-destructive">✗ {uploadError}</p>}
      {!image && rows && (
        <div className="grid max-h-48 grid-cols-4 gap-2 overflow-auto sm:grid-cols-6">
          {rows.length === 0 && (
            <p className="col-span-full text-xs text-muted-foreground">No generated images yet — upload one instead.</p>
          )}
          {rows.map((r) => (
            <button
              key={r.ref}
              type="button"
              className="space-y-1 rounded border p-1 text-left hover:bg-muted"
              title={r.prompt}
              onClick={() => onChange({ ref: r.ref, label: r.ref })}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- tiny admin-only thumbnails of our own /img contract; next/image gains nothing here */}
              <img src={r.previewUrl} alt={r.prompt.slice(0, 60)} className="aspect-square w-full rounded object-cover" />
              <span className="block truncate text-[10px] text-muted-foreground">{r.prompt}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ResultCard({ model, state }: { model: string; state: RunState }) {
  return (
    <div className="space-y-1 rounded-lg border p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{model}</span>
        {state.status === "running" && <span className="text-muted-foreground">running…</span>}
        {state.status === "done" && (
          <StatusBadge variant={state.result.passed ? "active" : "error"} size="xs">
            {state.result.passed ? "✓ passed" : "✗ failed"}
          </StatusBadge>
        )}
        {state.status === "done" && (
          <span className="ml-auto text-muted-foreground">
            {formatCost(state.result.costMicro)}
            {state.result.durationMs != null && ` · ${state.result.durationMs}ms`}
            {" · "}
            {state.result.provider} → {state.result.servedModel}
            {state.result.promptTokens != null &&
              ` · ${state.result.promptTokens}/${state.result.completionTokens ?? 0} tok`}
          </span>
        )}
      </div>
      {state.status === "error" && <p className="text-destructive">✗ {state.message}</p>}
      {state.status === "done" && (
        <>
          {state.result.issues.length > 0 && (
            <ul className="list-inside list-disc text-destructive">
              {state.result.issues.map((i, n) => (
                <li key={n}>{i}</li>
              ))}
            </ul>
          )}
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2">
            {state.result.output ?? "(no output)"}
          </pre>
        </>
      )}
    </div>
  );
}
