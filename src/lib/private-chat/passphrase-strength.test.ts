import { describe, expect, it } from "vitest";
import { MIN_PASSPHRASE_LENGTH, scorePassphrase } from "@/lib/private-chat/passphrase-strength";

describe("scorePassphrase", () => {
  it.each([
    ["", 0],
    ["Tr0ub4dor&3", 1], // short, whatever its mix
    ["password", 1],
    ["Charlotte1987!", 1], // name + year + symbol
    ["Summer2024Paris!", 1], // season + year + place + symbol
    ["Password123456!", 1], // common word + digits
    ["iloveyou2024!!", 1],
    ["Lantern1987Zebra2024", 1], // two words + two years
    ["Supercalifragilisticexpialidocious1!", 1], // long, but still word + digit + symbol
    ["correct horse battery staple", 0], // famous — in every cracking list
    ["CorrectHorseBatteryStaple!", 0],
    ["aaaaaaaaaaaaaaaa", 0], // one character repeated
    ["Xq7!Xq7!Xq7!Xq7!", 0], // a strong-looking chunk, repeated
    ["abcdefghijklmnopqrst", 1], // a sequence
    ["12345678901234567890", 1], // digits in order
    ["qwertyuiopasdfghjklz", 1], // keyboard walk
    ["G7#vq2!Lm9@x", 2], // short random: neither 4 words nor 20 chars
    ["summer winter spring autumn", 2], // four words, all guessable
    ["john paris 1987 march london", 2],
  ])("rejects %j (score ≤ %i)", (p, max) => {
    const r = scorePassphrase(p);
    expect(r.acceptable).toBe(false);
    expect(r.score).toBeLessThanOrEqual(max);
    expect(r.hint).not.toBe("");
  });

  it.each([
    ["zebra lantern quiet orbit", 3], // four random words
    ["ZebraLanternQuietOrbit", 3], // camel-cased
    ["velvet-cactus-ember-mosaic-fjord", 4],
    ["q8#Vz!m2Lp@7xR$k9wT^bN", 4], // 22 random characters
    ["q8Vzm2Lpx7Rk9wTbNa4cJ", 3], // 21 random, no symbols: short letter runs are not words
  ])("accepts %j (score ≥ %i)", (p, min) => {
    const r = scorePassphrase(p);
    expect(r.acceptable).toBe(true);
    expect(r.score).toBeGreaterThanOrEqual(min);
  });

  it("never accepts anything under the minimum length", () => {
    const p = "q8#Vz!m2Lp@7xR$k9wT^bN".slice(0, MIN_PASSPHRASE_LENGTH - 1);
    const r = scorePassphrase(p);
    expect(r.acceptable).toBe(false);
    expect(r.hint).toContain(String(MIN_PASSPHRASE_LENGTH));
  });
});
