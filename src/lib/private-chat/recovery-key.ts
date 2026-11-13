// The private-chat RECOVERY KEY codec: 128 random bits, shown to the user once,
// that independently unwraps their master key (docs/roadmap/engineering/
// private-encrypted-chats.md §5.4). Pure; no crypto, no I/O. The key is
// generated in `crypto.ts` (`enrol`, `rewrapMasterKey`) and never leaves the
// browser — this module only turns its bytes into text and back.
//
// Display: RFC 4648 Base32 (A–Z, 2–7), no padding, upper-case, dashes every 4
// characters. 128 bits is 26 symbols, so the last group is 2 characters long:
//
//   ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ
//
// Parsing is tolerant of what a human does when copying it off paper:
//   - case is ignored;
//   - spaces, tabs, newlines and dashes anywhere are ignored;
//   - `0` reads as `O` and `1` reads as `I` (neither digit is in the alphabet).
// It is NOT tolerant of `8`/`9` or anything else outside the alphabet, and
// `L` stays `L` — it IS a symbol, so a lower-case `l` meant as `I` cannot be
// told apart and will surface as a wrong key, not a malformed one.
// The 2 spare bits of the last symbol must be zero (canonical form); a key
// whose last symbol violates that is malformed, so exactly one string (modulo
// the tolerances above) parses to each key.
// ponytail: no checksum — a typo inside the alphabet reads as "wrong recovery
// key" (`WrongSecretError`), not "typo". Add a short checksum group if support
// load shows people can't tell the two apart.

export const RECOVERY_KEY_BYTES = 16;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BITS_PER_SYMBOL = 5;
const BITS_PER_BYTE = 8;
/** 26 for a 128-bit key. */
export const RECOVERY_KEY_SYMBOLS = Math.ceil((RECOVERY_KEY_BYTES * BITS_PER_BYTE) / BITS_PER_SYMBOL);
const GROUP = 4;

/** The input is not a recovery key at all (wrong length or characters).
 *  Thrown before any key derivation, so the UI can say "check what you typed"
 *  rather than "wrong key". */
export class MalformedRecoveryKeyError extends Error {
  constructor() {
    super("That is not a valid recovery key.");
    this.name = "MalformedRecoveryKeyError";
  }
}

/** Render key bytes as the dashed Base32 string the user writes down. */
export function formatRecoveryKey(bytes: Uint8Array): string {
  if (bytes.length !== RECOVERY_KEY_BYTES) throw new RangeError("recovery key must be 16 bytes");
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << BITS_PER_BYTE) | b;
    bits += BITS_PER_BYTE;
    while (bits >= BITS_PER_SYMBOL) {
      bits -= BITS_PER_SYMBOL;
      out += ALPHABET.charAt((acc >>> bits) & 0x1f);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET.charAt((acc << (BITS_PER_SYMBOL - bits)) & 0x1f);
  return (out.match(new RegExp(`.{1,${GROUP}}`, "g")) ?? []).join("-");
}

/** Parse what the user typed back into the 16 key bytes, or throw
 *  `MalformedRecoveryKeyError`. The caller zeroes the returned buffer. */
export function parseRecoveryKey(input: string): Uint8Array<ArrayBuffer> {
  const symbols = input.toUpperCase().replace(/[\s-]/g, "").replace(/0/g, "O").replace(/1/g, "I");
  if (symbols.length !== RECOVERY_KEY_SYMBOLS || !/^[A-Z2-7]+$/.test(symbols)) {
    throw new MalformedRecoveryKeyError();
  }
  const out = new Uint8Array(RECOVERY_KEY_BYTES);
  let acc = 0;
  let bits = 0;
  let i = 0;
  for (const ch of symbols) {
    acc = (acc << BITS_PER_SYMBOL) | ALPHABET.indexOf(ch);
    bits += BITS_PER_SYMBOL;
    if (bits >= BITS_PER_BYTE) {
      bits -= BITS_PER_BYTE;
      out[i++] = (acc >>> bits) & 0xff;
    }
    acc &= (1 << bits) - 1;
  }
  // The leftover bits are padding and must be zero (canonical encoding).
  if (acc !== 0) throw new MalformedRecoveryKeyError();
  return out;
}
