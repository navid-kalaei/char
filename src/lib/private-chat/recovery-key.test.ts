// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  MalformedRecoveryKeyError,
  RECOVERY_KEY_BYTES,
  formatRecoveryKey,
  parseRecoveryKey,
} from "@/lib/private-chat/recovery-key";

describe("recovery key codec", () => {
  it("encodes known vectors as dashed RFC 4648 Base32", () => {
    expect(formatRecoveryKey(new Uint8Array(16))).toBe("AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AA");
    expect(formatRecoveryKey(new Uint8Array(16).fill(0xff))).toBe("7777-7777-7777-7777-7777-7777-74");
    // RFC 4648 §10 "foobar" → MZXW6YTBOI, as the first 6 bytes of a key.
    const foobar = new Uint8Array(16);
    foobar.set(new TextEncoder().encode("foobar"));
    expect(formatRecoveryKey(foobar).replace(/-/g, "").startsWith("MZXW6YTBOI")).toBe(true);
  });

  it("round-trips random keys", () => {
    for (let i = 0; i < 200; i++) {
      const bytes = crypto.getRandomValues(new Uint8Array(RECOVERY_KEY_BYTES));
      expect(parseRecoveryKey(formatRecoveryKey(bytes))).toEqual(bytes);
    }
  });

  it("tolerates case, whitespace, missing dashes and 0/1 for O/I", () => {
    const canonical = "OIAB-CDEF-GHIJ-KLMN-OPQR-STUV-WA";
    const expected = parseRecoveryKey(canonical);
    for (const typed of [
      canonical.toLowerCase(),
      canonical.replace(/-/g, ""),
      ` ${canonical.replace(/-/g, " ")}\n`,
      "01AB-CDEF-GH1J-KLMN-0PQR-STUV-WA",
      "o-i-a-b-cdefghijklmnopqrstuvwa",
    ]) {
      expect(parseRecoveryKey(typed)).toEqual(expected);
    }
  });

  it.each([
    ["empty", ""],
    ["too short", "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-A"],
    ["too long", "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAA"],
    ["outside the alphabet", "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-A8"],
    ["punctuation", "AAAA.AAAA.AAAA.AAAA.AAAA.AAAA.AA"],
    ["non-zero padding bits", "AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AB"],
  ])("rejects %s with MalformedRecoveryKeyError", (_, input) => {
    expect(() => parseRecoveryKey(input)).toThrow(MalformedRecoveryKeyError);
  });
});
