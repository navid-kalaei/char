import { describe, expect, it } from "vitest";
import {
  FINAL_MARKER,
  NOTICE_MARKER,
  decodeError,
  decodeLiveText,
  decodeNotice,
  encodeError,
  encodeNotice,
  joinContinuation,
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

// Private turns (slice 2): the browser holds the history, so the notice tells it
// how many of the messages it sent the composer left out — the count behind
// "Earlier messages no longer fit and aren't being sent."
describe("truncation notice — omittedMessages (private turns)", () => {
  it("round-trips, and on its own is a notice worth sending", () => {
    const notice: TruncationNotice = { model: "m", trimmed: [], omittedMessages: 12 };
    expect(decodeNotice(FINAL_MARKER + "Hi" + encodeNotice(notice))).toEqual(notice);
  });

  it("rejects a non-positive or fractional count", () => {
    for (const omittedMessages of [0, -1, 1.5]) {
      expect(decodeNotice(NOTICE_MARKER + JSON.stringify({ model: "m", trimmed: [], omittedMessages }))).toBeNull();
    }
  });
});

// The ONE continue rule — the server streams the joined text, and in a private
// chat the browser joins and stores it itself.
describe("joinContinuation", () => {
  it("joins with one space, trimming the base's trailing whitespace", () => {
    expect(joinContinuation("The door creaked  \n", "open.")).toBe("The door creaked open.");
  });

  it("binds leading punctuation to the previous word", () => {
    expect(joinContinuation("She paused", ", then ran.")).toBe("She paused, then ran.");
    expect(joinContinuation("Wait", "…")).toBe("Wait…");
  });

  it("an empty base yields the continuation alone", () => {
    expect(joinContinuation("   ", "Hello")).toBe("Hello");
  });
});
