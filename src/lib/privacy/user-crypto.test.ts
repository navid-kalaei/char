// The proof-of-knowledge gate on a passphrase change: a stolen SESSION alone
// must not be able to replace the wraps. The DB is stubbed — the real
// statements were run once against Postgres; what is asserted here is that a
// wrong proof writes nothing, a proof matching EITHER stored hash passes, and
// the wire schemas refuse anything they don't name.

// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  row: null as null | { version: number; authProofHash: string; recoveryAuthProofHash: string },
  updates: vi.fn(),
  set: null as null | Record<string, unknown>,
}));

vi.mock("@/db/index", async (orig) => {
  const real = await orig<typeof import("@/db/index")>();
  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    for: () => Promise.resolve(h.row ? [h.row] : []),
  };
  const tx = {
    select: () => selectChain,
    update: () => {
      h.updates();
      return {
        set: (v: Record<string, unknown>) => {
          h.set = v;
          return { where: () => ({ returning: () => Promise.resolve([]) }) };
        },
      };
    },
  };
  return { ...real, db: { transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx) } };
});
vi.mock("@/lib/billing/notify", () => ({ recipientForUser: () => Promise.resolve(null) }));

import { proofHash, proofMatches, rewrapUserCrypto } from "@/lib/privacy/user-crypto";
import {
  UserCryptoEnrolSchema,
  UserCryptoRewrapSchema,
} from "@/lib/private-chat/user-crypto-schema";
import { ENVELOPE_PREFIX } from "@/lib/private-chat/envelope";

const proof = (n: number) => btoa(String.fromCharCode(...Array.from({ length: 32 }, () => n)));
const PASS = proof(1);
const RECOVERY = proof(2);
const WRONG = proof(3);
const WRAP = ENVELOPE_PREFIX + btoa(String.fromCharCode(2, ...Array.from({ length: 60 }, (_, i) => i)));
const kdf = { kdf: "pbkdf2-sha256" as const, kdfParams: { iterations: 600_000 }, salt: "AAAAAAAAAAAAAAAAAAAAAA==" };
const rewrap = (currentProof: string) => ({ ...kdf, wrappedMasterKey: WRAP, authProof: proof(9), currentProof, version: 1 });
const stored = { authProofHash: proofHash(PASS), recoveryAuthProofHash: proofHash(RECOVERY) };

describe("proofMatches — constant-time, either stored hash", () => {
  it("matches the passphrase proof or the recovery proof, nothing else", () => {
    expect(proofMatches(PASS, stored)).toBe(true);
    expect(proofMatches(RECOVERY, stored)).toBe(true);
    expect(proofMatches(WRONG, stored)).toBe(false);
  });
  it("stores a digest, never the proof", () => {
    expect(proofHash(PASS)).toMatch(/^[0-9a-f]{64}$/);
    expect(proofHash(PASS)).not.toContain(PASS);
  });
});

describe("rewrapUserCrypto — proof before anything is written", () => {
  beforeEach(() => {
    h.row = { version: 1, ...stored };
    h.updates.mockReset();
    h.set = null;
  });

  it("a wrong current proof → proof_mismatch, NO update issued", async () => {
    expect(await rewrapUserCrypto("u1", rewrap(WRONG))).toEqual({ kind: "proof_mismatch" });
    expect(h.updates).not.toHaveBeenCalled();
  });

  it("the passphrase proof OR the recovery proof reaches the CAS update", async () => {
    for (const p of [PASS, RECOVERY]) {
      h.updates.mockReset();
      // The stub's UPDATE matches no row → the CAS answers `stale`.
      expect(await rewrapUserCrypto("u1", rewrap(p))).toEqual({ kind: "stale" });
      expect(h.updates).toHaveBeenCalledTimes(1);
      expect(h.set?.authProofHash).toBe(proofHash(proof(9)));
      expect(h.set).not.toHaveProperty("recoveryAuthProofHash");
    }
  });

  it("a recovery pair replaces the recovery hash too", async () => {
    await rewrapUserCrypto("u1", { ...rewrap(PASS), recoveryWrappedMasterKey: WRAP, recoveryAuthProof: proof(7) });
    expect(h.set?.recoveryAuthProofHash).toBe(proofHash(proof(7)));
  });

  it("not enrolled → not_enrolled, nothing written", async () => {
    h.row = null;
    expect(await rewrapUserCrypto("u1", rewrap(PASS))).toEqual({ kind: "not_enrolled" });
    expect(h.updates).not.toHaveBeenCalled();
  });
});

describe("the wire schemas are strict", () => {
  const enrol = { ...kdf, wrappedMasterKey: WRAP, recoveryWrappedMasterKey: WRAP, authProof: PASS, recoveryAuthProof: RECOVERY };
  it("an unknown field (a stray secret) is refused, not dropped", () => {
    expect(UserCryptoEnrolSchema.safeParse(enrol).success).toBe(true);
    expect(UserCryptoEnrolSchema.safeParse({ ...enrol, passphrase: "hunter2" }).success).toBe(false);
    expect(UserCryptoRewrapSchema.safeParse(rewrap(PASS)).success).toBe(true);
    expect(UserCryptoRewrapSchema.safeParse({ ...rewrap(PASS), recoveryKey: "x" }).success).toBe(false);
  });
  it("a recovery wrap and its proof travel together", () => {
    expect(UserCryptoRewrapSchema.safeParse({ ...rewrap(PASS), recoveryWrappedMasterKey: WRAP }).success).toBe(false);
  });
});
