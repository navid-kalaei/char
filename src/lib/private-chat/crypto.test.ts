// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import {
  DecryptError,
  KDF_ITERATIONS,
  WrongSecretError,
  createChatKey,
  enrol,
  openChatKey,
  openText,
  rewrapMasterKey,
  sealText,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type TextBinding,
} from "@/lib/private-chat/crypto";
import { createDecipheriv, hkdfSync, pbkdf2Sync } from "node:crypto";
import {
  ENVELOPE_IV_BYTES,
  ENVELOPE_PREFIX,
  ENVELOPE_TAG_BYTES,
  ENVELOPE_VERSION,
} from "@/lib/private-chat/envelope";
import {
  MalformedRecoveryKeyError,
  formatRecoveryKey,
  parseRecoveryKey,
} from "@/lib/private-chat/recovery-key";
import {
  PBKDF2_MIN_ITERATIONS,
  UserCryptoEnrolSchema,
  UserCryptoRecordSchema,
  UserCryptoRewrapSchema,
  type UserCryptoEnrol,
  type UserCryptoRecord,
  type UserCryptoRewrap,
} from "@/lib/private-chat/user-crypto-schema";

// PBKDF2 at 600k iterations is the production cost on purpose; one enrolment
// is shared and each full-strength derivation below is there for a reason.
const SLOW = 60_000;
const PASS = "correct horse battery staple caf\u00e9 ✓"; // NFC é

let record: UserCryptoEnrol;
/** The record as GET returns it: no proofs, plus a version. */
let stored: UserCryptoRecord;
let recoveryKey: string;
let masterKey: CryptoKey;
let dek: CryptoKey;
let wrappedDek: string;

beforeAll(async () => {
  ({ record, recoveryKey, masterKey } = await enrol(PASS));
  ({ dek, wrappedDek } = await createChatKey(masterKey));
  const { authProof: _a, recoveryAuthProof: _r, ...asStored } = record;
  stored = UserCryptoRecordSchema.parse({ ...asStored, version: 3 });
}, SLOW);

/** What the server does with a PATCH: replace the wrap fields it carries. */
function applyRewrap(base: UserCryptoRecord, rewrap: UserCryptoRewrap): UserCryptoRecord {
  return {
    ...base,
    kdf: rewrap.kdf,
    kdfParams: rewrap.kdfParams,
    salt: rewrap.salt,
    wrappedMasterKey: rewrap.wrappedMasterKey,
    recoveryWrappedMasterKey: rewrap.recoveryWrappedMasterKey ?? base.recoveryWrappedMasterKey,
  };
}

// ── node:crypto as an independent implementation of the spec ──────────────
const LABEL = {
  kek: "char/kek/v1",
  auth: "char/auth/v1",
  recoveryKek: "char/recovery-kek/v1",
  recoveryAuth: "char/recovery-auth/v1",
};
const hkdf = (ikm: Uint8Array, info: string) => Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, 32));
const aad = (parts: string[]) =>
  Buffer.concat(
    parts.map((text) => {
      const utf8 = Buffer.from(text, "utf8");
      const len = Buffer.alloc(4);
      len.writeUInt32BE(utf8.length);
      return Buffer.concat([len, utf8]);
    }),
  );
const body = (envelope: string) => Buffer.from(envelope.slice(ENVELOPE_PREFIX.length), "base64");
/** Open an envelope with raw key bytes and the spec's AAD. */
function nodeOpen(key: Uint8Array, envelope: string, aadParts: string[]): Buffer {
  const b = body(envelope);
  const tagAt = 1 + ENVELOPE_IV_BYTES;
  const ctAt = tagAt + ENVELOPE_TAG_BYTES;
  const d = createDecipheriv("aes-256-gcm", key, b.subarray(1, tagAt));
  d.setAAD(aad(aadParts));
  d.setAuthTag(b.subarray(tagAt, ctAt));
  return Buffer.concat([d.update(b.subarray(ctAt)), d.final()]);
}
const ivOf = (envelope: string) => body(envelope).subarray(1, 1 + ENVELOPE_IV_BYTES);

