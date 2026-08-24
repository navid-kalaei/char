"use client";

// Flow playground client — pick a flow, edit its inputs (prefilled from the
// canned samples), run: the server executes every stage on the arm's prompt
// version (baseline = active, edited = latest saved) and this view polls the
// run row, rendering per-stage cards side by side with a line diff between the
// arms' outputs. Stochasticity note is fixed UI copy: the model is sampled, so
// only SYSTEMATIC differences are attributable to a prompt edit.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ui/status-badge";
import { apiGet, apiSend } from "@/lib/api-client";
import { useAsyncAction } from "@/lib/hooks/use-async-action";
import { formatRelativeTime } from "@/lib/relative-time";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { lineDiff } from "@/lib/prompts/line-diff";
import { PLAYGROUND_SAMPLES } from "@/lib/prompts/playground-samples";
import { ADMIN_PROMPT_FLOWS_API, adminPromptFlowRunApi } from "@/lib/api-urls";
import {
  FlowRunResponseSchema,
  FlowRunsResponseSchema,
  FlowStartResponseSchema,
  type FlowArm,
  type FlowKind,
  type FlowRunView,
  type FlowStage,
} from "@/lib/validators";

const POLL_MS = 2_500;

const IMAGE_SOURCE_TASKS = [
  "image_prompt_from_character",
  "image_prompt_from_persona",
  "image_prompt_from_scene",
] as const;
type ImageSourceTask = (typeof IMAGE_SOURCE_TASKS)[number];

interface ImageModelChoice {
  id: string;
  name: string;
  hintTag: string;
  costMicroPerImage: number;
}

function formatCost(micro: number | null): string {
  if (micro == null) return "—";
  return `$${(micro / MICRO_PER_USD).toFixed(4)}`;
}

