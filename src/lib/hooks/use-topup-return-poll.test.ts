// The post-checkout balance poll, with REAL SWR and a mocked apiGet. The bug it
// guards: the studio's poll cancelled itself after one read (stripping
// `?topup=` restarted its effect), the webhook credited ~30 s later, and the
// sidebar Wallet row — same SWR key — kept the pre-top-up balance.

import { act, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => search }));
vi.mock("@/lib/api-client", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api-client")>();
  return { ...actual, apiGet: vi.fn() };
});
import { apiGet } from "@/lib/api-client";
import { useWalletBalance } from "@/components/nav-wallet";
import {
  TOPUP_POLL_FAST_MS,
  TOPUP_POLL_FAST_TICKS,
  TOPUP_POLL_MAX_MS,
  TOPUP_POLL_SLOW_MS,
  useTopupReturnPoll,
} from "./use-topup-return-poll";

const apiGetMock = vi.mocked(apiGet);

function wrapper({ children }: { children: ReactNode }) {
  return createElement(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } }, children);
}

/** The balance the server reports; flip it to simulate the webhook credit. */
let availableUsd = 1;
function balanceReads() {
  return apiGetMock.mock.calls.filter(([url]) => url === "/api/billing/balance").length;
}

/** The poll hook beside the sidebar's reader — the user-visible symptom. */
function render(onTick?: () => unknown) {
  return renderHook(
    () => {
      useTopupReturnPoll(onTick);
      return useWalletBalance(true);
    },
    { wrapper },
  );
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  availableUsd = 1;
  search = new URLSearchParams("topup=success");
  apiGetMock.mockImplementation(async () => ({
    availableUsd,
    availableMicro: Math.round(availableUsd * 1_000_000),
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("useTopupReturnPoll", () => {
  it("a webhook that lands ~30 s after the return reaches the sidebar, then polling stops", async () => {
    const onTick = vi.fn();
    const { result } = render(onTick);
    await flush();
    expect(result.current?.formatted).toBe("$1.00");

    await advance(30_000);
    expect(result.current?.formatted).toBe("$1.00"); // still polling, not given up
    availableUsd = 26; // webhook credit
    await advance(TOPUP_POLL_SLOW_MS);
    expect(result.current?.formatted).toBe("$26.00");
    expect(onTick).toHaveBeenCalled();

    const reads = balanceReads();
    await advance(TOPUP_POLL_MAX_MS);
    expect(balanceReads()).toBe(reads); // stopped once the credit landed
  });

  it("stripping ?topup= mid-poll neither cancels nor restarts it (the studio bug)", async () => {
    const { result, rerender } = render();
    await flush();
    search = new URLSearchParams(); // router.replace dropped the param
    rerender();
    await advance(TOPUP_POLL_FAST_MS * 3);
    availableUsd = 26;
    await advance(TOPUP_POLL_FAST_MS);
    expect(result.current?.formatted).toBe("$26.00");
  });

  it("fast ticks first, slow ticks after, and it gives up at the cap", async () => {
    render();
    await flush();
    const atMount = balanceReads(); // SWR's own mount fetch + the poll's first tick
    await advance(TOPUP_POLL_FAST_MS * (TOPUP_POLL_FAST_TICKS - 1));
    expect(balanceReads() - atMount).toBe(TOPUP_POLL_FAST_TICKS - 1);
    await advance(TOPUP_POLL_FAST_MS); // next tick is on the SLOW cadence
    expect(balanceReads() - atMount).toBe(TOPUP_POLL_FAST_TICKS - 1);
    await advance(TOPUP_POLL_SLOW_MS - TOPUP_POLL_FAST_MS);
    expect(balanceReads() - atMount).toBe(TOPUP_POLL_FAST_TICKS);

    await advance(TOPUP_POLL_MAX_MS);
    const reads = balanceReads();
    await advance(TOPUP_POLL_MAX_MS);
    expect(balanceReads()).toBe(reads);
  });

  it("a failed read doesn't end the poll", async () => {
    let down = true;
    apiGetMock.mockImplementation(async () => {
      if (down) throw new Error("500");
      return { availableUsd, availableMicro: Math.round(availableUsd * 1_000_000) };
    });
    const { result } = render();
    await flush();
    expect(result.current).toBeNull(); // unknown, never $0.00
    await advance(TOPUP_POLL_FAST_MS * 2);
    down = false; // back up: this read is the baseline
    await advance(TOPUP_POLL_FAST_MS);
    expect(result.current?.formatted).toBe("$1.00");
    availableUsd = 26;
    await advance(TOPUP_POLL_FAST_MS);
    expect(result.current?.formatted).toBe("$26.00");
  });

  it("dies with the component (rule 12)", async () => {
    const { unmount } = render();
    await flush();
    unmount();
    const reads = balanceReads();
    await advance(TOPUP_POLL_MAX_MS);
    expect(balanceReads()).toBe(reads);
  });

  it("no ?topup=success → no poll (cancelled returns included)", async () => {
    for (const q of ["", "topup=cancelled"]) {
      search = new URLSearchParams(q);
      const { unmount } = render();
      await flush();
      const reads = balanceReads();
      await advance(TOPUP_POLL_MAX_MS);
      expect(balanceReads()).toBe(reads);
      unmount();
    }
  });
});
