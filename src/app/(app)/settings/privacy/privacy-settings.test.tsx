import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivacySettings } from "./privacy-settings";
import {
  FAKE_PROOF, FAKE_RECORD, FAKE_RECOVERY_KEY, GOOD_PASSPHRASE, json, stubFetch, userSim,
} from "@/components/private-chat/test-fixtures";
import { WrongSecretError } from "@/lib/private-chat/crypto";

// The pass card has its own suite (components/private-chat/pass-card.test.tsx).
vi.mock("@/components/private-chat/pass-card", () => ({ PassCard: () => null }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const crypto = vi.hoisted(() => ({ rewrapMasterKey: vi.fn() }));
vi.mock("@/lib/private-chat/crypto", async (orig) => ({ ...(await orig<object>()), ...crypto }));
const session = vi.hoisted(() => ({
  status: "locked",
  lockNow: vi.fn(),
  setLockMinutes: vi.fn(),
}));
vi.mock("@/lib/private-chat/key-session", async (orig) => ({
  ...(await orig<object>()),
  usePrivateKeys: () => ({ status: session.status, lockNow: session.lockNow }),
  setLockMinutes: session.setLockMinutes,
  getLockMinutes: () => 30,
}));

const REWRAP = {
  kdf: "pbkdf2-sha256",
  kdfParams: { iterations: 600_000 },
  salt: FAKE_RECORD.salt,
  wrappedMasterKey: FAKE_RECORD.wrappedMasterKey,
  authProof: FAKE_PROOF,
  currentProof: FAKE_PROOF,
  version: FAKE_RECORD.version,
};
const ENROLLED = { enrolled: true, ...FAKE_RECORD };

beforeEach(() => {
  session.status = "locked";
  session.lockNow.mockReset();
  session.setLockMinutes.mockReset();
  crypto.rewrapMasterKey.mockReset().mockResolvedValue({ rewrap: REWRAP });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function fillChange(user: ReturnType<typeof userSim>, current = "old passphrase") {
  await user.type(await screen.findByLabelText("Current passphrase"), current);
  await user.type(screen.getByLabelText("New passphrase"), GOOD_PASSPHRASE);
  await user.type(screen.getByLabelText("Confirm passphrase"), GOOD_PASSPHRASE);
}

describe("Privacy tab states", () => {
  it("not enrolled: explanation + Set passphrase link", async () => {
    stubFetch(() => json({ enrolled: false }));
    render(<PrivacySettings available />);
    expect(await screen.findByRole("link", { name: "Set passphrase" })).toHaveAttribute("href", "/settings/privacy/passphrase");
  });

  it("not enrolled with the switch off: says unavailable and offers nothing", async () => {
    stubFetch(() => json({ enrolled: false }));
    render(<PrivacySettings available={false} />);
    expect(await screen.findByText("Private chats aren’t available yet.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Set passphrase" })).toBeNull();
  });

  it("a failed load is its own state with Retry — never 'not set up'", async () => {
    let fail = true;
    stubFetch(() => (fail ? json({}, 500) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t load/);
    expect(screen.queryByRole("link", { name: "Set passphrase" })).toBeNull();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Locked on this device.")).toBeInTheDocument();
  });

  it("enrolled + locked: no Lock now", async () => {
    stubFetch(() => json(ENROLLED));
    render(<PrivacySettings available />);
    expect(await screen.findByText("Locked on this device.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lock now" })).toBeNull();
  });

  it("enrolled + unlocked: Lock now locks", async () => {
    session.status = "unlocked";
    stubFetch(() => json(ENROLLED));
    const user = userSim();
    render(<PrivacySettings available />);
    await user.click(await screen.findByRole("button", { name: "Lock now" }));
    expect(session.lockNow).toHaveBeenCalledTimes(1);
  });

  it("Lock after writes through setLockMinutes (Never = 0)", async () => {
    stubFetch(() => json(ENROLLED));
    render(<PrivacySettings available />);
    const select = await screen.findByLabelText("Lock after");
    expect(select).toHaveValue("30");
    fireEvent.change(select, { target: { value: "5" } });
    fireEvent.change(select, { target: { value: "0" } });
    expect(session.setLockMinutes.mock.calls).toEqual([[5], [0]]);
    expect(select).toHaveValue("0");
  });
});

describe("Change passphrase", () => {
  it("re-wraps with the current passphrase and PATCHes only the rewrap", async () => {
    const { sent } = stubFetch((m) => (m === "PATCH" ? json({ ...ENROLLED, version: 4 }) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    await fillChange(user);
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    expect(await screen.findByText(/Passphrase changed/)).toBeInTheDocument();
    expect(crypto.rewrapMasterKey).toHaveBeenCalledWith(FAKE_RECORD, { passphrase: "old passphrase" }, GOOD_PASSPHRASE, { reissueRecoveryKey: false });
    const patch = sent.find((s) => s.method === "PATCH");
    expect(JSON.parse(patch?.body ?? "null")).toEqual(REWRAP);
    expect(patch?.body).not.toContain("old passphrase");
    expect(patch?.body).not.toContain(GOOD_PASSPHRASE);
  });

  it("can unlock the change with the recovery key", async () => {
    stubFetch((m) => (m === "PATCH" ? json({ ...ENROLLED, version: 4 }) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    await user.click(await screen.findByRole("button", { name: /Forgot it/ }));
    await user.type(screen.getByLabelText("Recovery key"), FAKE_RECOVERY_KEY);
    await user.type(screen.getByLabelText("New passphrase"), GOOD_PASSPHRASE);
    await user.type(screen.getByLabelText("Confirm passphrase"), GOOD_PASSPHRASE);
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    await screen.findByText(/Passphrase changed/);
    expect(crypto.rewrapMasterKey.mock.calls[0]?.[1]).toEqual({ recoveryKey: FAKE_RECOVERY_KEY });
  });

  it("wrong current passphrase: inline error, nothing PATCHed", async () => {
    crypto.rewrapMasterKey.mockRejectedValue(new WrongSecretError());
    const { sent } = stubFetch(() => json(ENROLLED));
    const user = userSim();
    render(<PrivacySettings available />);
    await fillChange(user);
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    expect(await screen.findByText("That isn’t your current passphrase.")).toBeInTheDocument();
    expect(sent.some((s) => s.method === "PATCH")).toBe(false);
    expect(screen.getByLabelText("Current passphrase")).toHaveValue("old passphrase");
  });

  it("stale_version: says another device changed it and reloads the record", async () => {
    const { sent } = stubFetch((m) => (m === "PATCH" ? json({ error: "x", code: "stale_version" }, 409) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    await fillChange(user);
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    expect(await screen.findByText(/changed on another device/)).toBeInTheDocument();
    await waitFor(() => expect(sent.filter((s) => s.method === "GET")).toHaveLength(2));
  });

  it("proof_mismatch reads as a wrong current secret, inline", async () => {
    stubFetch((m) => (m === "PATCH" ? json({ error: "x", code: "proof_mismatch" }, 403) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    await fillChange(user);
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    expect(await screen.findByText("That passphrase or recovery key isn’t the current one.")).toBeInTheDocument();
  });

  it("a 429 shows the server's message inline", async () => {
    stubFetch((m) => (m === "PATCH" ? json({ error: "Slow down." }, 429) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    await fillChange(user);
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    expect(await screen.findByText("Slow down.")).toBeInTheDocument();
  });

  it("says the change does not re-encrypt chats", async () => {
    stubFetch(() => json(ENROLLED));
    render(<PrivacySettings available />);
    expect((await screen.findAllByText(/does not re-encrypt your chats/)).length).toBe(2);
    expect(screen.queryByText(/old one stops working/)).toBeNull();
  });

  it("a new recovery key is shown first and PATCHed only after 'I saved this'", async () => {
    crypto.rewrapMasterKey.mockResolvedValue({ rewrap: { ...REWRAP, recoveryWrappedMasterKey: FAKE_RECORD.recoveryWrappedMasterKey, recoveryAuthProof: FAKE_PROOF }, recoveryKey: FAKE_RECOVERY_KEY });
    const { sent } = stubFetch((m) => (m === "PATCH" ? json({ ...ENROLLED, version: 4 }) : json(ENROLLED)));
    const user = userSim();
    render(<PrivacySettings available />);
    await fillChange(user);
    await user.click(screen.getByLabelText(/Also issue a new recovery key/));
    await user.click(screen.getByRole("button", { name: "Change passphrase" }));
    const key = await screen.findByTestId("recovery-key");
    expect(key).toHaveTextContent("QWER");
    expect(sent.some((s) => s.method === "PATCH")).toBe(false);
    expect(crypto.rewrapMasterKey.mock.calls[0]?.[3]).toEqual({ reissueRecoveryKey: true });
    const save = screen.getByRole("button", { name: "Save new passphrase" });
    expect(save).toBeDisabled();
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(save);
    await screen.findByText(/Passphrase changed/);
    const patch = sent.find((s) => s.method === "PATCH");
    expect(patch?.body).not.toContain(FAKE_RECOVERY_KEY);
    expect(within(document.body).queryByTestId("recovery-key")).toBeNull();
  });
});
