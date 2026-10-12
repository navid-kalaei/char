import { describe, expect, it } from "vitest";
import { matchesAllTerms, searchTerms } from "@/lib/search-terms";
import { characterSearchFields } from "./search-text";

const echo = {
  name: "Echo",
  description: "Plain.",
  personality: "brooding sardonic",
  scenario: "a stranded zeppelin",
  identity: { age: "30", pronouns: "she/her", hook: "owes you a favour" },
  desire: { kinks: ["candlewax"], turnOns: ["velvet gloves"], turnOffs: ["loud chewing"] },
  tags: ["noir"],
  systemPrompt: "SECRETPROMPT",
  firstMessage: "GREETINGTEXT",
};
const find = (q: string) =>
  matchesAllTerms(characterSearchFields(echo).join(" ").toLowerCase(), searchTerms(q));

describe("characterSearchFields", () => {
  it.each(["echo", "plain", "sardonic", "zeppelin", "favour", "noir", "candlewax", "velvet", "chewing"])(
    "finds %s",
    (q) => expect(find(q)).toBe(true),
  );

  it("every term must match, across fields", () => {
    expect(find("brooding zeppelin velvet")).toBe(true);
    expect(find("brooding dragon")).toBe(false);
  });

  it("never reads prompt plumbing", () => {
    expect(find("secretprompt")).toBe(false);
    expect(find("greetingtext")).toBe(false);
  });

  it("tolerates a card with no optional fields", () => {
    expect(characterSearchFields({ name: "Bare", description: "", tags: [] })).toContain("Bare");
  });
});
