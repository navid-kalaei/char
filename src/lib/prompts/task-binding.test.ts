import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CharModel } from "@/lib/billing/char-catalog";
import { TASK_DEFS } from "@/lib/prompts/tasks";
import {
  BYOK_RUN_MODEL_PREFIX,
  byokRunModelLabel,
  connectionForByok,
  resolveTaskExecution,
} from "@/lib/prompts/task-binding";
import { AppSettingsSchema, DEFAULT_SETTINGS } from "@/lib/settings/settings-schema";
import type { AppSettings } from "@/lib/settings/settings-schema";

// The only DB touch in the resolver is the BYOK secret check — mock it; every
// catalog read goes through the injected `resolveModel` seam.
vi.mock("@/lib/connection/secrets", () => ({
  hasSecret: vi.fn(async () => true),
}));
import { hasSecret } from "@/lib/connection/secrets";

function model(partial: Partial<CharModel> & { id: string }): CharModel {
  return {
    name: partial.id,
    description: "",
    enabled: true,
    showToUsers: true,
    price: { inputPerMillion: 1, outputPerMillion: 1 },
    backends: [{ credential: "c", model: `real/${partial.id}`, priority: 1 }],
    ...partial,
  };
}

function settingsWith(bindings: Record<string, { source: string; model: string }>): AppSettings {
  return { ...DEFAULT_SETTINGS, taskBindings: bindings };
}

const catalog: Record<string, CharModel> = {
  "char-prime": model({ id: "char-prime" }),
  "char-concept": model({ id: "char-concept", showToUsers: false }),
  "char-screen": model({ id: "char-screen", showToUsers: false }),
  "char-dead": model({ id: "char-dead", enabled: false }),
};
const resolveModel = async (id: string) => catalog[id] ?? null;

const WAND = TASK_DEFS.enhance_description; // userSelectable + byok
const SUGGESTION = TASK_DEFS.creator_suggestion; // userSelectable, NOT byok
const SCREEN = TASK_DEFS.image_screen; // neither

describe("resolveTaskExecution", () => {
  beforeEach(() => vi.mocked(hasSecret).mockResolvedValue(true));

  it("no binding → managed pin path", async () => {
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({}),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });

  it("eligible managed binding → bound model first", async () => {
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({ enhance_description: { source: "char", model: "char-prime" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec.kind).toBe("managed");
    if (exec.kind === "managed") expect(exec.bound?.id).toBe("char-prime");
  });

  it("stale binding (model disabled since bind) degrades to the pin", async () => {
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({ enhance_description: { source: "char", model: "char-dead" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });

  it("chat-hidden models are not wand-eligible (showToUsers gate)", async () => {
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({ enhance_description: { source: "char", model: "char-screen" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });

  it("creator_suggestion eligibility = the price map, NOT showToUsers", async () => {
    // char-concept is chat-hidden but in SUGGESTION_PRICES_MICRO → eligible.
    const ok = await resolveTaskExecution({
      task: "creator_suggestion",
      def: SUGGESTION,
      settings: settingsWith({ creator_suggestion: { source: "char", model: "char-concept" } }),
      userId: "u1",
      resolveModel,
    });
    expect(ok.kind).toBe("managed");
    if (ok.kind === "managed") expect(ok.bound?.id).toBe("char-concept");
    // char-screen is enabled but NOT in the map → never bindable here.
    const no = await resolveTaskExecution({
      task: "creator_suggestion",
      def: SUGGESTION,
      settings: settingsWith({ creator_suggestion: { source: "char", model: "char-screen" } }),
      userId: "u1",
      resolveModel,
    });
    expect(no).toEqual({ kind: "managed", bound: null });
  });

  it("a NON-selectable task never reads its binding (screens stay pinned)", async () => {
    const exec = await resolveTaskExecution({
      task: "image_screen",
      def: SCREEN,
      settings: settingsWith({ image_screen: { source: "char", model: "char-prime" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });

  it("BYOK binding on a byok task → byok execution with the user's connection", async () => {
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({ enhance_description: { source: "openrouter", model: "some/model" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec.kind).toBe("byok");
    if (exec.kind === "byok") {
      expect(exec.ref).toEqual({ source: "openrouter", model: "some/model" });
      expect(exec.connection.source).toBe("openrouter");
      expect(exec.connection.model).toBe("some/model");
    }
  });

  it("BYOK binding whose key was deleted falls through to the pin", async () => {
    vi.mocked(hasSecret).mockResolvedValue(false);
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({ enhance_description: { source: "openrouter", model: "some/model" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });

  it("a BYOK ref on a non-byok task (creator_suggestion) is ignored", async () => {
    const exec = await resolveTaskExecution({
      task: "creator_suggestion",
      def: SUGGESTION,
      settings: settingsWith({ creator_suggestion: { source: "openrouter", model: "some/model" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });

  it("an unknown provider in a BYOK ref is ignored", async () => {
    const exec = await resolveTaskExecution({
      task: "enhance_description",
      def: WAND,
      settings: settingsWith({ enhance_description: { source: "not-a-provider", model: "x" } }),
      userId: "u1",
      resolveModel,
    });
    expect(exec).toEqual({ kind: "managed", bound: null });
  });
});

describe("connectionForByok", () => {
  const ref = { source: "openrouter", model: "some/model" };

  it("exact (source, model) profile wins, whole bundle copied", () => {
    const s = settingsWith({});
    s.connectionProfiles = [
      {
        id: "p1",
        name: "or",
        connection: { ...s.connection, source: "openrouter", model: "some/model", temperature: 0.42 },
      },
    ];
    expect(connectionForByok(s, ref).temperature).toBe(0.42);
  });

  it("source-only profile reused with the model overridden", () => {
    const s = settingsWith({});
    s.connectionProfiles = [
      {
        id: "p1",
        name: "or",
        connection: { ...s.connection, source: "openrouter", model: "other/model", temperature: 0.7 },
      },
    ];
    const conn = connectionForByok(s, ref);
    expect(conn.model).toBe("some/model");
    expect(conn.temperature).toBe(0.7);
  });

  it("ad-hoc fallback clears stale source-specific routing fields", () => {
    const s = settingsWith({});
    s.connection = { ...s.connection, source: "custom", customUrl: "http://local:1234/v1" };
    const conn = connectionForByok(s, ref);
    expect(conn.source).toBe("openrouter");
    expect(conn.model).toBe("some/model");
    expect(conn.customUrl).toBe("");
  });
});

describe("taskBindings stored-doc normalize (settings-schema)", () => {
  it("drops malformed entries; junk keys are inert data, not errors", () => {
    const parsed = AppSettingsSchema.parse({
      taskBindings: {
        enhance_description: { source: "char", model: "char-prime" },
        broken: { source: 42 },
        "": { source: "a", model: "b" },
        alsoBroken: "nope",
      },
    });
    expect(parsed.taskBindings).toEqual({
      enhance_description: { source: "char", model: "char-prime" },
    });
  });

  it("a doc predating the field parses to an empty map", () => {
    expect(AppSettingsSchema.parse({}).taskBindings).toEqual({});
  });
});

describe("byokRunModelLabel", () => {
  it("prefixes so analytics can never mistake it for a catalog id", () => {
    expect(byokRunModelLabel({ source: "openrouter", model: "a/b" })).toBe(
      `${BYOK_RUN_MODEL_PREFIX}openrouter/a/b`,
    );
  });
});
