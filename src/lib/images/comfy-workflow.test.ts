// The pure graph builder behind the runpod provider. Each loader family emits
// exactly the nodes the pod validated on 2026-09-01 (runpod-image-generation.md
// Phase 1 block); the img2img switch is two nodes + the KSampler denoise. A
// wiring drift here would only show up as a ComfyUI execution error in prod.
import { describe, expect, it } from "vitest";
import { buildComfyWorkflow, comfyModelOf, type ComfyModel, type ComfyWorkflow } from "@/lib/images/comfy-workflow";
import type { RunpodBackend } from "@/lib/images/image-catalog";

const SDXL: ComfyModel = { family: "sdxl", file: "pony.safetensors", clipSkip: 2, sampler: "dpmpp_2m", scheduler: "karras", steps: 30, cfg: 5 };
const ANIMA: ComfyModel = { family: "anima", file: "anima.safetensors", textEncoder: "qwen_3_06b_base.safetensors", vae: "qwen_image_vae.safetensors", sampler: "euler", scheduler: "simple", steps: 30, cfg: 4 };
const KREA: ComfyModel = { ...ANIMA, family: "krea2", file: "lustify.safetensors", textEncoder: "qwen3vl_4b_fp8_scaled.safetensors" };

const base = { prompt: "1girl", negative: "blurry", seed: 101, width: 832, height: 1216 };
const classes = (wf: ComfyWorkflow) => Object.fromEntries(Object.entries(wf).map(([k, n]) => [k, n.class_type]));
/** Every `[nodeId, slot]` reference must point at a node that exists. */
function danglingRefs(wf: ComfyWorkflow): string[] {
  return Object.entries(wf).flatMap(([id, n]) =>
    Object.values(n.inputs)
      .filter((v): v is [string, number] => Array.isArray(v))
      .filter(([target]) => !(target in wf))
      .map(([target]) => `${id} → ${target}`),
  );
}

describe("buildComfyWorkflow", () => {
  it("sdxl: one checkpoint loader, clip skip when > 1, the shared tail", () => {
    const wf = buildComfyWorkflow({ model: SDXL, ...base });
    expect(classes(wf)).toEqual({
      loader: "CheckpointLoaderSimple",
      clip_skip: "CLIPSetLastLayer",
      positive: "CLIPTextEncode",
      negative: "CLIPTextEncode",
      latent: "EmptyLatentImage",
      sampler: "KSampler",
      decode: "VAEDecode",
      save: "SaveImage",
    });
    expect(wf.clip_skip?.inputs.stop_at_clip_layer).toBe(-2);
    expect(wf.positive?.inputs.clip).toEqual(["clip_skip", 0]);
    expect(wf.sampler?.inputs).toMatchObject({ seed: 101, steps: 30, cfg: 5, sampler_name: "dpmpp_2m", scheduler: "karras", denoise: 1 });
    expect(wf.latent?.inputs).toEqual({ width: 832, height: 1216, batch_size: 1 });
    expect(danglingRefs(wf)).toEqual([]);
  });

  it("sdxl without clip skip wires the text encoders straight to the checkpoint's CLIP", () => {
    const { clipSkip: _c, ...plain } = SDXL;
    void _c;
    const wf = buildComfyWorkflow({ model: plain, ...base });
    expect(wf.clip_skip).toBeUndefined();
    expect(wf.positive?.inputs.clip).toEqual(["loader", 1]);
  });

  it("anima: UNET + CLIP(stable_diffusion) + VAE loaders", () => {
    const wf = buildComfyWorkflow({ model: ANIMA, ...base });
    expect(classes(wf)).toMatchObject({ loader: "UNETLoader", clip_loader: "CLIPLoader", vae_loader: "VAELoader" });
    expect(wf.clip_loader?.inputs).toMatchObject({ clip_name: "qwen_3_06b_base.safetensors", type: "stable_diffusion" });
    expect(wf.decode?.inputs.vae).toEqual(["vae_loader", 0]);
    expect(danglingRefs(wf)).toEqual([]);
  });

  it("krea2: same trio, CLIPLoader type krea2", () => {
    const wf = buildComfyWorkflow({ model: KREA, ...base });
    expect(wf.clip_loader?.inputs.type).toBe("krea2");
    expect(wf.loader?.inputs.unet_name).toBe("lustify.safetensors");
  });

  it("refuses a diffusion-only family without its encoder + vae", () => {
    const { textEncoder: _t, ...broken } = ANIMA;
    void _t;
    expect(() => buildComfyWorkflow({ model: broken, ...base })).toThrow(/needs textEncoder \+ vae/);
  });

  it("img2img: LoadImage → VAEEncode replaces the empty latent and sets the denoise", () => {
    const wf = buildComfyWorkflow({ model: SDXL, ...base, init: { imageName: "ref.png", denoise: 0.65 } });
    expect(wf.latent).toBeUndefined();
    expect(wf.init_image?.inputs.image).toBe("ref.png");
    expect(wf.init_latent?.inputs).toEqual({ pixels: ["init_image", 0], vae: ["loader", 2] });
    expect(wf.sampler?.inputs.latent_image).toEqual(["init_latent", 0]);
    expect(wf.sampler?.inputs.denoise).toBe(0.65);
    expect(danglingRefs(wf)).toEqual([]);
  });
});

describe("comfyModelOf (catalog row → builder spec)", () => {
  it("takes the loader recipe from the row and the sampling numbers from the request", () => {
    const row: RunpodBackend = {
      provider: "runpod",
      credential: "runpod",
      endpointId: "ep",
      checkpoint: "anima.safetensors",
      family: "anima",
      textEncoder: "te.safetensors",
      vae: "vae.safetensors",
      params: { width: 832, height: 1216, steps: 30, guidance: 4, sampler: "euler", scheduler: "simple" },
    };
    expect(comfyModelOf(row, { steps: 12, guidance: 1, sampler: "euler_ancestral" })).toEqual({
      family: "anima",
      file: "anima.safetensors",
      textEncoder: "te.safetensors",
      vae: "vae.safetensors",
      sampler: "euler_ancestral",
      scheduler: "simple",
      steps: 12,
      cfg: 1,
    });
  });
});
