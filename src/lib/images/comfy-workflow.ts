// ComfyUI API-format workflow builder — the graph the Runpod path renders with
// (docs/roadmap/engineering/runpod-image-generation.md §3.2). Pure: no I/O, no
// env. The same JSON is POSTed to a dev pod's `/prompt` (scripts/comfy-render.ts)
// and wrapped as `{ input: { workflow } }` for the worker-comfyui serverless
// endpoint, so a graph proven on the pod is the graph production runs.
//
// Three loader families, ONE sampling tail. Which loader a checkpoint needs is a
// property of the FILE (what its safetensors bundles), not of the prompt style:
//   sdxl  — Pony/Illustrious: UNet+CLIP+VAE in one file → CheckpointLoaderSimple
//   anima — Qwen-Image-derived: diffusion model only → UNETLoader + CLIPLoader
//           (`stable_diffusion` type, per Comfy-Org's image_anima_base_v1
//           template) + VAELoader(qwen_image_vae)
//   krea2 — Krea 2: diffusion model only → same trio, CLIPLoader type `krea2`
//           (Comfy-Org's image_krea2_turbo_t2i template)

import type { COMFY_FAMILIES, RunpodBackend } from "@/lib/images/image-catalog";

export type ComfyFamily = (typeof COMFY_FAMILIES)[number];

/** The builder's model spec from a catalog row + the per-render sampling
 *  numbers the request carries (steps/guidance/sampler ride on the request so
 *  the number a provider sends is the number the row records). */
export function comfyModelOf(
  b: RunpodBackend,
  r: { steps: number; guidance: number; sampler: string },
): ComfyModel {
  return {
    family: b.family,
    file: b.checkpoint,
    ...(b.textEncoder !== undefined ? { textEncoder: b.textEncoder } : {}),
    ...(b.vae !== undefined ? { vae: b.vae } : {}),
    ...(b.clipSkip !== undefined ? { clipSkip: b.clipSkip } : {}),
    sampler: r.sampler,
    scheduler: b.params.scheduler,
    steps: r.steps,
    cfg: r.guidance,
  };
}

export interface ComfyModel {
  family: ComfyFamily;
  /** Filename under models/checkpoints (sdxl) or models/diffusion_models. */
  file: string;
  /** models/text_encoders filename — required for anima/krea2. */
  textEncoder?: string;
  /** models/vae filename — required for anima/krea2. */
  vae?: string;
  /** SDXL clip skip (Pony: 2). 1/undefined = untouched. */
  clipSkip?: number;
  /** ComfyUI names, e.g. "dpmpp_2m" + "karras", "euler_ancestral" + "normal". */
  sampler: string;
  scheduler: string;
  steps: number;
  cfg: number;
}

export interface ComfyRenderInput {
  model: ComfyModel;
  prompt: string;
  negative: string;
  seed: number;
  width: number;
  height: number;
  /** Present → img2img from an image already in ComfyUI's input dir. */
  init?: { imageName: string; denoise: number };
  /** SaveImage filename prefix (the worker returns every SaveImage output). */
  filenamePrefix?: string;
}

/** `[nodeId, outputIndex]` — how one node's output feeds another's input. */
type Ref = [string, number];
export interface ComfyNode {
  class_type: string;
  inputs: Record<string, string | number | boolean | Ref>;
}
export type ComfyWorkflow = Record<string, ComfyNode>;

export function buildComfyWorkflow(i: ComfyRenderInput): ComfyWorkflow {
  const m = i.model;
  const wf: ComfyWorkflow = {};
  let model: Ref;
  let clip: Ref;
  let vae: Ref;

  if (m.family === "sdxl") {
    wf.loader = { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: m.file } };
    model = ["loader", 0];
    clip = ["loader", 1];
    vae = ["loader", 2];
    if (m.clipSkip !== undefined && m.clipSkip > 1) {
      wf.clip_skip = {
        class_type: "CLIPSetLastLayer",
        inputs: { clip, stop_at_clip_layer: -m.clipSkip },
      };
      clip = ["clip_skip", 0];
    }
  } else {
    if (!m.textEncoder || !m.vae) {
      throw new Error(`${m.family} model ${m.file} needs textEncoder + vae`);
    }
    wf.loader = { class_type: "UNETLoader", inputs: { unet_name: m.file, weight_dtype: "default" } };
    wf.clip_loader = {
      class_type: "CLIPLoader",
      inputs: {
        clip_name: m.textEncoder,
        type: m.family === "krea2" ? "krea2" : "stable_diffusion",
        device: "default",
      },
    };
    wf.vae_loader = { class_type: "VAELoader", inputs: { vae_name: m.vae } };
    model = ["loader", 0];
    clip = ["clip_loader", 0];
    vae = ["vae_loader", 0];
  }

  wf.positive = { class_type: "CLIPTextEncode", inputs: { clip, text: i.prompt } };
  wf.negative = { class_type: "CLIPTextEncode", inputs: { clip, text: i.negative } };

  let latent: Ref;
  if (i.init) {
    wf.init_image = { class_type: "LoadImage", inputs: { image: i.init.imageName } };
    wf.init_latent = { class_type: "VAEEncode", inputs: { pixels: ["init_image", 0], vae } };
    latent = ["init_latent", 0];
  } else {
    wf.latent = {
      class_type: "EmptyLatentImage",
      inputs: { width: i.width, height: i.height, batch_size: 1 },
    };
    latent = ["latent", 0];
  }

  wf.sampler = {
    class_type: "KSampler",
    inputs: {
      model,
      positive: ["positive", 0],
      negative: ["negative", 0],
      latent_image: latent,
      seed: i.seed,
      steps: m.steps,
      cfg: m.cfg,
      sampler_name: m.sampler,
      scheduler: m.scheduler,
      denoise: i.init?.denoise ?? 1,
    },
  };
  wf.decode = { class_type: "VAEDecode", inputs: { samples: ["sampler", 0], vae } };
  wf.save = {
    class_type: "SaveImage",
    inputs: { images: ["decode", 0], filename_prefix: i.filenamePrefix ?? "char" },
  };
  return wf;
}
