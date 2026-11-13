// Shared fixtures for the private-chat UI tests. The crypto module's async
// functions are mocked in each suite (a real 600k-iteration derivation would
// make them slow); the WIRE is real — `fetch` is stubbed, so the tests assert on
// what is actually sent.

import { fireEvent } from "@testing-library/react";
import { vi } from "vitest";
import { ENVELOPE_MIN_BYTES, ENVELOPE_PREFIX, ENVELOPE_VERSION } from "@/lib/private-chat/envelope";
import type { UserCrypto, UserCryptoEnrol, UserCryptoRecord } from "@/lib/private-chat/user-crypto-schema";

const ENVELOPE = `${ENVELOPE_PREFIX}${btoa(String.fromCharCode(ENVELOPE_VERSION, ...new Array<number>(ENVELOPE_MIN_BYTES).fill(1)))}`;
export const FAKE_UNLOCK_KEY = { extractable: false, type: "secret" } as unknown as CryptoKey;

export const FAKE_CRYPTO: UserCrypto = {
  kdf: "pbkdf2-sha256",
  kdfParams: { iterations: 600_000 },
  salt: "AAAAAAAAAAAAAAAAAAAAAA==",
  wrappedMasterKey: ENVELOPE,
  recoveryWrappedMasterKey: ENVELOPE,
};
export const FAKE_PROOF = `${"B".repeat(43)}=`;
export const FAKE_ENROL: UserCryptoEnrol = { ...FAKE_CRYPTO, authProof: FAKE_PROOF, recoveryAuthProof: FAKE_PROOF };
export const FAKE_RECORD: UserCryptoRecord = { ...FAKE_CRYPTO, version: 3 };
export const FAKE_RECOVERY_KEY = "QWER-TYUI-OPAS-DFGH-JKLZ-XCVB-NM";
export const GOOD_PASSPHRASE = "violet anchor ferry plum tundra 2026";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export type Sent = { method: string; body: string | undefined };

/** Stub `fetch` with `handler(method)`; returns what was sent. */
export function stubFetch(handler: (method: string) => Response | Promise<Response>): { sent: Sent[] } {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      sent.push({ method, body: typeof init?.body === "string" ? init.body : undefined });
      return handler(method);
    }),
  );
  return { sent };
}

/** The two gestures the suites need (no user-event in the repo): type = set the
 *  whole value, click = click. Async to read like the real thing. */
export function userSim() {
  return {
    type: async (el: HTMLElement, value: string) => void fireEvent.change(el, { target: { value } }),
    click: async (el: HTMLElement) => void fireEvent.click(el),
  };
}
