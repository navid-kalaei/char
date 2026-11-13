import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrivateLockPanel } from "@/components/private-chat/lock-panel";
import { PrivateUnlockDialog } from "@/components/private-chat/unlock-dialog";
import {
  FAKE_RECORD, FAKE_RECOVERY_KEY, FAKE_UNLOCK_KEY, json, stubFetch, userSim,
} from "@/components/private-chat/test-fixtures";
import { RECORD_CHANGED_COPY } from "@/components/private-chat/record-changed-notice";
import { getLastUnlockedVersion, UNLOCKED_VERSION_STORAGE_KEY } from "@/lib/private-chat/unlocked-version";
import { MalformedRecoveryKeyError } from "@/lib/private-chat/recovery-key";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/chats/abc" }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const crypto = vi.hoisted(() => ({ unlockWithPassphrase: vi.fn(), unlockWithRecoveryKey: vi.fn() }));
vi.mock("@/lib/private-chat/crypto", async (orig) => ({ ...(await orig<object>()), ...crypto }));
const session = vi.hoisted(() => ({ unlock: vi.fn() }));
vi.mock("@/lib/private-chat/key-session", () => session);

import { WrongSecretError } from "@/lib/private-chat/crypto";

const ENROLLED = () => stubFetch(() => json({ enrolled: true, ...FAKE_RECORD }));

