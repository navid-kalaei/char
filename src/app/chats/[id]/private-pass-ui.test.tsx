// The pass inside a room: grace banner, the lapsed panel replacing the composer,
// the 403 flip, and that an active pass is never called "expired".

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIVACY_PASS_API } from "@/lib/api-urls";
import type { PassView } from "@/lib/privacy/pass-schema";
import { json } from "@/components/private-chat/test-fixtures";
import { usePrivatePass } from "./private-pass-ui";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/studio/top-up-sheet", () => ({ TopUpSheet: () => null }));
vi.mock("./copy-to-normal-dialog", () => ({ CopyToNormalDialog: () => null }));

const DAY = 86_400_000;
const view: PassView = {
  state: "active",
  periodEnd: Date.now() + 10 * DAY,
  graceEnd: null,
  autoRenew: true,
  priceMicro: 5_990_000,
  paidAvailableMicro: 0,
  coversRenewal: false,
  twoFactorEnabled: true,
  available: true,
};
let current: PassView;
beforeEach(() => {
  current = view;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === PRIVACY_PASS_API ? json(current) : json({}, 404))));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// A stand-in room: transcript, the controls the real room hides, the composer.
function Room({ error }: { error?: { code?: string } }) {
  const pass = usePrivatePass({ isPrivate: true, error, chatRef: "c", characterRef: "k" });
  return (
    <div>
      {pass.graceBanner}
      <p>a message</p>
      {pass.lapsed ? null : <button type="button">Regenerate</button>}
      {pass.lapsed ? pass.lapsedPanel : <textarea aria-label="composer" />}
      {error?.code === "insufficient_credit" ? <p>You are out of credit.</p> : null}
      {pass.dialogs}
    </div>
  );
}
const renderRoom = (error?: { code?: string }) =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Room error={error} />
    </SWRConfig>,
  );

describe("private room pass states", () => {
  it("lapsed: composer replaced, Renew + Copy offered, regenerate gone, messages still rendered", async () => {
    current = { ...view, state: "lapsed" };
    renderRoom();
    expect(await screen.findByRole("button", { name: "Renew Private" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy to a normal chat" })).toBeTruthy();
    expect(screen.queryByLabelText("composer")).toBeNull();
    expect(screen.queryByRole("button", { name: "Regenerate" })).toBeNull();
    expect(screen.getByText("a message")).toBeTruthy();
  });

  it("grace: banner shows the days left and Add funds", async () => {
    current = { ...view, state: "grace", graceEnd: Date.now() + 3 * DAY - 1000 };
    renderRoom();
    const banner = await screen.findByTestId("pass-grace-banner");
    expect(banner.textContent).toMatch(/3 days left/);
    expect(screen.getByRole("button", { name: "Add funds" })).toBeTruthy();
    expect(screen.getByLabelText("composer")).toBeTruthy();
  });

  it("a 403 private_pass_lapsed flips an active-looking room to lapsed", async () => {
    renderRoom({ code: "private_pass_lapsed" });
    expect(await screen.findByRole("button", { name: "Renew Private" })).toBeTruthy();
  });

  it("active pass + insufficient_credit: out of credit, never expired, composer stays", async () => {
    renderRoom({ code: "insufficient_credit" });
    await screen.findByLabelText("composer");
    expect(screen.getByText("You are out of credit.")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/expired|Renew Private/i);
  });
});

// The REAL hook, as the room and the Make-private menu use it.
function Real({ isPrivate, error }: { isPrivate: boolean; error?: { code?: string } }) {
  const pass = usePrivatePass({ isPrivate, error, chatRef: "c", characterRef: "k" });
  return (
    <div>
      {pass.lapsedPanel}
      <button type="button" onClick={pass.openRenew}>
        open renew
      </button>
      {pass.dialogs}
    </div>
  );
}
const renderReal = (isPrivate: boolean, error?: { code?: string }) =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Real isPrivate={isPrivate} error={error} />
    </SWRConfig>,
  );

describe("usePrivatePass (real hook)", () => {
  it("a NORMAL chat's Renew (from Make private) loads the pass and opens the purchase dialog", async () => {
    current = { ...view, state: "none", periodEnd: null, paidAvailableMicro: 20_000_000 };
    renderReal(false);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled(); // no read until asked
    fireEvent.click(screen.getByRole("button", { name: "open renew" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Get Private for $5.99" })).toBeTruthy();
  });

  it("a failed pass read: inline 'Couldn’t load' next to Renew, and Retry re-reads and then opens the dialog", async () => {
    let ok = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url === PRIVACY_PASS_API ? (ok ? json({ ...view, state: "lapsed" }) : json({ error: "x" }, 500)) : json({}, 404))),
    );
    renderReal(true, { code: "private_pass_lapsed" });
    fireEvent.click(await screen.findByRole("button", { name: "Renew Private" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Couldn’t load your pass/);
    expect(screen.getByRole("button", { name: "Renew Private" })).toBeTruthy(); // still usable
    ok = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});
