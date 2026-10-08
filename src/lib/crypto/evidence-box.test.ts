// The evidence box (evidence-box.ts): sealed bytes round-trip, are NOT the
// plaintext, fail loudly under the wrong key, and the key is validated strictly.
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { evidenceKeyId, evidenceKeyProblems, openEvidence, sealEvidence } from "@/lib/crypto/evidence-box";

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");

afterEach(() => vi.unstubAllEnvs());

describe("evidence box", () => {
  it("round-trips, and the sealed form contains no run of the plaintext", () => {
    vi.stubEnv("CHAR_QUARANTINE_KEY", KEY_A);
    const plain = Buffer.concat([Buffer.from("\x89PNG-marker-"), randomBytes(256)]);
    const sealed = sealEvidence(plain);
    expect(sealed.includes(plain.subarray(0, 16))).toBe(false);
    expect(openEvidence(sealed).equals(plain)).toBe(true);
    // Fresh IV per seal: the same plaintext never seals to the same bytes.
    expect(sealEvidence(plain).equals(sealed)).toBe(false);
  });

  it("the wrong key fails loudly (GCM auth), and the key id tells the keys apart", () => {
    vi.stubEnv("CHAR_QUARANTINE_KEY", KEY_A);
    const sealed = sealEvidence(Buffer.from("evidence"));
    const idA = evidenceKeyId();
    vi.stubEnv("CHAR_QUARANTINE_KEY", KEY_B);
    expect(() => openEvidence(sealed)).toThrow();
    expect(evidenceKeyId()).not.toBe(idA);
    expect(idA).toMatch(/^[0-9a-f]{16}$/);
  });

  it("a tampered blob or an unknown version is refused", () => {
    vi.stubEnv("CHAR_QUARANTINE_KEY", KEY_A);
    const sealed = sealEvidence(Buffer.from("evidence"));
    const flipped = Buffer.from(sealed);
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 0xff;
    expect(() => openEvidence(flipped)).toThrow();
    const wrongVersion = Buffer.from(sealed);
    wrongVersion[0] = 0x02;
    expect(() => openEvidence(wrongVersion)).toThrow(/unknown version/);
  });

  it("the key is strict: blank, short, and paste artifacts are problems", () => {
    for (const bad of ["", "   ", Buffer.alloc(16).toString("base64"), `${KEY_A} `.trim() + "x", `"${KEY_A}"`]) {
      vi.stubEnv("CHAR_QUARANTINE_KEY", bad);
      expect(evidenceKeyProblems().length, JSON.stringify(bad)).toBe(1);
    }
    vi.stubEnv("CHAR_QUARANTINE_KEY", KEY_A);
    expect(evidenceKeyProblems()).toEqual([]);
  });
});