const msg = (chatRef: string, messageId: string): TextBinding => ({ chatRef, kind: "message", messageId });

/** Flip one bit of the decoded envelope body at `offset`. */
function tamper(envelope: string, offset: number): string {
  const b = Buffer.from(envelope.slice(ENVELOPE_PREFIX.length), "base64");
  b.writeUInt8((b.readUInt8(offset) ^ 0x01) & 0xff, offset);
  return ENVELOPE_PREFIX + b.toString("base64");
}

async function expectNotExportable(key: CryptoKey) {
  expect(key.extractable).toBe(false);
  await expect(crypto.subtle.exportKey("raw", key)).rejects.toThrow();
}

describe("enrol", () => {
  it("produces the PUT body the server schema accepts, at the production KDF cost", () => {
    expect(UserCryptoEnrolSchema.safeParse(record).success).toBe(true);
    expect(KDF_ITERATIONS).toBe(PBKDF2_MIN_ITERATIONS);
    expect(record.kdfParams.iterations).toBe(PBKDF2_MIN_ITERATIONS);
    expect(Object.keys(record).sort()).toEqual([
      "authProof",
      "kdf",
      "kdfParams",
      "recoveryAuthProof",
      "recoveryWrappedMasterKey",
      "salt",
      "wrappedMasterKey",
    ]);
  });

  it("derives KEKs and proofs exactly as specified (known answer via node:crypto, real iterations)", async () => {
    const stretched = pbkdf2Sync(
      Buffer.from(PASS.normalize("NFC"), "utf8"),
      Buffer.from(record.salt, "base64"),
      PBKDF2_MIN_ITERATIONS,
      32,
      "sha256",
    );
    const kek = hkdf(stretched, LABEL.kek);
    const proof = Buffer.from(record.authProof, "base64");
    expect(hkdf(stretched, LABEL.auth).equals(proof)).toBe(true);

    // The whole chain opens with node:crypto: KEK → master key → chat key → text.
    const mk = nodeOpen(kek, record.wrappedMasterKey, ["char/wrap/master-key/v1"]);
    const dekBytes = nodeOpen(mk, wrappedDek, ["char/wrap/chat-key/v1"]);
    const sealed = await sealText(dek, msg("c", "m"), "chain");
    expect(nodeOpen(dekBytes, sealed, ["char/text/v1", "message", "c", "m"]).toString("utf8")).toBe("chain");

    const rbytes = parseRecoveryKey(recoveryKey);
    const rproof = Buffer.from(record.recoveryAuthProof, "base64");
    expect(hkdf(rbytes, LABEL.recoveryAuth).equals(rproof)).toBe(true);
    const rkek = hkdf(rbytes, LABEL.recoveryKek);
    expect(nodeOpen(rkek, record.recoveryWrappedMasterKey, ["char/wrap/master-key/v1"]).equals(mk)).toBe(true);

    // A proof is its own value: not equal to, a prefix of, or inside anything
    // key-bearing that can be observed.
    expect(proof.equals(rproof)).toBe(false);
    const observable = [kek, rkek, mk, dekBytes, stretched, body(record.wrappedMasterKey), body(record.recoveryWrappedMasterKey), body(wrappedDek)];
    for (const p of [proof, rproof]) {
      for (const v of observable) {
        expect(v.subarray(0, 8).equals(p.subarray(0, 8))).toBe(false);
        expect(v.indexOf(p.subarray(0, 8))).toBe(-1);
      }
    }
  }, SLOW);

  it("draws a fresh IV for every wrap", async () => {
    const other = await createChatKey(masterKey);
    const ivs = [record.wrappedMasterKey, record.recoveryWrappedMasterKey, wrappedDek, other.wrappedDek].map(ivOf);
    expect(new Set(ivs.map((iv) => iv.toString("hex"))).size).toBe(ivs.length);
  });

  it("puts no secret in the record, in any encoding", () => {
    const json = JSON.stringify(record);
    const recoveryCompact = recoveryKey.replace(/-/g, "");
    for (const secret of [PASS, recoveryKey, recoveryCompact]) {
      const utf8 = Buffer.from(secret, "utf8");
      for (const form of [secret, secret.toLowerCase(), utf8.toString("base64"), utf8.toString("hex")]) {
        expect(json).not.toContain(form);
      }
    }
    const rbytes = Buffer.from(parseRecoveryKey(recoveryKey));
    for (const form of [rbytes.toString("base64"), rbytes.toString("hex")]) expect(json).not.toContain(form);
    expect(recoveryKey).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){5}-[A-Z2-7]{2}$/);
  });

  it("returns non-extractable master and chat keys", async () => {
    await expectNotExportable(masterKey);
    await expectNotExportable(dek);
    await expectNotExportable(await openChatKey(masterKey, wrappedDek));
  });
});

