// RFC 6238 TOTP + the two-factor enrolment handshake, for suites that need a
// 2FA-enrolled user (scripts/two-factor-tests.mjs, private-chat-leak-tests.mjs and
// privacy-pass-tests.mjs each carried their own copy of this).
import crypto from "node:crypto";

function base32Decode(s) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let val = 0;
  const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) {
    const idx = A.indexOf(c);
    if (idx < 0) continue;
    val = (val << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totp(secretB32, { digits = 6, period = 30 } = {}) {
  const key = base32Decode(secretB32);
  let counter = Math.floor(Date.now() / 1000 / period);
  const buf = Buffer.alloc(8);
  for (let i = 7; i >= 0; i--) {
    buf[i] = counter & 0xff;
    counter = Math.floor(counter / 256);
  }
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16) | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, "0");
}

/** Enrol `c` (a cookie-jar client with `.fetch(path, init)`) in TOTP 2FA. Returns
 *  { ok, secret } — `secret` lets a test mint further codes. */
export async function enableTwoFactor(c, password, origin) {
  const post = (b) => ({ method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(b) });
  const res = await c.fetch("/api/auth/two-factor/enable", post({ password }));
  const j = await res.json().catch(() => ({}));
  const uri = j?.totpURI ?? j?.data?.totpURI;
  if (typeof uri !== "string") return { ok: false, secret: null };
  const u = new URL(uri);
  const secret = u.searchParams.get("secret");
  const vr = await c.fetch(
    "/api/auth/two-factor/verify-totp",
    post({ code: totp(secret, { digits: Number(u.searchParams.get("digits") || 6), period: Number(u.searchParams.get("period") || 30) }) }),
  );
  return { ok: vr.ok, secret };
}
