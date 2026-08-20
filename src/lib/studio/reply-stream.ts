// Incremental extraction of the `"reply"` string field from a streaming
// studio_turn JSON output. The task's output contract is one JSON object whose
// first instructed key is "reply" — this scanner relays that string's DECODED
// content live, delta by delta, while the full JSON is still being generated.
// It is a relay, not a validator: the canonical turn still comes from the
// route's FINAL payload (parsed + zod-validated server-side), which replaces
// whatever was streamed. Pure module — no imports, unit-tested in
// reply-stream.test.ts.

const KEY = '"reply"';

/** Single-char JSON escapes (\uXXXX handled separately). */
const ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  "/": "/",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
};

/**
 * Returns a push function for raw model-output deltas; `emit` receives decoded
 * increments of the reply string as they complete. Tolerates a ```json fence
 * or any prefix before the key (it scans for `"reply"` then `:` then `"`), a
 * chunk boundary anywhere (mid-key, mid-escape, mid-\uXXXX), and holds back a
 * trailing high surrogate so no emit ever splits a surrogate pair (a lone
 * surrogate would UTF-8-encode as U+FFFD on the wire). Junk that never reaches
 * a reply string simply emits nothing — the FINAL payload corrects everything.
 */
export function createReplyExtractor(emit: (delta: string) => void): (raw: string) => void {
  type Phase = "seek-key" | "seek-colon" | "seek-quote" | "in-string" | "done";
  let phase: Phase = "seek-key";
  /** seek-key: unmatched tail (last KEY.length-1 chars); in-string: pending escape. */
  let carry = "";
  /** A held-back trailing high surrogate from the previous emit. */
  let heldSurrogate = "";

  const emitSafe = (decoded: string) => {
    let out = heldSurrogate + decoded;
    heldSurrogate = "";
    const last = out.charCodeAt(out.length - 1);
    // ponytail: hold back a trailing high surrogate until its low half arrives.
    if (last >= 0xd800 && last <= 0xdbff) {
      heldSurrogate = out.slice(-1);
      out = out.slice(0, -1);
    }
    if (out) emit(out);
  };

  return (raw: string) => {
    if (phase === "done" || !raw) return;
    let text = carry + raw;
    carry = "";
    let i = 0;

    if (phase === "seek-key") {
      const idx = text.indexOf(KEY);
      if (idx === -1) {
        carry = text.slice(-(KEY.length - 1));
        return;
      }
      phase = "seek-colon";
      i = idx + KEY.length;
    }

    while (i < text.length) {
      const ch = text[i];
      if (ch === undefined) break;
      if (phase === "seek-colon") {
        if (/\s/.test(ch)) {
          i += 1;
        } else if (ch === ":") {
          phase = "seek-quote";
          i += 1;
        } else {
          // `"reply"` matched inside some other value — not the key. Bail to
          // done rather than mis-relay; FINAL still delivers the real text.
          phase = "done";
          return;
        }
      } else if (phase === "seek-quote") {
        if (/\s/.test(ch)) {
          i += 1;
        } else if (ch === '"') {
          phase = "in-string";
          i += 1;
        } else {
          phase = "done"; // reply: null or a non-string — nothing to relay
          return;
        }
      } else if (phase === "in-string") {
        // Decode as much of the string as this chunk completes.
        let decoded = "";
        while (i < text.length) {
          const c = text[i];
          if (c === undefined) break;
          if (c === '"') {
            phase = "done";
            i += 1;
            break;
          }
          if (c === "\\") {
            const esc = text[i + 1];
            if (esc === undefined) {
              carry = text.slice(i); // escape split across chunks
              i = text.length;
              break;
            }
            if (esc === "u") {
              const hex = text.slice(i + 2, i + 6);
              if (hex.length < 4) {
                carry = text.slice(i);
                i = text.length;
                break;
              }
              const code = Number.parseInt(hex, 16);
              decoded += Number.isNaN(code) ? "" : String.fromCharCode(code);
              i += 6;
            } else {
              decoded += ESCAPES[esc] ?? esc;
              i += 2;
            }
          } else {
            decoded += c;
            i += 1;
          }
        }
        if (decoded) emitSafe(decoded);
        if (phase !== "in-string") return;
      }
    }
  };
}
