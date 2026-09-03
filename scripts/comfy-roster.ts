// The dev-pod roster is the CATALOG's runpod rows (data/image-models.yaml —
// one list, fragility rule 3): family/file/encoder/VAE/sampler/scheduler/steps/
// cfg all come from the row, exactly as production renders them. This module
// only adds the fixture prompt per row. Used by scripts/comfy-render.ts (pod
// renders) and the sampler sweeps; a param tuned in the ComfyUI UI is ported
// back to the YAML, never here.

import { readFileSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod";
import { comfyModelOf, type ComfyModel } from "../src/lib/images/comfy-workflow.ts";
import { imageModelSchema } from "../src/lib/images/image-catalog.ts";

export interface RosterEntry {
  /** The catalog row id (`realistic-v2`, …). */
  name: string;
  model: ComfyModel;
  prompt: string;
  negative: string;
  /** The row's render dims + money fields — bench-images.ts prints price vs.
   *  measured cost per GPU beside the timings. */
  width: number;
  height: number;
  priceMicroPerImage: number;
  costMicroPerImage: number | null;
}

// The plain-case eval fixture (scripts/evals/fixtures/images/female-solo-hands.json).
const FIXTURE = {
  booru:
    "1girl, adult woman, solo, sitting at a wooden cafe table, holding a ceramic mug with both hands, hands clearly visible, wavy brown hair, green knit sweater, morning light through a tall window, detailed hands",
  prose:
    "A woman in her late twenties sits alone at a wooden cafe table, holding a ceramic mug with both hands clearly visible in frame, wavy brown hair, a green knit sweater, soft morning light through a tall window.",
};

export function loadRoster(catalogPath = process.env.CHAR_IMAGE_MODELS_CONFIG ?? path.join(process.cwd(), "data", "image-models.yaml")): RosterEntry[] {
  const doc = yaml.load(readFileSync(catalogPath, "utf8"));
  const parsed = z.object({ catalog: z.array(imageModelSchema) }).safeParse(doc);
  if (!parsed.success) throw new Error(`${catalogPath}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data.catalog.flatMap((row) => {
    if (row.backend.provider !== "runpod") return [];
    const body = row.promptFormat === "booru" ? FIXTURE.booru : FIXTURE.prose;
    return [
      {
        name: row.id,
        model: comfyModelOf(row.backend, row.backend.params),
        prompt: [row.qualityPrefix, body].filter(Boolean).join(", "),
        negative: row.negativeDefault ?? "",
        width: row.backend.params.width,
        height: row.backend.params.height,
        priceMicroPerImage: row.priceMicroPerImage,
        costMicroPerImage: row.costMicroPerImage ?? null,
      },
    ];
  });
}

export const ROSTER: RosterEntry[] = loadRoster();
