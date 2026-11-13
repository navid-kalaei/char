import { describe, expect, it } from "vitest";
import { AppSettingsSchema, SettingsPatchSchema } from "./settings-schema";

// The PUT /api/settings body. A one-knob save must parse to ONE key: under
// Zod 4 `.partial()` kept every `.default()`, so `{ creatorAutoBuild: true }`
// came back as the whole doc at defaults and writeSettings' merge reset the
// user's task bindings, favourites and creator cap on every pill tap.
describe("SettingsPatchSchema — a partial stays partial", () => {
  it("parses a one-knob save to exactly that knob", () => {
    expect(SettingsPatchSchema.parse({ creatorAutoBuild: true })).toEqual({ creatorAutoBuild: true });
    expect(SettingsPatchSchema.parse({ creatorMaxSuggestions: 4 })).toEqual({ creatorMaxSuggestions: 4 });
  });

  it("privacyPassReminders: defaults true, and a one-knob save touches nothing else", () => {
    expect(AppSettingsSchema.parse({}).privacyPassReminders).toBe(true);
    expect(SettingsPatchSchema.parse({ privacyPassReminders: false })).toEqual({ privacyPassReminders: false });
  });

  it("keeps a nested connection patch partial too", () => {
    expect(SettingsPatchSchema.parse({ connection: { model: "x" } })).toEqual({ connection: { model: "x" } });
  });

  it("an empty body is an empty patch", () => {
    expect(SettingsPatchSchema.parse({})).toEqual({});
  });

  it("still rejects a wrong-typed value and strips unknown keys", () => {
    expect(SettingsPatchSchema.safeParse({ creatorAutoBuild: "yes" }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ creatorMaxSuggestions: 5 }).success).toBe(false);
    expect(SettingsPatchSchema.parse({ nope: 1, creatorAutoBuild: false })).toEqual({ creatorAutoBuild: false });
  });

  it("covers every settings key — none silently dropped from the patch", () => {
    expect(Object.keys(SettingsPatchSchema.shape).sort()).toEqual(Object.keys(AppSettingsSchema.shape).sort());
  });
});
