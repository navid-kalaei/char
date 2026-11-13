import { describe, expect, it } from "vitest";
import {
  ENVELOPE_MIN_BYTES,
  ENVELOPE_PREFIX,
  ENVELOPE_VERSION,
  EnvelopeSchema,
  MAX_ENVELOPE_CHARS,
  isEnvelope,
} from "@/lib/private-chat/envelope";

function envelope(bytes: number[], version = ENVELOPE_VERSION): string {
  return ENVELOPE_PREFIX + btoa(String.fromCharCode(version, ...bytes));
}
const header = Array.from({ length: ENVELOPE_MIN_BYTES - 1 }, (_, i) => i);

describe("isEnvelope", () => {
  it("accepts a minimal and a longer envelope", () => {
    expect(isEnvelope(envelope(header))).toBe(true);
    expect(isEnvelope(envelope([...header, 1, 2, 3, 4, 5]))).toBe(true);
  });

  it("refuses plaintext, a bare prefix, and the server-side enc:v1 format", () => {
    expect(isEnvelope("hello")).toBe(false);
    expect(isEnvelope(ENVELOPE_PREFIX)).toBe(false);
    expect(isEnvelope("enc:v1:" + btoa("x".repeat(40)))).toBe(false);
    expect(isEnvelope(42)).toBe(false);
  });

  it("refuses a body too short to hold version + iv + tag", () => {
    expect(isEnvelope(envelope(header.slice(0, -1)))).toBe(false);
  });

  it("refuses a wrong version byte", () => {
    expect(isEnvelope(envelope(header, 1))).toBe(false);
  });

  it("refuses non-base64 and badly padded bodies", () => {
    expect(isEnvelope(ENVELOPE_PREFIX + "not base64!!" + "A".repeat(40))).toBe(false);
    expect(isEnvelope(envelope(header) + "A")).toBe(false);
  });

  it("refuses plaintext smuggled after a valid-looking prefix", () => {
    expect(isEnvelope(`${ENVELOPE_PREFIX}the user's secret message, in the clear`)).toBe(false);
  });

  it("is bounded: an otherwise valid envelope over the ceiling is refused", () => {
    // Bodies that are valid base64 of the right version with no padding — the
    // ONLY thing wrong with the long one is its length. (Built with repeat():
    // spreading ~400k bytes into fromCharCode overflows the call stack.)
    const sized = (payloadBytes: number) =>
      ENVELOPE_PREFIX + btoa(String.fromCharCode(ENVELOPE_VERSION) + "\u0007".repeat(payloadBytes));
    expect(isEnvelope(sized(2 + 3 * 100))).toBe(true);
    const over = sized(2 + 3 * Math.ceil(MAX_ENVELOPE_CHARS / 4));
    expect(over.length).toBeGreaterThan(MAX_ENVELOPE_CHARS);
    expect(isEnvelope(over)).toBe(false);
  });
});

describe("EnvelopeSchema", () => {
  it("parses an envelope and rejects plaintext", () => {
    expect(EnvelopeSchema.safeParse(envelope(header)).success).toBe(true);
    expect(EnvelopeSchema.safeParse("plain").success).toBe(false);
  });
});
