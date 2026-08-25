import { describe, expect, it } from "vitest";
import {
  JOB_KINDS,
  JOB_LIFECYCLE_EVENTS,
  JOB_REASONS,
  jobEventProps,
  taskFailureToReason,
} from "@/lib/analytics/job-events";
import { CLIENT_EVENTS, EVENT_PROPS } from "@/lib/analytics/analytics-events";
import { TASK_FAILURE_CODES } from "@/lib/prompts/tasks";

describe("job-events contract", () => {
  it("maps EVERY TaskFailureCode to a closed JobReason", () => {
    // The switch is compile-checked exhaustive (assertNever); this pins the
    // runtime half so a bad merge can't ship a throw on a hot path.
    for (const code of TASK_FAILURE_CODES) {
      const reason = taskFailureToReason(code);
      expect(JOB_REASONS).toContain(reason);
    }
  });

  it("accepts the canonical props shape and rejects an unknown kind", () => {
    const good = jobEventProps.safeParse({
      kind: "studio_turn",
      job_id: "t1",
      reason: "zero_balance",
      duration_ms: 12,
      chat_id: "c1",
    });
    expect(good.success).toBe(true);
    const bad = jobEventProps.safeParse({ kind: "not_a_kind" });
    expect(bad.success).toBe(false);
  });

  // Drift guards (fragility rule 5): the names, the store schemas, and the
  // client allowlist must stay derived from the ONE declaration.
  it("every lifecycle event has a props schema in the analytics store", () => {
    for (const name of JOB_LIFECYCLE_EVENTS) {
      expect(EVENT_PROPS[name]).toBe(jobEventProps);
    }
  });

  it("only job_canceled is client-emittable — server phases are not forgeable", () => {
    expect(CLIENT_EVENTS.has("job_canceled")).toBe(true);
    for (const name of JOB_LIFECYCLE_EVENTS) {
      if (name !== "job_canceled") expect(CLIENT_EVENTS.has(name)).toBe(false);
    }
  });

  it("kinds and reasons are non-empty closed sets", () => {
    expect(JOB_KINDS.length).toBeGreaterThan(0);
    expect(JOB_REASONS.length).toBeGreaterThan(0);
  });
});
