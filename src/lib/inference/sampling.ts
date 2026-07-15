// Layered generation-sampling resolution — the single home for the precedence
// chain. Pure and dependency-free so both the client (character form) and the
// server (prepare-chat-turn, settings seeding) can share it.
//
// Precedence, weakest → strongest:
//   managed model defaultSampling (seeded into the connection on adoption)
//     < user's global connection
//     < character card sampling
//     < per-chat override (future — slots in as the last layer)
//
// "Sampling" here is the four request-time creative knobs. maxTokens is NOT a
// sampling field: it is cost/length and stays connection/chat-scoped.

export interface SamplingValues {
  temperature: number;
  topP: number;
  frequencyPenalty: number;
  presencePenalty: number;
}

/** A partial override — only the fields a layer explicitly sets. */
export type SamplingOverride = Partial<SamplingValues>;

const SAMPLING_FIELDS = ["temperature", "topP", "frequencyPenalty", "presencePenalty"] as const;

/**
 * Overlay each layer (weakest → strongest) onto a complete base. A layer only
 * overrides a field it explicitly sets to a finite number — so an absent field
 * (or an inheriting character) leaves the layer below untouched.
 */
export function resolveEffectiveSampling(
  base: SamplingValues,
  ...layers: Array<SamplingOverride | undefined | null>
): SamplingValues {
  const out: SamplingValues = { ...base };
  for (const layer of layers) {
    if (!layer) continue;
    for (const field of SAMPLING_FIELDS) {
      const v = layer[field];
      if (typeof v === "number" && Number.isFinite(v)) out[field] = v;
    }
  }
  return out;
}

/**
 * Seed a managed model's default sampling into a connection ONLY where the field
 * is still at the user's factory default — so a user who customized keeps their
 * value, while an untouched connection picks up the model's tuned default. Only
 * temperature/topP are per-model in the catalog. Returns just the fields to apply.
 */
export function seedManagedSampling(
  current: Pick<SamplingValues, "temperature" | "topP">,
  modelSampling: { temperature?: number; topP?: number } | undefined | null,
  defaults: Pick<SamplingValues, "temperature" | "topP">
): { temperature?: number; topP?: number } {
  if (!modelSampling) return {};
  const out: { temperature?: number; topP?: number } = {};
  if (typeof modelSampling.temperature === "number" && current.temperature === defaults.temperature) {
    out.temperature = modelSampling.temperature;
  }
  if (typeof modelSampling.topP === "number" && current.topP === defaults.topP) {
    out.topP = modelSampling.topP;
  }
  return out;
}
