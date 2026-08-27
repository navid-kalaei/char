// The PURE half of "how a task call is parameterised" (audit F2/F3/F5), shared by the
// executor (task-executor.ts) and the admin playground (playground.ts) so the
// test-before-activate gate keeps testing the shape production really sends.
//
// Nothing here touches the network, the wallet or the DB — which is the point: every
// knob a task call sets is decided by the task REGISTRY plus the catalog model, and can
// be asserted in a unit test (task-call.test.ts).

import { resolveBackendConnection } from "@/lib/connection/connection";
import { DEFAULT_CONNECTION } from "@/lib/settings/settings-schema";
import type { ConnectionSettings } from "@/lib/settings/settings";
import type { TaskDef } from "@/lib/prompts/tasks";

/**
 * The ConnectionSettings for ONE managed task call (audit F2).
 *
 * The base is DEFAULT_CONNECTION, deliberately NOT the user's — a task is not a chat.
 * The old shape passed `settings.connection` and `model.defaultSampling`, so a task
 * landing on a model with no `defaultSampling` (char-concept, char-screen, char-extract
 * — i.e. every JSON task) ran at whatever temperature the user had set for ROLEPLAY,
 * anywhere in 0–2; `top_p`, `frequency_penalty` and `presence_penalty` leaked the same
 * way through `buildGenerateBody`. A strict-JSON contract judged at someone's 1.7 chat
 * temperature is a malformed-output generator, and it made a section reroll strictly
 * worse-configured than the very same prompt in the build pipeline (audit CR3).
 *
 * The credential/backend/proxy resolution stays `resolveBackendConnection` — one owner
 * for "which host+model does this branded backend mean".
 */
export function taskConnection(
  def: Pick<TaskDef, "temperature">,
  cred: { provider: string; reverseProxy?: string; proxyPassword?: string },
  backend: { model: string },
  cap: number,
): ConnectionSettings {
  return resolveBackendConnection(DEFAULT_CONNECTION, cred, backend, cap, {
    temperature: def.temperature,
    topP: DEFAULT_CONNECTION.topP,
  });
}

/**
 * True when an error is an endpoint REFUSING the "don't think" knob, i.e. the one
 * failure that is worth spending a second call on with reasoning back on (audit F3).
 *
 * aion-2.0 answers `disableReasoning` with a 400 "Reasoning is mandatory..." (measured
 * live 2026-08-12) and it is char-prime's backend, so this path is load-bearing rather
 * than defensive. Narrow ON PURPOSE: the creator pipeline's version retries on ANY
 * throw, which on a task call would double the paid attempts of every timeout, 429 and
 * upstream 5xx. Those belong to the executor's fallback chain, not to a retry here.
 */
export function rejectsReasoningKnob(err: unknown): boolean {
  const status = (err as { status?: unknown })?.status;
  if (status === 400 || status === 422) return true;
  return err instanceof Error && /reasoning/i.test(err.message);
}

/** ```lang\n … \n``` wrapping the WHOLE answer — the fence, not a fence inside prose. */
const WRAPPING_FENCE = /^```[^\n`]*\n([\s\S]*?)\n?```$/;

/**
 * Strip ONE markdown code fence wrapped around an entire model answer (audit F5).
 *
 * runTask's JSON tasks validate with `JSON.parse` over raw text, so a model that
 * decorates its object with a ```json fence fails the output contract and burns the
 * whole fallback chain — `creator_build_voice` on glm-5.2 could not pass at all
 * (session 4). Provider structured output never produces a fence, which is why the
 * direct platform callers never hit this and the free-text spine always did.
 *
 * Stripped BEFORE the contract parse, so the de-fenced text is what the run row, the
 * trace and every caller's own `JSON.parse` see — validating a cleaned copy while
 * returning the dirty one would just move the failure downstream. A fence that does not
 * wrap the whole answer (prose with a code sample in it) is left alone.
 */
export function stripCodeFence(text: string): string {
  const m = WRAPPING_FENCE.exec(text.trim());
  return m?.[1]?.trim() ?? text;
}
