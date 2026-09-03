# Character consistency via per-character LoRAs

**Status: PARKED (2026-09-01).** Written down so it isn't lost; not scheduled.
Depends on the Runpod migration landing first
(`runpod-image-generation.md` — it is that doc's §4.4 "character consistency"
bullet, expanded). Nothing here is built.

---

## 1. The problem, precisely

Three different things get called "consistency", and they need three
different tools. Findings from the 2026-09-01 dev-pod session
(`runpod-image-generation.md` Phase 1 block):

| Want | Tool | Status |
|---|---|---|
| **Traits** stay stable — ethnicity, skin tone, hair, build, adult age | prompt anchoring (state it every time; never let the checkpoint's default fire) | partly shipped: `src/lib/prompts/` subject anchor opens on count + gender + adult age. **Ethnicity/skin tone is not in the anchor yet** — every unspecified trait is filled from the checkpoint's training distribution, and the roster's defaults differ (booru/Anima rows → East Asian; Pony realism → Western; LUSTIFY aged the subject to 60s from "in her thirties") |
| **Identity** within one session — "keep this face for the next render" | img2img / ↪ Reference (`studio.md`) | shipped; drifts over many hops, can't recreate a character from scratch |
| **Identity** across sessions — the same face every time, forever | **a per-character LoRA** | this doc |

Two renders of "blonde European woman, thirties" are two different women.
Anchoring cannot fix that; only a likeness LoRA (or a reference-image
conditioning model, §6) can.

**What a LoRA does NOT fix:** a roster-wide ethnicity/age bias. A "European
faces" style LoRA just moves the default — it doesn't remove it, and it fights
every user who asks for a different ethnicity. Bias is a prompt-template
problem (§5 of the runpod doc's follow-ups), not a LoRA problem. A trait LoRA
is only justified for a row that provably IGNORES the anchor (the anchor test
in §5 below finds those).

## 2. Constraints that shape the design

1. **A LoRA is bound to its base family.** Trained on Pony → renders wrong on
   Illustrious, doesn't load on Anima or Krea 2 at all. The rule already in
   `runpod-image-generation.md` §4.4 stands: a catalog row pins
   `(checkpoint, lora[])` together; users never cross-match. Consequence for
   this feature: **one character = one LoRA per family it can render in**, or
   a character is locked to one family once its LoRA exists. Decide before
   building (recommendation: lock to one family at v1; "re-train for another
   style" is a paid action later).
2. **A LoRA needs a seed set.** 10–30 images of the same face. Where they come
   from is the product flow, not a technical detail (§3).
3. **Training is a GPU job, not a request.** ~10–20 min on an RTX 4090 for an
   SDXL LoRA (rank 8–16, ~1000–2000 steps); Anima/Krea 2 training recipes are
   younger — verify a trainer supports them before promising those families.
4. **Storage is trivial**: 20–100 MB per LoRA on the network volume at
   `models/loras/<userId>/<characterId>/<family>.safetensors` — user-scoped
   path, same isolation rule as every other user asset (CLAUDE.md rule 6).
5. **The render side is one node.** `buildComfyWorkflow`
   (`src/lib/images/comfy-workflow.ts`) grows a `LoraLoader` (or
   `LoraLoaderModelOnly` for Anima/Krea 2, matching Comfy-Org's templates)
   between the loader head and the sampling tail. Strength ~0.7–0.9, a
   per-row knob.

## 3. Product flow (proposed)

1. User creates a character → first renders are LoRA-less (today's path).
2. "Lock this look": the user picks 8–20 renders that ARE their character
   (thumbs up on the gallery). Reject sets under 8; the platform screen has
   already passed them, so no re-moderation.
3. Enqueue a training job (the studio's zero-balance queue shape; priced like
   a render batch — measure real cost, sell at the house margin). Progress is
   a `job_*` lifecycle event; the character shows "training" for ~15 min.
4. Output lands on the volume; a `character_lora` row records
   `(characterId, family, path, strength, trainedFromImageIds[], version)`.
5. Every later render of that character in that family loads it. Switching
   to a family without a LoRA either falls back to anchoring (with a visible
   "look may differ" hint) or offers re-training.
6. Re-train = new version; old versions kept for rollback, purged with the
   character (add to the removal cascade matrix in `community/removal.ts`,
   and the delete list in `scripts/lib/test-cleanup.mjs`).

## 4. Infra sketch

- **Trainer**: a second Runpod serverless endpoint or an on-demand pod running
  a kohya-ss / ai-toolkit style SDXL LoRA trainer, volume attached, reading
  the seed set from R2 and writing to `models/loras/…`. Not the ComfyUI
  worker — training is a different image. Queue-type endpoint, min 0 workers,
  the same durable job-id shape the render sweeper uses.
- **Isolation**: training input = the user's own images only; the trainer
  never sees another user's set; the LoRA path is user-scoped; the render
  request resolves the LoRA through the character's owner, never a
  client-supplied path (rule 1 + 6).
- **Cost guard**: max training time per job, per-user concurrent-training
  cap of 1, priced up front through the reserve gate.

## 5. Before any of this: the two cheap tests

Both are minutes on the dev pod and decide whether the LoRA work is needed
at all for traits:

1. **Anchor obedience test** — every roster row × {Northern European, Black,
   East Asian} × 3 seeds with the ethnicity stated in the positive. A row that
   snaps back to its default despite the tag is the only candidate for a
   trait LoRA; the rest just need the template to carry the trait.
2. **Age calibration** — realistic rows with an explicit age in the positive
   and the `child…teenager` negative tail lightened on Krea 2 (it over-steers
   prose models toward 60+). Output: per-family anchor wording for
   `src/lib/prompts/`.

## 6. Alternatives to keep an eye on

- **Reference-image conditioning** (IP-Adapter / InstantID-class for SDXL;
  Krea 2 has a native style-reference node, `Krea2StyleReferenceNode`, in
  the pod's node list — check whether an identity-reference variant lands).
  Zero training, one reference image per render, ~1–2 s extra. Weaker
  identity lock than a LoRA but no pipeline. Worth a spike before building
  §3–§4 if a good SDXL identity adapter fits the 24 GB card alongside the
  checkpoint.
- **Turbo/distill LoRAs** are a different axis (COGS, §4.1b of the runpod
  doc) and can stack with a character LoRA — two loader nodes.

## 7. Open questions

1. One-family lock vs. per-family LoRAs (§2.1) — product call.
2. Do we let users upload their own seed images? (Adds a moderation path —
   the platform screen runs on uploads too, plus provenance rules.)
3. Price: measured training cost × margin, or bundle N trainings into a tier.
4. Trainer image + recipe per base family (SDXL is solved; Anima/Krea 2 —
   verify).