describe("unlock", () => {
  it("the passphrase (in any Unicode normal form) yields a master key that opens existing chat keys", async () => {
    const mk = await unlockWithPassphrase(stored, PASS.normalize("NFD"));
    await expectNotExportable(mk);
    const reopened = await openChatKey(mk, wrappedDek);
    const sealed = await sealText(dek, { chatRef: "c", kind: "title" }, "hi");
    expect(await openText(reopened, { chatRef: "c", kind: "title" }, sealed)).toBe("hi");
  }, SLOW);

  it("a wrong passphrase is WrongSecretError", async () => {
    await expect(unlockWithPassphrase(stored, PASS + " ")).rejects.toBeInstanceOf(WrongSecretError);
  }, SLOW);

  it("the salt matters: the right passphrase with another salt does not unlock", async () => {
    const otherSalt = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
    await expect(unlockWithPassphrase({ ...stored, salt: otherSalt }, PASS)).rejects.toBeInstanceOf(
      WrongSecretError,
    );
  }, SLOW);

  it("the recovery key (typed sloppily) opens a chat key created under the passphrase", async () => {
    const mk = await unlockWithRecoveryKey(stored, ` ${recoveryKey.toLowerCase().replace(/-/g, " ")} `);
    await expectNotExportable(mk);
    const reopened = await openChatKey(mk, wrappedDek);
    const sealed = await sealText(reopened, msg("c", "m"), "via recovery");
    expect(await openText(dek, msg("c", "m"), sealed)).toBe("via recovery");
  });

  it("a wrong recovery key is the same WrongSecretError; a malformed one is caught first", async () => {
    const other = formatRecoveryKey(crypto.getRandomValues(new Uint8Array(16)));
    await expect(unlockWithRecoveryKey(stored, other)).rejects.toBeInstanceOf(WrongSecretError);
    await expect(unlockWithRecoveryKey(stored, "not-a-key")).rejects.toBeInstanceOf(MalformedRecoveryKeyError);
  });

  it("a tampered wrap is WrongSecretError, never a raw OperationError", async () => {
    const bad = { ...stored, recoveryWrappedMasterKey: tamper(stored.recoveryWrappedMasterKey, 40) };
    await expect(unlockWithRecoveryKey(bad, recoveryKey)).rejects.toBeInstanceOf(WrongSecretError);
  });
});

