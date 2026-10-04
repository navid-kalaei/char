// VT-126: a cache edit that lands before the session detail's first GET (or
// after that GET failed) must not be lost. `fallbackData` renders but is never
// in SWR's cache, so an updater returning its `undefined` input wiped the edit
// and made SWR drop the in-flight GET — the first turn never reached the
// thread. Real SWR + the real api-client here; only `fetch` is scripted, so the
// test owns the order the responses arrive in.

import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILLING_BALANCE_API, studioOpenerApi, studioSessionApi, studioTurnsApi } from "@/lib/api-urls";
import { FINAL_MARKER } from "@/lib/inference/protocol";
import type { StudioSessionWire, StudioTurnWire } from "@/lib/studio/studio-schema";
import { useStudioThread } from "./use-studio-thread";

const REF = "sess1";
const SESSION: StudioSessionWire = {
  id: REF,
  title: "Untitled",
  titleLocked: false,
  openerText: null,
  createdAt: 1,
  updatedAt: 1,
};
const TURN: StudioTurnWire = {
  id: "t1",
  seq: 1,
  userText: "a lighthouse at dusk",
  status: "ready",
  assistant: { reply: "On it.", chips: [], decline: null, lowBalanceAside: false },
  imagesRequested: 0, // no image loop: this suite is about the thread
  images: [],
  failures: [],
  reference: null,
  filling: false,
  createdAt: 2,
};
type Detail = { session: StudioSessionWire; turns: StudioTurnWire[] };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Deferred {
  resolve: (r: Response) => void;
}
/** Every detail GET / opener POST the hook issued, in order, each held until
 *  the test answers it. */
let detailGets: Deferred[];
let openerPosts: Deferred[];

function held(list: Deferred[]): Promise<Response> {
  return new Promise<Response>((resolve) => list.push({ resolve }));
}

beforeEach(() => {
  detailGets = [];
  openerPosts = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === studioSessionApi(REF) && method === "GET") return held(detailGets);
      if (url === studioOpenerApi(REF)) return held(openerPosts);
      if (url === studioTurnsApi(REF, { stream: true })) {
        return Promise.resolve(new Response(`On it.${FINAL_MARKER}${JSON.stringify({ turn: TURN, queued: false })}`));
      }
      if (url === BILLING_BALANCE_API) return Promise.resolve(json({}));
      return Promise.reject(new Error(`unexpected fetch: ${method} ${url}`));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function mount() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      {children}
    </SWRConfig>
  );
  return renderHook(
    () =>
      useStudioThread({
        sessionRef: REF,
        lineageId: "lin",
        lineageRef: "linref",
        fallback: { session: SESSION, turns: [] },
      }),
    { wrapper },
  );
}

const answer = async (d: Deferred | undefined, r: Response): Promise<void> => {
  if (!d) throw new Error("no such request was issued");
  await act(async () => {
    d.resolve(r);
    await Promise.resolve();
  });
};
const detail = (over: Partial<Detail> = {}): Detail => ({ session: SESSION, turns: [], ...over });
const withOpener: StudioSessionWire = { ...SESSION, openerText: "The lamp is lit." };

describe("useStudioThread: edits that race the first load (VT-126)", () => {
  it("opener answers BEFORE the first GET: the opener shows, and the first turn reaches the thread", async () => {
    const { result } = mount();
    await waitFor(() => expect(detailGets).toHaveLength(1));
    await waitFor(() => expect(openerPosts).toHaveLength(1));

    await answer(openerPosts[0], json({ opener: "The lamp is lit." }));
    await waitFor(() => expect(result.current.session.openerText).toBe("The lamp is lit."));
    // SWR drops the GET the mutation raced, so the hook must ask again.
    await waitFor(() => expect(detailGets).toHaveLength(2));

    // The raced GET lands late with the pre-opener row: it must not undo the opener.
    await answer(detailGets[0], json(detail()));
    expect(result.current.session.openerText).toBe("The lamp is lit.");

    // Send while the re-read is still in flight: the turn must appear at once…
    let sent: unknown;
    await act(async () => {
      sent = await result.current.sendTurn("a lighthouse at dusk");
    });
    expect(sent).toEqual({ ok: true, queued: false });
    expect(result.current.turns.map((t) => t.id)).toEqual(["t1"]);

    // …and server truth, once a GET finally lands, neither drops nor doubles it.
    await waitFor(() => expect(detailGets).toHaveLength(3));
    await answer(detailGets[2], json(detail({ session: withOpener, turns: [TURN] })));
    await answer(detailGets[1], json(detail({ session: withOpener }))); // stale: started before the send
    expect(result.current.turns.map((t) => t.id)).toEqual(["t1"]);
    expect(result.current.session.openerText).toBe("The lamp is lit.");
    expect(result.current.sendingText).toBeNull();
  });

  it("the first GET FAILED: a sent turn still reaches the thread, and the hook re-reads", async () => {
    const { result } = mount();
    await waitFor(() => expect(detailGets).toHaveLength(1));
    await answer(detailGets[0], json({ error: "boom" }, 500));

    await act(async () => {
      await result.current.sendTurn("a lighthouse at dusk");
    });
    expect(result.current.turns.map((t) => t.id)).toEqual(["t1"]);
    await waitFor(() => expect(detailGets).toHaveLength(2));
    await answer(detailGets[1], json(detail({ turns: [TURN] })));
    expect(result.current.turns.map((t) => t.id)).toEqual(["t1"]);
  });

  it("the usual order (GET first): edits apply in place with no extra GET", async () => {
    const { result } = mount();
    await waitFor(() => expect(detailGets).toHaveLength(1));
    await answer(detailGets[0], json(detail()));
    await waitFor(() => expect(openerPosts).toHaveLength(1));

    await answer(openerPosts[0], json({ opener: "The lamp is lit." }));
    await waitFor(() => expect(result.current.session.openerText).toBe("The lamp is lit."));
    await act(async () => {
      await result.current.sendTurn("a lighthouse at dusk");
    });
    expect(result.current.turns.map((t) => t.id)).toEqual(["t1"]);
    expect(result.current.session.openerText).toBe("The lamp is lit.");
    expect(detailGets).toHaveLength(1);
  });
});
