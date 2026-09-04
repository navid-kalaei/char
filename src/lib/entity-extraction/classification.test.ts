import { describe, expect, it } from "vitest";
import { classifyExtraction, dropEchoes, firstRepeatedName } from "@/lib/entity-extraction/classification";
import type { EntityUpsert, MemoryEntity } from "@/lib/memory/chat-memory-entities";

const fact = (name: string): EntityUpsert => ({ type: "fact", name, description: name, op: "upsert" });

describe("length-truncated extraction: loop vs cut", () => {
  it("a genuine cut (all names unique) stays a held truncation with the recovered objects", () => {
    const r = classifyExtraction("length", null, [fact("A"), fact("B")]);
    expect(r).toMatchObject({ outcome: "failed", reason: "truncation" });
    expect(r.upserts).toHaveLength(2);
  });
  it("a repeated name means the model looped: the unique prefix commits as extracted", () => {
    const r = classifyExtraction("length", null, [fact("A"), fact("B"), fact("C"), fact(" a "), fact("B")]);
    expect(r).toMatchObject({ outcome: "extracted", reason: null });
    expect(r.upserts.map((u) => u.name)).toEqual(["A", "B", "C"]);
  });
  it("firstRepeatedName is -1 without repeats and case/whitespace-insensitive with them", () => {
    expect(firstRepeatedName([fact("x"), fact("y")])).toBe(-1);
    expect(firstRepeatedName([fact("x"), fact("X ")])).toBe(1);
    expect(firstRepeatedName([])).toBe(-1);
  });
});

const stored = (name: string, description: string, state = "heightened"): MemoryEntity =>
  ({ name, description, state, type: "fact" }) as unknown as MemoryEntity;
const roster = [stored("Vera's fear", "heightened"), stored("Vera's cuffs", "on her wrists")];
const echo = (name: string, description: string, state = "heightened"): EntityUpsert => ({ type: "fact", name, description, state, op: "upsert" });

describe("roster echoes", () => {
  it("drops an unchanged restatement, keeps a changed one and an unknown one", () => {
    const kept = dropEchoes(
      [echo("Vera's fear", "heightened"), echo("Vera's cuffs", "removed", "off"), echo("Joren", "a sergeant")],
      roster
    );
    expect(kept.map((u) => u.name)).toEqual(["Vera's cuffs", "Joren"]);
  });
  it("a length cut made only of echoes is 'empty', not a held truncation", () => {
    const r = classifyExtraction("length", null, [echo("Vera's fear", "heightened"), echo("vera's cuffs", "on her wrists")], roster);
    expect(r).toMatchObject({ outcome: "empty", reason: null });
  });
  it("a length cut with one echo and one new fact is still a genuine truncation, keeping the new fact", () => {
    const r = classifyExtraction("length", null, [echo("Vera's fear", "heightened"), echo("Joren", "a sergeant")], roster);
    expect(r).toMatchObject({ outcome: "failed", reason: "truncation" });
    expect(r.upserts.map((u) => u.name)).toEqual(["Joren"]);
  });
  it("a clean response made only of echoes is 'empty'", () => {
    const r = classifyExtraction("stop", { upserts: [echo("Vera's fear", "heightened")], status: "ok", scene: null }, [], roster);
    expect(r.outcome).toBe("empty");
  });
});