describe("sealText / openText", () => {
  const bindings: TextBinding[] = [msg("chat-1", "msg-1"), { chatRef: "chat-1", kind: "title" }, { chatRef: "chat-1", kind: "note" }];

  it.each(bindings)("round-trips a $kind, including unicode and the empty string", async (binding) => {
    for (const text of ["hello", "", "ünïcødé — 日本語 🐉\n\ttabs", "x".repeat(50_000)]) {
      expect(await openText(dek, binding, await sealText(dek, binding, text))).toBe(text);
    }
  });

  it("lays out [0x02][iv][tag][ct] under a length-prefixed AAD (known answer via node:crypto)", async () => {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    const b = Buffer.from((await sealText(key, msg("chat-Z", "m-9"), "known answer")).slice(ENVELOPE_PREFIX.length), "base64");
    expect(b[0]).toBe(ENVELOPE_VERSION);
    const tagAt = 1 + ENVELOPE_IV_BYTES;
    const ctAt = tagAt + ENVELOPE_TAG_BYTES;
    const part = (text: string) => {
      const utf8 = Buffer.from(text, "utf8");
      const len = Buffer.alloc(4);
      len.writeUInt32BE(utf8.length);
      return Buffer.concat([len, utf8]);
    };
    const d = createDecipheriv("aes-256-gcm", raw, b.subarray(1, tagAt));
    d.setAAD(Buffer.concat(["char/text/v1", "message", "chat-Z", "m-9"].map(part)));
    d.setAuthTag(b.subarray(tagAt, ctAt));
    expect(Buffer.concat([d.update(b.subarray(ctAt)), d.final()]).toString("utf8")).toBe("known answer");
  });

  it("two seals of the same plaintext differ (fresh IV)", async () => {
    const a = await sealText(dek, bindings[0] ?? msg("a", "b"), "same");
    const b = await sealText(dek, bindings[0] ?? msg("a", "b"), "same");
    expect(a).not.toBe(b);
    const iv = (e: string) => Buffer.from(e.slice(ENVELOPE_PREFIX.length), "base64").subarray(1, 1 + ENVELOPE_IV_BYTES);
    expect(iv(a).equals(iv(b))).toBe(false);
  });

  it("refuses a tampered ciphertext, tag, IV or version byte with DecryptError", async () => {
    const b = msg("c", "m");
    const sealed = await sealText(dek, b, "attack at dawn");
    const offsets = {
      version: 0,
      iv: 1,
      tag: 1 + ENVELOPE_IV_BYTES,
      ciphertext: 1 + ENVELOPE_IV_BYTES + ENVELOPE_TAG_BYTES,
    };
    for (const offset of Object.values(offsets)) {
      await expect(openText(dek, b, tamper(sealed, offset))).rejects.toBeInstanceOf(DecryptError);
    }
    await expect(openText(dek, b, "plaintext")).rejects.toBeInstanceOf(DecryptError);
  });

  it("refuses the wrong chat key", async () => {
    const other = (await createChatKey(masterKey)).dek;
    const sealed = await sealText(dek, msg("c", "m"), "x");
    await expect(openText(other, msg("c", "m"), sealed)).rejects.toBeInstanceOf(DecryptError);
  });

  it("an envelope does not move to another chat, message or kind", async () => {
    const sealed = await sealText(dek, msg("chat-A", "1"), "secret");
    for (const wrong of [
      msg("chat-B", "1"),
      msg("chat-A", "2"),
      { chatRef: "chat-A", kind: "title" } as const,
      { chatRef: "chat-A", kind: "note" } as const,
    ]) {
      await expect(openText(dek, wrong, sealed)).rejects.toBeInstanceOf(DecryptError);
    }
    const title = await sealText(dek, { chatRef: "chat-A", kind: "title" }, "t");
    await expect(openText(dek, { chatRef: "chat-A", kind: "note" }, title)).rejects.toBeInstanceOf(DecryptError);
  });

  it("a swipe sealed with its message's binding opens as that message's content", async () => {
    const b = msg("chat-A", "1");
    const swipes = await Promise.all(["first take", "second take"].map((t) => sealText(dek, b, t)));
    // The server copies the chosen swipe into `content`; it must open there.
    const content = swipes[1] ?? "";
    expect(await openText(dek, b, content)).toBe("second take");
  });

  it("bindings that collide under naive concatenation do not open each other", async () => {
    const sealed = await sealText(dek, msg("ab", "c"), "x");
    await expect(openText(dek, msg("a", "bc"), sealed)).rejects.toBeInstanceOf(DecryptError);
    const sealed2 = await sealText(dek, msg("a\u0000b", "c"), "x");
    await expect(openText(dek, msg("a", "b\u0000c"), sealed2)).rejects.toBeInstanceOf(DecryptError);
  });
});

