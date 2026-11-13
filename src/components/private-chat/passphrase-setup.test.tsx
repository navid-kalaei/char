import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PassphraseSetup, setupDestination } from "@/components/private-chat/passphrase-setup";
import {
  FAKE_ENROL, FAKE_RECORD, FAKE_RECOVERY_KEY, FAKE_UNLOCK_KEY, GOOD_PASSPHRASE, json, stubFetch, userSim,
} from "@/components/private-chat/test-fixtures";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/x" }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));
const crypto = vi.hoisted(() => ({ enrol: vi.fn() }));
vi.mock("@/lib/private-chat/crypto", () => crypto);
const session = vi.hoisted(() => ({ unlock: vi.fn() }));
vi.mock("@/lib/private-chat/key-session", () => session);

beforeEach(() => {
  router.replace.mockReset();
  router.push.mockReset();
  session.unlock.mockReset();
  crypto.enrol.mockReset().mockResolvedValue({
    record: FAKE_ENROL,
    recoveryKey: FAKE_RECOVERY_KEY,
    masterKey: FAKE_UNLOCK_KEY,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function toStep2(next?: string) {
  const user = userSim();
  render(<PassphraseSetup available next={next} />);
  await user.type(screen.getByLabelText("Passphrase"), GOOD_PASSPHRASE);
  await user.type(screen.getByLabelText("Confirm passphrase"), GOOD_PASSPHRASE);
  await user.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByTestId("recovery-key");
  return user;
}

describe("PassphraseSetup step 1", () => {
  it("blocks a weak passphrase and a mismatch (nothing derived)", async () => {
    const user = userSim();
    render(<PassphraseSetup available />);
    await user.type(screen.getByLabelText("Passphrase"), "short");
    await user.type(screen.getByLabelText("Confirm passphrase"), "shirt");
    expect(screen.getByText("The two passphrases don’t match.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(crypto.enrol).not.toHaveBeenCalled();
  });

  it("a passphrase that matches its confirmation but is not acceptable cannot reach step 2", async () => {
    const user = userSim();
    render(<PassphraseSetup available />);
    await user.type(screen.getByLabelText("Passphrase"), "password1234");
    await user.type(screen.getByLabelText("Confirm passphrase"), "password1234");
    expect(screen.queryByText("The two passphrases don’t match.")).toBeNull();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    // The button is not the only gate: the submit handler refuses too.
    fireEvent.submit(screen.getByLabelText("Passphrase").closest("form") as HTMLFormElement);
    expect(crypto.enrol).not.toHaveBeenCalled();
    expect(screen.queryByTestId("recovery-key")).toBeNull();
  });

  it("warns against reusing the login password, and files the passphrase under its own username", () => {
    render(<PassphraseSetup available />);
    expect(screen.getByText(/Don’t reuse your Char login password/)).toBeInTheDocument();
    const u = document.querySelector('input[autocomplete="username"]');
    expect(u).toHaveValue("Char private chats");
    expect(u).toHaveAttribute("readonly");
  });

  it("says Char cannot see, reset or recover it", () => {
    render(<PassphraseSetup available />);
    expect(screen.getByText(/Char cannot see, reset or recover it/)).toBeInTheDocument();
  });

  it("offers nothing when private chats are switched off", () => {
    render(<PassphraseSetup available={false} />);
    expect(screen.queryByLabelText("Passphrase")).toBeNull();
    expect(screen.getByText(/aren’t available yet/)).toBeInTheDocument();
  });
});

describe("PassphraseSetup step 2", () => {
  it("PUTs nothing before the checkbox + Continue, then exactly the record — never a secret", async () => {
    const { sent } = stubFetch(() => json({ enrolled: true, ...FAKE_RECORD }, 201));
    const user = await toStep2();
    expect(sent).toHaveLength(0); // derived + shown, but nothing stored
    const cont = screen.getByRole("button", { name: "Continue" });
    expect(cont).toBeDisabled(); // no checkbox yet
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(cont);
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("PUT");
    expect(JSON.parse(sent[0]?.body ?? "null")).toEqual(FAKE_ENROL);
    expect(sent[0]?.body).not.toContain(GOOD_PASSPHRASE);
    expect(sent[0]?.body).not.toContain(FAKE_RECOVERY_KEY);
    expect(session.unlock).toHaveBeenCalledWith(FAKE_UNLOCK_KEY);
  });

  it("keeps the SAME key on screen after a failed PUT, with an inline error and a retry", async () => {
    let calls = 0;
    stubFetch(() => (++calls === 1 ? json({ error: "boom" }, 500) : json({ enrolled: true, ...FAKE_RECORD }, 201)));
    const user = await toStep2();
    const before = screen.getByTestId("recovery-key").textContent;
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t save/);
    expect(screen.getByTestId("recovery-key").textContent).toBe(before);
    expect(crypto.enrol).toHaveBeenCalledTimes(1); // not re-derived
    expect(session.unlock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalled());
  });

  it("explains already_enrolled and links to the Privacy tab", async () => {
    stubFetch(() => json({ error: "x", code: "already_enrolled" }, 409));
    const user = await toStep2();
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("link", { name: "Go to Privacy settings" })).toHaveAttribute("href", "/settings/privacy");
    expect(session.unlock).not.toHaveBeenCalled();
  });

  it("shows a 429 message inline and keeps the key", async () => {
    stubFetch(() => json({ error: "Too many attempts. Try again in a minute." }, 429));
    const user = await toStep2();
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many attempts. Try again in a minute.");
    expect(screen.getByTestId("recovery-key")).toBeInTheDocument();
  });

  it("explains a 403 private_unavailable", async () => {
    stubFetch(() => json({ error: "x", code: "private_unavailable" }, 403));
    const user = await toStep2();
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/aren’t available yet/);
  });

  it("asks before Back discards the key, and leaves nothing enrolled", async () => {
    const { sent } = stubFetch(() => json({}, 500));
    const user = await toStep2();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("The recovery key shown here will be discarded.");
    expect(router.push).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Stay" }));
    expect(screen.getByTestId("recovery-key")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(router.push).toHaveBeenCalledWith("/settings/privacy");
    expect(sent).toHaveLength(0);
  });

  it("intercepts an in-app link click on step 2 and asks first", async () => {
    stubFetch(() => json({}, 500));
    const user = await toStep2();
    const a = document.createElement("a");
    a.href = "/chats";
    a.textContent = "elsewhere";
    document.body.appendChild(a);
    await user.click(a);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Leave" }));
    expect(router.push).toHaveBeenCalledWith("/chats");
    a.remove();
  });

  it("registers a beforeunload prompt on step 2 only", async () => {
    stubFetch(() => json({}, 500));
    const user = userSim();
    render(<PassphraseSetup available />);
    const ev = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(ev()).toBe(false);
    await user.type(screen.getByLabelText("Passphrase"), GOOD_PASSPHRASE);
    await user.type(screen.getByLabelText("Confirm passphrase"), GOOD_PASSPHRASE);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByTestId("recovery-key");
    expect(ev()).toBe(true);
  });

  it("never puts the key in an attribute and masks it from replay", async () => {
    stubFetch(() => json({}, 500));
    await toStep2();
    expect(document.body.innerHTML.match(new RegExp(`="[^"]*${FAKE_RECOVERY_KEY.slice(0, 4)}[^"]*"`))).toBeNull();
    expect(screen.getByTestId("recovery-key").closest(".ph-no-capture")).not.toBeNull();
  });
});

describe("setup destination", () => {
  it("follows a same-site next, ignores an external one", async () => {
    stubFetch(() => json({ enrolled: true, ...FAKE_RECORD }, 201));
    const user = await toStep2("/chats/abc");
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/chats/abc"));
  });

  it("falls back to the Privacy tab for an external or protocol-relative next", () => {
    expect(setupDestination("https://evil.example/x")).toBe("/settings/privacy");
    expect(setupDestination("//evil.example")).toBe("/settings/privacy");
    expect(setupDestination(undefined)).toBe("/settings/privacy");
  });

  it("the external next is ignored end to end", async () => {
    stubFetch(() => json({ enrolled: true, ...FAKE_RECORD }, 201));
    const user = await toStep2("https://evil.example/x");
    await user.click(screen.getByLabelText("I saved this. Char cannot recover it."));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/settings/privacy"));
  });
});

