// The ONE tier → models rule, pure and client-safe: the server seam
// (`studio/models.ts`) and the studio room's money mirror both call it, so the
// price the client shows is computed over exactly the models the server will
// pick from.
//
// A tier with no enabled model falls back to EVERY enabled model rather than
// to nothing. The tiers were a Novita-era split (a 6-step `quick` row vs the
// 30-step roster); on the Runpod roster every row defaults to `ultra`, so a
// user on the default `standard` setting would otherwise resolve to null — and
// null here is "portrait failed: model_unavailable" in the creator and a dead
// price gate in the studio (2026-09-03). Falling back keeps the tier a
// preference, never a lockout.

export type StudioTier = "standard" | "ultra";

export function modelsForTier<M extends { tier: StudioTier }>(
  enabled: readonly M[],
  tier: StudioTier,
): M[] {
  const inTier = enabled.filter((m) => m.tier === tier);
  return inTier.length > 0 ? inTier : [...enabled];
}