describe("chat keys", () => {
  it("a wrapped chat key opens only under its master key and only as a chat key", async () => {
    const stranger = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["wrapKey", "unwrapKey"]);
    await expect(openChatKey(stranger, wrappedDek)).rejects.toBeInstanceOf(DecryptError);
    await expect(openChatKey(masterKey, tamper(wrappedDek, 20))).rejects.toBeInstanceOf(DecryptError);
    // Not a chat-key envelope at all.
    await expect(openChatKey(masterKey, record.wrappedMasterKey)).rejects.toBeInstanceOf(DecryptError);
  });
});

describe("rewrapMasterKey", () => {
  const NEW_PASS = "a whole new passphrase, longer";

  it("changes the passphrase wrap only; old chat keys and the recovery key still work", async () => {
    const { rewrap, recoveryKey: reissued } = await rewrapMasterKey(stored, { passphrase: PASS }, NEW_PASS);
    expect(reissued).toBeUndefined();
    expect(UserCryptoRewrapSchema.safeParse(rewrap).success).toBe(true);
    expect(Object.keys(rewrap).sort()).toEqual([
      "authProof",
      "currentProof",
      "kdf",
      "kdfParams",
      "salt",
      "version",
      "wrappedMasterKey",
    ]);
    expect(rewrap.version).toBe(3);
    // Proofs: the current one re-derives the enrolment's; the new one differs.
    expect(rewrap.currentProof).toBe(record.authProof);
    expect(rewrap.authProof).not.toBe(record.authProof);

    const next = applyRewrap(stored, rewrap);
    const changed = (Object.keys(next) as (keyof UserCryptoRecord)[]).filter(
      (k) => JSON.stringify(next[k]) !== JSON.stringify(stored[k]),
    );
    expect(changed.sort()).toEqual(["salt", "wrappedMasterKey"]);
    expect(next.recoveryWrappedMasterKey).toBe(stored.recoveryWrappedMasterKey);

    await expect(unlockWithPassphrase(next, PASS)).rejects.toBeInstanceOf(WrongSecretError);
    const mk = await unlockWithPassphrase(next, NEW_PASS);
    await expectNotExportable(mk);
    const reopened = await openChatKey(mk, wrappedDek);
    expect(await openText(reopened, msg("c", "m"), await sealText(dek, msg("c", "m"), "still"))).toBe("still");
    await openChatKey(await unlockWithRecoveryKey(next, recoveryKey), wrappedDek);
  }, SLOW * 2);

  it("unlocking with the recovery key proves it, and can reissue it; the old one then stops working", async () => {
    const { rewrap, recoveryKey: fresh } = await rewrapMasterKey(stored, { recoveryKey }, NEW_PASS, {
      reissueRecoveryKey: true,
    });
    expect(UserCryptoRewrapSchema.safeParse(rewrap).success).toBe(true);
    expect(rewrap.currentProof).toBe(record.recoveryAuthProof);
    expect(fresh).toBeDefined();
    expect(fresh).not.toBe(recoveryKey);
    expect(rewrap.recoveryWrappedMasterKey).toBeDefined();
    expect(rewrap.recoveryAuthProof).toBeDefined();
    expect(rewrap.recoveryAuthProof).not.toBe(record.recoveryAuthProof);
    const next = applyRewrap(stored, rewrap);
    await expect(unlockWithRecoveryKey(next, recoveryKey)).rejects.toBeInstanceOf(WrongSecretError);
    await openChatKey(await unlockWithRecoveryKey(next, fresh ?? ""), wrappedDek);
  }, SLOW);

  it("a wrong secret is WrongSecretError and produces no rewrap", async () => {
    const other = formatRecoveryKey(new Uint8Array(16));
    await expect(rewrapMasterKey(stored, { recoveryKey: other }, NEW_PASS)).rejects.toBeInstanceOf(WrongSecretError);
  });
});
