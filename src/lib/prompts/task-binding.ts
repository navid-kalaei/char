// Task→model binding resolution (task→model→route program, 2026-08-16).
//
// ONE resolution path for every LLM task: the user's binding (if the task allows
// one and it still resolves) ahead of the admin pin, with the pin as the first
// fallback — a stale binding DEGRADES to the pin, never breaks a pipeline.
// Pipelines reference tasks; this module is where a task becomes a model:
//
//   user binding (userSelectable, eligible, enabled)   ─┐
//   admin pin (llm_prompt.model)                        ├─→ managed chain
//   pin's fallbackModels                                ─┘
//   — or, when the binding points at the user's OWN provider key and the task
//   allows it (TaskDef.byok): a BYOK execution (no wallet touch; the executor
//   skips entitlement/reserve/settle and calls the user's provider directly).
//
// Internal tasks NEVER read a binding: the gate is `def.userSelectable` HERE,
// not in the UI — the binding API, this resolver, and the creator deal flow
// (which bypasses runTask) all route through these functions, so a binding for
// a screen task is inert at every layer. "Generation may be BYOK; judgment
// never."

import type { CharModel } from "@/lib/billing/char-catalog";
import { loadCharConfig, resolveCatalogModel } from "@/lib/billing/char-catalog";
import { getProvider, isManagedSource } from "@/lib/connection/providers";
import { hasSecret } from "@/lib/connection/secrets";
import { SUGGESTION_PRICES_MICRO } from "@/lib/characters/creator-schema";
import {
  DEFAULT_CONNECTION,
  ROUTING_FIELDS,
  type AppSettings,
  type ConnectionSettings,
  type ModelRef,
} from "@/lib/settings/settings";
import type { LlmTask, TaskDef } from "@/lib/prompts/tasks";

/** Run-row `model` prefix for BYOK executions (`byok:<source>/<model>`) — the
 *  IMAGE_RESERVE_MODEL_PREFIX pattern: admin analytics must never mistake a
 *  user's own model string for a catalog id. */
export const BYOK_RUN_MODEL_PREFIX = "byok:";

export function byokRunModelLabel(ref: ModelRef): string {
  return `${BYOK_RUN_MODEL_PREFIX}${ref.source}/${ref.model}`;
}

/** How one task run executes — the executor branches on `kind` around the money
 *  steps only; contracts, caps, claim idempotency and failure classification are
 *  shared. Deliberately does NOT know the admin pin: the executor owns the
 *  pin/fallback chain (it already did), this type only answers "did the user's
 *  binding change anything?" — which is what lets the executor resolve BEFORE
 *  the entitlement gate (a BYOK run must skip it) without loading the prompt. */
export type TaskExecution =
  | {
      kind: "managed";
      /** A VALID user-chosen managed model to try first, or null = no (usable)
       *  binding — the executor runs the admin pin exactly as before. */
      bound: CharModel | null;
    }
  | {
      kind: "byok";
      /** The user's own connection (their key is read at call time). */
      connection: ConnectionSettings;
      ref: ModelRef;
    };

/**
 * Managed eligibility for a USER-CHOSEN model on a task. Derived, never a
 * parallel list (fragility rule 5):
 *  - creator_suggestion → membership in the flat-price map (the price IS the
 *    offer; deliberately independent of showToUsers — char-concept is
 *    chat-hidden but is this task's default).
 *  - every other userSelectable task → the public chat menu (enabled +
 *    showToUsers), the priced list users already know.
 */
function eligibleManaged(task: LlmTask, m: CharModel): boolean {
  if (!m.enabled) return false;
  if (task === "creator_suggestion") return SUGGESTION_PRICES_MICRO[m.id] !== undefined;
  return m.showToUsers;
}

/** The models a task's picker may offer (bind-time and GET surface — the same
 *  predicate the run-time path applies, so what was bindable stays runnable). */
export async function eligibleTaskModels(task: LlmTask): Promise<CharModel[]> {
  const cfg = await loadCharConfig();
  if (!cfg) return [];
  return cfg.catalog.filter((m) => eligibleManaged(task, m));
}

/** The user's stored binding for a task — undefined unless the task reads
 *  bindings at all. Junk keys in the doc are inert (never read). */
export function taskBindingRef(
  def: TaskDef,
  settings: AppSettings,
  task: LlmTask,
): ModelRef | undefined {
  if (def.userSelectable !== true) return undefined;
  return settings.taskBindings[task];
}

/**
 * Resolve how a task run executes for this user. Run-time re-validation is
 * deliberate: a model disabled (or made ineligible) since bind time silently
 * falls through to the admin pin, and a BYOK binding whose key was deleted does
 * the same — the entitlement gate then applies as it always did.
 */
export async function resolveTaskExecution(args: {
  task: LlmTask;
  def: TaskDef;
  settings: AppSettings;
  userId: string;
  /** Test seam — mirrors RunTaskArgs.resolveModel. */
  resolveModel?: (id: string) => Promise<CharModel | null>;
}): Promise<TaskExecution> {
  const { task, def, settings, userId } = args;
  const resolve = args.resolveModel ?? resolveCatalogModel;

  const binding = taskBindingRef(def, settings, task);
  if (!binding) return { kind: "managed", bound: null };

  if (isManagedSource(binding.source)) {
    const bound = await resolve(binding.model);
    if (bound && eligibleManaged(task, bound)) return { kind: "managed", bound };
    // Stale managed binding (disabled / delisted / no longer eligible) → pin.
    return { kind: "managed", bound: null };
  }

  // BYOK binding: honored only when the task allows it AND the key is still
  // there. Anything else falls through to the pin (entitlement then applies).
  const provider = getProvider(binding.source);
  if (def.byok === true && provider && provider.secretKey && !provider.managed) {
    if (await hasSecret(userId, provider.secretKey)) {
      return { kind: "byok", connection: connectionForByok(settings, binding), ref: binding };
    }
  }
  return { kind: "managed", bound: null };
}

/**
 * The connection a BYOK task run calls with — the /api/connection/active
 * `resolveSourceModel` ordering, minus the HTTP concerns: exact (source, model)
 * profile → source profile with the model overridden → ad-hoc off the live
 * connection with stale source-specific routing fields reset.
 */
export function connectionForByok(settings: AppSettings, ref: ModelRef): ConnectionSettings {
  const bySource = settings.connectionProfiles.filter((p) => p.connection.source === ref.source);
  const exact = bySource.find((p) => p.connection.model === ref.model);
  if (exact) return { ...exact.connection };
  const first = bySource[0];
  if (first) return { ...first.connection, model: ref.model };
  const connection: ConnectionSettings = {
    ...settings.connection,
    source: ref.source,
    model: ref.model,
    managed: undefined,
  };
  for (const f of ROUTING_FIELDS) connection[f] = DEFAULT_CONNECTION[f];
  return connection;
}
