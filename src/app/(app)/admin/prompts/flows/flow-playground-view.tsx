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
  IMAGE_CHAIN_SOURCE_TASKS,
  flowStagePlan,
  type FlowArm,
  type FlowInputs,
  type FlowKind,
  type FlowRunView,
  type FlowStage,
  type PlannedFlowStage,
} from "@/lib/validators";

const POLL_MS = 2_500;

type ImageSourceTask = (typeof IMAGE_CHAIN_SOURCE_TASKS)[number];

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
  /** null = no image catalog is configured (distinct from none enabled). */
  imageModels: ImageModelChoice[] | null;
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
  const [imageModelId, setImageModelId] = useState(imageModels?.[0]?.id ?? "");
  const [render, setRender] = useState(true);
  const [name, setName] = useState(PLAYGROUND_SAMPLES.studio_opener.name ?? "");
  const [description, setDescription] = useState(PLAYGROUND_SAMPLES.studio_opener.description ?? "");
  const [tier, setTier] = useState<"standard" | "ultra">("ultra");
  const [messages, setMessages] = useState<string[]>([
    PLAYGROUND_SAMPLES.studio_turn.message ?? "Show her on the lighthouse gallery at dusk.",
    "Make it stormier, waves crashing below.",
  ]);

  // ONE construction of the request inputs — the POST body and the stage-plan
  // preview both read it, so the preview can't drift from what actually runs.
  const inputs: FlowInputs =
    flow === "creator_build"
      ? { flow, idea, concept }
      : flow === "image_chain"
        ? { flow, sourceTask, variables: imageVars, imageModelId, render }
        : { flow, messages: messages.filter((m) => m.trim()), name, description, tier };

  const start = useAsyncAction(async () => {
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

  const imageCost = imageModels?.find((m) => m.id === imageModelId)?.costMicroPerImage ?? 0;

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
              <Textarea rows={2} className="sm:text-xs" value={concept} onChange={(e) => setConcept(e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Runs the production shape; blueprint canon drift in the produced card is flagged
              per arm.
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
                  {IMAGE_CHAIN_SOURCE_TASKS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Image model</Label>
                <Select value={imageModelId} onChange={(e) => setImageModelId(e.target.value)}>
                  {(imageModels ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.id})
                    </option>
                  ))}
                </Select>
                {imageModels === null ? (
                  <p className="text-xs text-destructive">No image catalog is configured.</p>
                ) : imageModels.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No image model is enabled.</p>
                ) : null}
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
                    className="sm:text-xs"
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
                <Textarea rows={2} className="sm:text-xs" value={description} onChange={(e) => setDescription(e.target.value)} />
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

        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Stages:</span> {planText(flowStagePlan(inputs))}{" "}
          <span className="opacity-70">(∥ = concurrent)</span>
        </p>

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

/** Occurrence label for a plan stage: task, plus "(n)" when the task repeats
 *  (studio turns), so header and strip name the same stage the same way. */
function stageLabelAt(plan: PlannedFlowStage[], i: number): string {
  const stage = plan[i];
  if (!stage) return "";
  const total = plan.filter((s) => s.task === stage.task).length;
  if (total === 1) return stage.task;
  const n = plan.slice(0, i + 1).filter((s) => s.task === stage.task).length;
  return `${stage.task} (${n})`;
}

/** "a → b ∥ c → d": waves in order, same-wave stages joined as concurrent. */
function planText(plan: PlannedFlowStage[]): string {
  return plan
    .map((s, i) => {
      const sep = i === 0 ? "" : s.wave === plan[i - 1]?.wave ? " ∥ " : " → ";
      return sep + stageLabelAt(plan, i);
    })
    .join("");
}

/** The arm's recorded stage for plan index i — matched by task OCCURRENCE, not
 *  array position: the creator wave flushes stages in completion order (they're
 *  only sorted canonically when the arm finishes), and studio turns repeat one
 *  task. */
function stageFor(arm: FlowArm | null, plan: PlannedFlowStage[], i: number): FlowStage | null {
  const planned = plan[i];
  if (!arm || !planned) return null;
  const occ = plan.slice(0, i + 1).filter((s) => s.task === planned.task).length;
  let seen = 0;
  for (const s of arm.stages) {
    if (s.task === planned.task) {
      seen += 1;
      if (seen === occ) return s;
    }
  }
  return null;
}

function RunResults({ run }: { run: FlowRunView }) {
  const plan = flowStagePlan(run.inputs);
  const baseline = run.arms.find((a) => a.arm === "baseline") ?? null;
  const edited = run.arms.find((a) => a.arm === "edited") ?? null;

  /** State text for a stage the arm hasn't recorded yet. A stage is running
   *  once every earlier WAVE has landed (waves are serial; stages inside one
   *  wave run concurrently). */
  const pendingLabel = (arm: FlowArm | null, i: number): string => {
    if (run.status !== "running") return "not run";
    const wave = plan[i]?.wave ?? 0;
    const priorWavesDone = plan.every((s, j) => s.wave >= wave || stageFor(arm, plan, j) != null);
    return priorWavesDone ? "running…" : "queued";
  };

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

      {/* Stage rows from the PLAN — every stage visible up front, pending or not */}
      <div className="space-y-3">
        {plan.map((p, i) => (
          <StageRow
            key={i}
            index={i}
            label={stageLabelAt(plan, i)}
            baseline={stageFor(baseline, plan, i)}
            edited={stageFor(edited, plan, i)}
            twoArms={baseline != null && edited != null}
            pending={(arm) => pendingLabel(arm === "baseline" ? baseline : edited, i)}
          />
        ))}
      </div>
    </section>
  );
}

function StageRow({
  index,
  label,
  baseline,
  edited,
  twoArms,
  pending,
}: {
  index: number;
  label: string;
  baseline: FlowStage | null;
  edited: FlowStage | null;
  twoArms: boolean;
  pending: (arm: "baseline" | "edited") => string;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const diffable = twoArms && baseline?.output && edited?.output && baseline.output !== edited.output;

  return (
    <div className="rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2 text-xs">
        <span className="font-medium">
          {index + 1}. {label}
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
        {twoArms && <StageCard stage={baseline} label="baseline (active)" pendingText={pending("baseline")} />}
        <StageCard
          stage={edited ?? baseline}
          label={twoArms ? "edited (latest)" : "run"}
          pendingText={pending("edited")}
        />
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

function StageCard({
  stage,
  label,
  pendingText,
}: {
  stage: FlowStage | null;
  label: string;
  pendingText: string;
}) {
  if (!stage) {
    return (
      <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
        <span>{label}:</span>
        {pendingText === "running…" ? (
          <StatusBadge variant="info" size="xs" dot>
            running…
          </StatusBadge>
        ) : (
          <span>{pendingText}</span>
        )}
      </div>
    );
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