beforeEach(() => {
  session.unlock.mockReset();
  router.push.mockReset();
  crypto.unlockWithPassphrase.mockReset().mockResolvedValue(FAKE_UNLOCK_KEY);
  crypto.unlockWithRecoveryKey.mockReset().mockResolvedValue(FAKE_UNLOCK_KEY);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("PrivateLockPanel", () => {
  it("unlocks with the passphrase", async () => {
    ENROLLED();
    const user = userSim();
    render(<PrivateLockPanel />);
    await user.type(await screen.findByLabelText("Passphrase"), "my passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(session.unlock).toHaveBeenCalledWith(FAKE_UNLOCK_KEY));
    expect(crypto.unlockWithPassphrase).toHaveBeenCalledWith(FAKE_RECORD, "my passphrase");
  });

  it("wrong passphrase: inline error, value kept, focus kept, still locked, no navigation", async () => {
    ENROLLED();
    crypto.unlockWithPassphrase.mockRejectedValue(new WrongSecretError());
    const user = userSim();
    render(<PrivateLockPanel />);
    const field = await screen.findByLabelText("Passphrase");
    await user.type(field, "nope");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("doesn’t unlock your private chats");
    expect(screen.getByLabelText("Passphrase")).toHaveValue("nope");
    expect(document.activeElement).toBe(screen.getByLabelText("Passphrase"));
    expect(session.unlock).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("recovery-key mode unlocks, and then prompts (not forces) a new passphrase", async () => {
    ENROLLED();
    const user = userSim();
    render(<PrivateLockPanel />);
    await user.click(await screen.findByRole("button", { name: "Use recovery key" }));
    await user.type(screen.getByLabelText("Recovery key"), FAKE_RECOVERY_KEY);
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(session.unlock).toHaveBeenCalledWith(FAKE_UNLOCK_KEY));
    expect(crypto.unlockWithRecoveryKey).toHaveBeenCalledWith(FAKE_RECORD, FAKE_RECOVERY_KEY);
    expect(crypto.unlockWithPassphrase).not.toHaveBeenCalled();
    expect(await screen.findByRole("link", { name: "Set a new passphrase" })).toHaveAttribute(
      "href",
      "/settings/privacy#change-passphrase",
    );
  });

  it("a malformed recovery key says so, not 'wrong key'", async () => {
    ENROLLED();
    crypto.unlockWithRecoveryKey.mockRejectedValue(new MalformedRecoveryKeyError());
    const user = userSim();
    render(<PrivateLockPanel />);
    await user.click(await screen.findByRole("button", { name: "Use recovery key" }));
    await user.type(screen.getByLabelText("Recovery key"), "abc");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("doesn’t look like a recovery key");
  });

  it("a failed record load is its own state with Retry — not wrong-passphrase, not not-enrolled", async () => {
    let fail = true;
    stubFetch(() => (fail ? json({ error: "down" }, 503) : json({ enrolled: true, ...FAKE_RECORD })));
    const user = userSim();
    render(<PrivateLockPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t load your private-chat key/);
    expect(screen.queryByText(/haven’t set a passphrase/)).toBeNull();
    expect(screen.queryByText(/doesn’t unlock/)).toBeNull();
    expect(screen.queryByLabelText("Passphrase")).toBeNull();
    fail = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Passphrase")).toBeInTheDocument();
  });

  it("not enrolled: a line and a setup link carrying the current page as next", async () => {
    stubFetch(() => json({ enrolled: false }));
    render(<PrivateLockPanel />);
    const link = await screen.findByRole("link", { name: "Set one up" });
    expect(link).toHaveAttribute("href", "/settings/privacy/passphrase?next=%2Fchats%2Fabc");
    expect(screen.queryByLabelText("Passphrase")).toBeNull();
  });

  it("never sends the passphrase anywhere", async () => {
    const { sent } = ENROLLED();
    const user = userSim();
    render(<PrivateLockPanel />);
    await user.type(await screen.findByLabelText("Passphrase"), "super secret phrase");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(session.unlock).toHaveBeenCalled());
    expect(sent.every((s) => s.method === "GET" && s.body === undefined)).toBe(true);
  });
});

describe("record-changed notice", () => {
  it("shows when the record is newer than the version this browser last unlocked", async () => {
    ENROLLED(); // record.version = 3
    localStorage.setItem(UNLOCKED_VERSION_STORAGE_KEY, "2");
    render(<PrivateLockPanel />);
    expect(await screen.findByText(RECORD_CHANGED_COPY)).toBeInTheDocument();
  });

  it("does not show for an equal version, nothing stored, or a garbage value", async () => {
    for (const stored of ["3", null, "{nope"]) {
      localStorage.clear();
      if (stored !== null) localStorage.setItem(UNLOCKED_VERSION_STORAGE_KEY, stored);
      ENROLLED();
      const { unmount } = render(<PrivateLockPanel />);
      await screen.findByLabelText("Passphrase");
      expect(screen.queryByText(RECORD_CHANGED_COPY)).toBeNull();
      unmount();
    }
  });

  it("an unlock remembers the record's version", async () => {
    ENROLLED();
    const user = userSim();
    render(<PrivateLockPanel />);
    await user.type(await screen.findByLabelText("Passphrase"), "my passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(getLastUnlockedVersion()).toBe(3));
  });

  it("renders fine when storage throws", async () => {
    ENROLLED();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    render(<PrivateLockPanel />);
    expect(await screen.findByLabelText("Passphrase")).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it("the passphrase field sits behind a hidden username and the recovery key opts out of autofill", async () => {
    ENROLLED();
    const user = userSim();
    render(<PrivateLockPanel />);
    await screen.findByLabelText("Passphrase");
    expect(document.querySelector('input[autocomplete="username"]')).toHaveValue("Char private chats");
    expect(screen.getByLabelText("Passphrase")).toHaveAttribute("autocomplete", "current-password");
    await user.click(screen.getByRole("button", { name: "Use recovery key" }));
    const key = screen.getByLabelText("Recovery key");
    expect(key).toHaveAttribute("autocomplete", "off");
    expect(key).toHaveAttribute("autocapitalize", "characters");
    expect(key).toHaveAttribute("spellcheck", "false");
  });
});

describe("PrivateUnlockDialog", () => {
  it("renders the form in a dialog and fires onUnlocked after unlocking", async () => {
    ENROLLED();
    const onUnlocked = vi.fn();
    const user = userSim();
    render(<PrivateUnlockDialog open onClose={() => {}} onUnlocked={onUnlocked} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.type(await screen.findByLabelText("Passphrase"), "my passphrase");
    await user.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect(session.unlock).toHaveBeenCalledBefore(onUnlocked);
  });

  it("renders nothing while closed", () => {
    ENROLLED();
    render(<PrivateUnlockDialog open={false} onClose={() => {}} onUnlocked={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
