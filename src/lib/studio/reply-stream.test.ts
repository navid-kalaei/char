import { describe, expect, it } from "vitest";
import { createReplyExtractor } from "@/lib/studio/reply-stream";

/** Run the extractor over `chunks` and return the concatenated emits. */
function run(chunks: string[]): { text: string; emits: string[] } {
  const emits: string[] = [];
  const push = createReplyExtractor((d) => emits.push(d));
  for (const c of chunks) push(c);
  return { text: emits.join(""), emits };
}

/** Split a string into chunks of size n — chunk boundaries land everywhere. */
function chunked(s: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

const TURN = JSON.stringify({
  reply: 'Making a moonlit portrait — she said "hold still".\nOne moment…',
  imagePrompt: "1girl, moonlight",
  style: "anime",
  orientation: "portrait",
  chips: ["make it a close-up", 'try a "reply" in the rain'],
  decline: null,
});
const REPLY = 'Making a moonlit portrait — she said "hold still".\nOne moment…';

describe("createReplyExtractor", () => {
  it("extracts the decoded reply from one whole chunk", () => {
    expect(run([TURN]).text).toBe(REPLY);
  });

  it("is chunk-boundary independent (every split size gives the same text)", () => {
    for (const n of [1, 2, 3, 5, 7, 11]) {
      expect(run(chunked(TURN, n)).text).toBe(REPLY);
    }
  });

  it("stops at the closing quote — later fields never leak", () => {
    const { text } = run(chunked(TURN, 4));
    expect(text).not.toContain("imagePrompt");
    expect(text).not.toContain("close-up");
  });

  it("tolerates a markdown fence and leading prose", () => {
    expect(run(["```json\n", TURN, "\n```"]).text).toBe(REPLY);
  });

  it("decodes \\uXXXX escapes, including a surrogate pair split across chunks", () => {
    const json = '{"reply":"hi \\ud83d\\ude00 there"}';
    for (const n of [1, 3, 6]) {
      const { text, emits } = run(chunked(json, n));
      expect(text).toBe("hi 😀 there");
      // No emit may end in a lone high surrogate (it would wire-encode as U+FFFD).
      for (const e of emits) {
        const last = e.charCodeAt(e.length - 1);
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
      }
    }
  });

  it("emits nothing for a null reply or reply-less output", () => {
    expect(run(['{"reply": null, "chips": []}']).text).toBe("");
    expect(run(['{"chips": ["a"]}']).text).toBe("");
    expect(run(["plain prose, no JSON at all"]).text).toBe("");
  });

  it("whitespace around the colon and value is fine", () => {
    expect(run(['{ "reply" :   "ok then" }']).text).toBe("ok then");
  });
});
