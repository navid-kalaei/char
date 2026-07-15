import { describe, expect, it } from "vitest";
import {
  FINAL_MARKER,
  NOTICE_MARKER,
  decodeError,
  decodeLiveText,
  decodeNotice,
  encodeError,
  encodeNotice,
  type TruncationNotice,
} from "@/lib/inference/protocol";

// The truncation-notice half of the wire contract (§11.19). The notice suffix
// is appended AFTER FINAL_MARKER + the reply; the client must (a) route it to
// decodeNotice, (b) never let it leak into the displayed reply, and (c) keep
// the error channel intact when both are present.
describe("truncation notice (§11.19)", () => {
  const notice: TruncationNotice = { model: "tiny/model", trimmed: ["message", "card", "notes"] };

  it("round-trips through encodeNotice / decodeNotice", () => {
    const acc = FINAL_MARKER + "Hello!" + encodeNotice(notice);
    expect(decodeNotice(acc)).toEqual(notice);
  });

  it("decodeLiveText strips the notice suffix from the canonical reply", () => {
    const acc = FINAL_MARKER + "Hello!" + encodeNotice(notice);
    expect(decodeLiveText(acc)).toEqual({ text: "Hello!", finalReceived: true });
  });

  it("returns null when there is no notice (the ordinary turn)", () => {
    expect(decodeNotice(FINAL_MARKER + "Hello!")).toBeNull();
    expect(decodeLiveText(FINAL_MARKER + "Hello!")).toEqual({ text: "Hello!", finalReceived: true });
  });

  it("rejects a malformed / out-of-set payload (zod boundary, rule 4)", () => {
    const raw = NOTICE_MARKER;
    expect(decodeNotice(raw + "{not json")).toBeNull();
    // "greeting" is not a TrimSource.
    expect(decodeNotice(raw + JSON.stringify({ model: "m", trimmed: ["greeting"] }))).toBeNull();
    // empty trimmed array fails the min(1).
    expect(decodeNotice(raw + JSON.stringify({ model: "m", trimmed: [] }))).toBeNull();
    // missing model fails.
    expect(decodeNotice(raw + JSON.stringify({ trimmed: ["card"] }))).toBeNull();
  });

  it("keeps the error channel clean when an error precedes a notice-bearing reply", () => {
    // Order the pump emits: [live][ERROR...][FINAL][reply][NOTICE...].
    const acc =
      "partial" + encodeError("provider_down", "the model failed") + FINAL_MARKER + "recovered" + encodeNotice(notice);
    expect(decodeError(acc)).toEqual({ code: "provider_down", message: "the model failed" });
    expect(decodeLiveText(acc)).toEqual({ text: "recovered", finalReceived: true });
    expect(decodeNotice(acc)).toEqual(notice);
  });
});