/** Pretty-print JSON outputs before diffing/showing so the diff is per-field. */
function prettify(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function FlowPlaygroundView({
  imageModels,
  initialRuns,
}: {
  imageModels: ImageModelChoice[];
  initialRuns: FlowRunView[];
}) {
  const [flow, setFlow] = useState<FlowKind>("creator_build");
  const [run, setRun] = useState<FlowRunView | null>(null);
  const [runs, setRuns] = useState<FlowRunView[]>(initialRuns);

  // Inputs, prefilled from the canned samples.
  const [idea, setIdea] = useState(PLAYGROUND_SAMPLES.creator_build_blueprint.idea ?? "");
  const [concept, setConcept] = useState(PLAYGROUND_SAMPLES.creator_build_blueprint.concept ?? "");
  const [sourceTask, setSourceTask] = useState<ImageSourceTask>("image_prompt_from_character");
  const [imageVars, setImageVars] = useState<Record<string, string>>({
    ...PLAYGROUND_SAMPLES.image_prompt_from_character,
  });
  const [imageModelId, setImageModelId] = useState(imageModels[0]?.id ?? "");
  const [render, setRender] = useState(true);
  const [name, setName] = useState(PLAYGROUND_SAMPLES.studio_opener.name ?? "");
  const [description, setDescription] = useState(PLAYGROUND_SAMPLES.studio_opener.description ?? "");
  const [tier, setTier] = useState<"standard" | "ultra">("ultra");
  const [messages, setMessages] = useState<string[]>([
    PLAYGROUND_SAMPLES.studio_turn.message ?? "Show her on the lighthouse gallery at dusk.",
    "Make it stormier, waves crashing below.",
  ]);

  const start = useAsyncAction(async () => {
    const inputs =
      flow === "creator_build"
        ? { flow, idea, concept }
        : flow === "image_chain"
          ? { flow, sourceTask, variables: imageVars, imageModelId, render }
          : { flow, messages: messages.filter((m) => m.trim()), name, description, tier };
    const d = await apiSend("POST", ADMIN_PROMPT_FLOWS_API, inputs, FlowStartResponseSchema);
    const first = await apiGet(adminPromptFlowRunApi(d.runId), FlowRunResponseSchema);
    setRun(first.run);
  });

  // Poll the active run until it settles; interval torn down on unmount (rule 12).
  const runId = run?.id ?? null;
  const running = run?.status === "running";
  useEffect(() => {
    if (!runId || !running) return;
    const t = setInterval(() => {
      apiGet(adminPromptFlowRunApi(runId), FlowRunResponseSchema)
        .then((d) => {
          setRun(d.run);
          if (d.run.status !== "running") {
            apiGet(ADMIN_PROMPT_FLOWS_API, FlowRunsResponseSchema)
              .then((l) => setRuns(l.runs))
              .catch(() => {});
          }
        })
        .catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [runId, running]);

  const imageCost = imageModels.find((m) => m.id === imageModelId)?.costMicroPerImage ?? 0;

  return (
    <div className="space-y-8">
      {/* ── Flow picker + inputs ─────────────────────────────────────────── */}
      <section className="space-y-3 rounded-lg border bg-muted/20 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ["creator_build", "Creator build"],
              ["image_chain", "Image chain"],
              ["studio_conversation", "Studio conversation"],
            ] as const
          ).map(([k, label]) => (
            <Button key={k} size="sm" variant={flow === k ? "secondary" : "ghost"} onClick={() => setFlow(k)}>
              {label}
            </Button>
          ))}
          <span className="ml-auto text-xs text-muted-foreground">
            Edit prompts per task in <Link className="underline" href="/admin/prompts">Prompts</Link> — a
            flow runs each task’s latest saved version against its active one.
          </span>
        </div>

        {flow === "creator_build" && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Idea</Label>
              <Input value={idea} onChange={(e) => setIdea(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Concept pitch (optional)</Label>
              <Textarea rows={2} className="text-xs" value={concept} onChange={(e) => setConcept(e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Runs blueprint → profile / opening / greetings / dialogue / lore in the production
              shape; blueprint canon drift in the produced card is flagged per arm.
            </p>
          </div>
        )}

        {flow === "image_chain" && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Prompt-derivation task</Label>
                <Select
                  value={sourceTask}
                  onChange={(e) => {
                    const t = e.target.value as ImageSourceTask;
                    setSourceTask(t);
                    setImageVars({ ...PLAYGROUND_SAMPLES[t] });
                  }}
                >
                  {IMAGE_SOURCE_TASKS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Image model</Label>
                <Select value={imageModelId} onChange={(e) => setImageModelId(e.target.value)}>
                  {imageModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id})
                    </option>
                  ))}
                </Select>
              </div>
              <label className="flex items-center gap-2 self-end pb-2 text-xs">
                <input type="checkbox" checked={render} onChange={(e) => setRender(e.target.checked)} />
                Render a real image ({formatCost(imageCost)} on the LIVE image credential) and screen it
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {Object.entries(imageVars).map(([k, v]) => (
                <div key={k} className="space-y-0.5">
                  <Label className="font-mono text-[11px] text-muted-foreground">{`{{${k}}}`}</Label>
                  <Textarea
                    rows={2}
                    className="text-xs"
                    value={v}
                    onChange={(e) => setImageVars((s) => ({ ...s, [k]: e.target.value }))}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {flow === "studio_conversation" && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Character name</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs text-muted-foreground">Character description</Label>
                <Textarea rows={2} className="text-xs" value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Scripted user messages (each is one turn)</Label>
              {messages.map((m, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    value={m}
                    onChange={(e) => setMessages((s) => s.map((v, j) => (j === i ? e.target.value : v)))}
                  />
                  <Button size="sm" variant="ghost" onClick={() => setMessages((s) => s.filter((_, j) => j !== i))}>
                    ✕
                  </Button>
                </div>
              ))}
              {messages.length < 6 && (
                <Button size="sm" variant="ghost" onClick={() => setMessages((s) => [...s, ""])}>
                  + Add message
                </Button>
              )}
            </div>
            <div className="w-40 space-y-1">
              <Label className="text-xs text-muted-foreground">Studio tier (style roster)</Label>
              <Select value={tier} onChange={(e) => setTier(e.target.value === "standard" ? "standard" : "ultra")}>
                <option value="ultra">ultra</option>
                <option value="standard">standard</option>
              </Select>
            </div>
          </div>
        )}

        {start.error && <p className="text-sm text-destructive">✗ {start.error}</p>}
        <Button size="sm" disabled={start.busy || running} onClick={() => start.run()}>
          {start.busy || running ? "Running…" : "Run flow (baseline vs edited)"}
        </Button>
      </section>

      {/* ── Results ──────────────────────────────────────────────────────── */}
      {run && <RunResults run={run} />}

      {/* ── History ──────────────────────────────────────────────────────── */}
      {runs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Recent runs</h2>
          <ul className="space-y-1 text-xs">
            {runs.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 rounded border px-3 py-2 text-left hover:bg-muted/30"
                  onClick={() => setRun(r)}
                >
                  <StatusBadge
                    variant={r.status === "done" ? "active" : r.status === "failed" ? "error" : "info"}
                    size="xs"
                  >
                    {r.status}
                  </StatusBadge>
                  <span className="font-medium">{r.flow}</span>
                  <span className="text-muted-foreground">
                    {r.arms.length} arm{r.arms.length === 1 ? "" : "s"} ·{" "}
                    {r.arms.reduce((n, a) => n + a.stages.length, 0)} stages
                  </span>
                  <span suppressHydrationWarning className="ml-auto text-muted-foreground">
                    {formatRelativeTime(new Date(r.createdAt).getTime())}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function armTotals(arm: FlowArm): { costMicro: number; durationMs: number } {
  return arm.stages.reduce(
    (t, s) => ({ costMicro: t.costMicro + (s.costMicro ?? 0), durationMs: t.durationMs + (s.durationMs ?? 0) }),
    { costMicro: 0, durationMs: 0 },
  );
}

function RunResults({ run }: { run: FlowRunView }) {
  const baseline = run.arms.find((a) => a.arm === "baseline") ?? null;
  const edited = run.arms.find((a) => a.arm === "edited") ?? null;
  const rowCount = Math.max(baseline?.stages.length ?? 0, edited?.stages.length ?? 0);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">Run</h2>
        <StatusBadge
          variant={run.status === "done" ? "active" : run.status === "failed" ? "error" : "info"}
          size="sm"
          dot={run.status === "running"}
        >
          {run.status}
        </StatusBadge>
        <span className="text-xs text-muted-foreground">{run.flow}</span>
        {run.failure && <span className="text-xs text-destructive">✗ {run.failure}</span>}
      </div>
      {!baseline && run.status !== "running" && (
        <p className="rounded-md border border-primary/20 bg-primary/5 p-2 text-xs">
          No task in this flow has a draft newer than its active version — one arm ran (the
          active prompts). Save a draft in a task’s editor to get a comparison.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Generation is sampled: the same prompts can produce different text run to run. Treat a
        difference as caused by your edit only when it is systematic, not one wording change.
      </p>

      {/* Per-arm totals */}
      <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
        {run.arms.map((a) => {
          const t = armTotals(a);
          return (
            <span key={a.arm}>
              <span className="font-medium text-foreground">{a.arm === "baseline" ? "Baseline (active)" : "Edited (latest)"}</span>
              : Σ {formatCost(t.costMicro)} · {Math.round(t.durationMs / 1000)}s ·{" "}
              {a.stages.filter((s) => s.passed).length}/{a.stages.length} passed
            </span>
          );
        })}
      </div>

      {run.arms.some((a) => a.driftWarnings.length > 0) && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
          <span className="font-medium">Blueprint drift:</span>
          {run.arms.map((a) =>
            a.driftWarnings.map((w, i) => (
              <p key={`${a.arm}-${i}`}>
                [{a.arm}] {w}
              </p>
            )),
          )}
        </div>
      )}

      {/* Stage rows: baseline | edited + diff */}
      <div className="space-y-3">
        {Array.from({ length: rowCount }, (_, i) => {
          const b = baseline?.stages[i] ?? null;
          const e = edited?.stages[i] ?? null;
          return <StageRow key={i} index={i} baseline={b} edited={e} twoArms={baseline != null && edited != null} />;
        })}
      </div>
    </section>
  );
}

function StageRow({
  index,
  baseline,
  edited,
  twoArms,
}: {
  index: number;
  baseline: FlowStage | null;
  edited: FlowStage | null;
  twoArms: boolean;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const anyStage = edited ?? baseline;
  if (!anyStage) return null;
  const diffable = twoArms && baseline?.output && edited?.output && baseline.output !== edited.output;

  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2 text-xs">
        <span className="font-medium">
          {index + 1}. {anyStage.task}
        </span>
        {diffable && (
          <Button size="sm" variant="ghost" onClick={() => setShowDiff((v) => !v)}>
            {showDiff ? "Hide diff" : "Diff arms"}
          </Button>
        )}
        {twoArms && baseline?.output != null && edited?.output != null && baseline.output === edited.output && (
          <span className="text-muted-foreground">outputs identical</span>
        )}
      </div>
      <div className={twoArms ? "grid gap-0 lg:grid-cols-2 lg:divide-x" : ""}>
        {twoArms && <StageCard stage={baseline} label="baseline (active)" />}
        <StageCard stage={edited ?? baseline} label={twoArms ? "edited (latest)" : "run"} />
      </div>
      {showDiff && baseline?.output && edited?.output && (
        <pre className="max-h-80 overflow-auto border-t bg-muted/20 p-3 text-xs leading-relaxed">
          {lineDiff(prettify(baseline.output), prettify(edited.output)).map((r, i) => (
            <div
              key={i}
              className={
                r.op === "add" ? "bg-success/10 text-success" : r.op === "del" ? "bg-destructive/10 text-destructive" : ""
              }
            >
              <span className="select-none text-muted-foreground">
                {r.op === "add" ? "+ " : r.op === "del" ? "- " : "  "}
              </span>
              {r.text || " "}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

function StageCard({ stage, label }: { stage: FlowStage | null; label: string }) {
  if (!stage) {
    return <div className="p-3 text-xs text-muted-foreground">({label}: not run)</div>;
  }
  return (
    <div className="space-y-1 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">{label}</span>
        {stage.version != null && (
          <StatusBadge variant="info" size="xs">
            v{stage.version}
          </StatusBadge>
        )}
        {stage.skipped ? (
          <StatusBadge variant="warning" size="xs">
            skipped
          </StatusBadge>
        ) : (
          <StatusBadge variant={stage.passed ? "active" : "error"} size="xs">
            {stage.passed ? "✓ passed" : "✗ failed"}
          </StatusBadge>
        )}
        <span className="ml-auto text-muted-foreground">
          {formatCost(stage.costMicro)}
          {stage.durationMs != null && ` · ${stage.durationMs}ms`}
          {stage.provider && ` · ${stage.provider} → ${stage.servedModel}`}
        </span>
      </div>
      {stage.skipped && <p className="text-muted-foreground">{stage.skipped}</p>}
      {stage.issues.length > 0 && (
        <ul className="list-inside list-disc text-destructive">
          {stage.issues.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      )}
      {stage.imageDataUrl && (
        // eslint-disable-next-line @next/next/no-img-element -- inline data-URL test render; next/image gains nothing
        <img src={stage.imageDataUrl} alt="rendered test image" className="max-h-64 rounded border" />
      )}
      {stage.output && (
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2">
          {prettify(stage.output)}
        </pre>
      )}
    </div>
  );
}
