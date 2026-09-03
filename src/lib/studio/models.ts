// Studio tier → concrete image model resolution. The studio client never picks
// (or sees) a model: the user chooses a QUALITY TIER in settings, the assistant
// emits a STYLE hint (a hintTag from the list the server offered it), and this
// module deterministically resolves both to one catalog model server-side.

import { loadImageCatalog, type ImageModel } from "@/lib/images/image-catalog";
import { modelsForTier, type StudioTier } from "@/lib/studio/tier";

export type { StudioTier };

/** Enabled models for the tier — falling back to every enabled model when the
 *  tier is empty (`studio/tier.ts`). Empty only when NO model is enabled. */
async function tierModels(tier: StudioTier): Promise<ImageModel[]> {
  const cfg = await loadImageCatalog();
  return modelsForTier(cfg?.catalog.filter((m) => m.enabled) ?? [], tier);
}

/** The model a studio turn generates with: exact hintTag match on the
 *  assistant's style hint wins; otherwise the tier's first enabled model
 *  (catalog order — a deliberate, stable default). Null = no enabled model. */
export async function pickStudioModel(
  tier: StudioTier,
  style: string | null,
): Promise<ImageModel | null> {
  const models = await tierModels(tier);
  if (style) {
    const hit = models.find((m) => m.hintTag === style);
    if (hit) return hit;
  }
  return models[0] ?? null;
}

/** The price a turn must clear per image for this tier — the MAX across the
 *  tier's models, so the affordability gate can never pass a price the resolved
 *  model then exceeds. Null when no model is enabled at all. */
export async function tierPriceMicro(tier: StudioTier): Promise<number | null> {
  const models = await tierModels(tier);
  if (models.length === 0) return null;
  return Math.max(...models.map((m) => m.priceMicroPerImage));
}

/** "hintTag — format" lines for the assistant task's trusted `styles` variable. */
export async function tierStyleLines(tier: StudioTier): Promise<string> {
  const models = await tierModels(tier);
  return models.map((m) => `${m.hintTag} — ${m.promptFormat}`).join("\n");
}
