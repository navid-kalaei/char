// Drift guard: every canned playground sample must satisfy its task's variables
// schema — a schema change that orphans a sample fails HERE, not as a confusing
// "invalid_variables" in the admin playground.

import { describe, expect, it } from "vitest";
import { LLM_TASKS, TASK_DEFS, type LlmTask } from "@/lib/prompts/tasks";
import { PLAYGROUND_SAMPLES } from "@/lib/prompts/playground-samples";
import { CANNED_FAKE_OUTPUTS, FAKE_STUDIO_DECLINE_MARKER } from "@/lib/prompts/fake-task-outputs";

describe("playground samples", () => {
  for (const task of LLM_TASKS) {
    it(`${task} sample parses with its variables schema`, () => {
      const parsed = TASK_DEFS[task].variables.safeParse(PLAYGROUND_SAMPLES[task]);
      expect(parsed.success, JSON.stringify(parsed.success ? null : parsed.error.issues)).toBe(true);
    });
  }
});

// The fake seam's canned flow outputs must satisfy each task's REAL output
// contract, or a fake-seam flow run silently loses its success path.
describe("canned fake outputs", () => {
  for (const [task, fn] of Object.entries(CANNED_FAKE_OUTPUTS) as [
    LlmTask,
    (u: string) => unknown,
  ][]) {
    it(`${task} canned output passes its output contract`, () => {
      const parsed = TASK_DEFS[task].output.safeParse(JSON.stringify(fn("")));
      expect(parsed.success, JSON.stringify(parsed.success ? null : parsed.error.issues)).toBe(true);
    });
  }
  it("studio_turn decline marker yields a valid content decline", () => {
    const fn = CANNED_FAKE_OUTPUTS.studio_turn;
    const out = fn ? fn(FAKE_STUDIO_DECLINE_MARKER) : null;
    const parsed = TASK_DEFS.studio_turn.output.safeParse(JSON.stringify(out));
    expect(parsed.success).toBe(true);
    expect((out as { decline: string }).decline).toBe("content");
  });
});
