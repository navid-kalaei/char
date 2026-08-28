// Pure-unit tests for the extracted chat stream pump (Priority 3 —
// docs/archive/code-quality/priority-3-stream-pump-extraction.md). Drives pumpTurn with a
// canned SSE upstream + spy hooks, and parseSseStream with a canned byte stream.
// No provider, no network, no DB. These pin the load-bearing invariants the pump
// used to enforce only via inline comments inside route.ts.
//
//   npm run test:pump

import { pumpTurn, type PumpHooks, type PumpResult } from "../src/lib/inference/pump.ts";
import { parseSseStream, extractUsage, type StreamEvent } from "../src/lib/inference/sse.ts";
import {
  FINAL_MARKER,
  ERROR_MARKER,
  ERROR_SEP,
  encodeError,
  decodeLiveText,
  decodeError,
} from "../src/lib/inference/protocol.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass++;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } else {
    fail++;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m${detail ? ` — ${detail}` : ""}`);
  }
}

const enc = new TextEncoder();

// ── SSE fixture builders ────────────────────────────────────────────────────
const dataEvent = (obj: unknown) => `data: ${JSON.stringify(obj)}\n\n`;
const delta = (text: string) => dataEvent({ choices: [{ delta: { content: text } }] });
const usageEvent = (p: number, c: number, cost: number | null = null) =>
  dataEvent({
    choices: [],
    usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c, ...(cost !== null ? { cost } : {}) },
  });
const errorEvent = (msg: string) => dataEvent({ error: { message: msg } });
const DONE = "data: [DONE]\n\n";

/** A ReadableStream that emits each string as its own Uint8Array chunk. */
function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ch of chunks) controller.enqueue(enc.encode(ch));
      controller.close();
    },
  });
}
/** A streamable 200 upstream from SSE chunk strings. */
const sseUpstream = (chunks: string[]) => new Response(streamFrom(chunks));

/**
 * A streamable 200 upstream whose body records `cancel()` (the observable proxy
 * for "the upstream connection was torn down / returned to the pool"). Supplies
 * one chunk per read via `pull`; by default it LEAVES THE BODY OPEN after the
 * chunks are exhausted — modelling a provider still holding the connection, which
 * is exactly the leak condition. parseSseStream returns at `[DONE]`/`error`
 * before it would need a read past the last chunk, so the open body never hangs.
 */
function recordingUpstream(chunks: string[], { autoClose = false } = {}) {
  const cancelled = { called: false };
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(enc.encode(chunks[i++]));
      else if (autoClose) controller.close();
      // else: leave the body open (never reached in these fixtures).
    },
    cancel() {
      cancelled.called = true;
    },
  });
  return { upstream: new Response(body), cancelled };
}

/** Drain a ReadableStream into a decoded string. */
async function collect(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let out = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
  }
  return out;
}

// ── Spy hooks ───────────────────────────────────────────────────────────────
interface Rec {
  persistCalled: boolean;
  persistArgs: { cleaned: string; finalText: string } | null;
  meter: PumpResult | null;
  midErr: string | null;
  transportErr: unknown;
  whenMetered: Promise<void>;
}
function makeHooks(over: Partial<PumpHooks> = {}): { hooks: PumpHooks; rec: Rec } {
  let resolveMetered: () => void;
  const rec: Rec = {
    persistCalled: false,
    persistArgs: null,
    meter: null,
    midErr: null,
    transportErr: undefined,
    whenMetered: new Promise<void>((r) => (resolveMetered = r)),
  };
  const hooks: PumpHooks = {
    cleanReply: (a) => a.trim(),
    finalize: (c) => c,
    async persistReply(args) {
      rec.persistCalled = true;
      rec.persistArgs = args;
      return { messageId: "m1", swipeId: 0 };
    },
    meterTurn(r) {
      rec.meter = r;
      resolveMetered();
    },
    classifyMidStreamError(raw) {
      rec.midErr = raw;
      return { code: "bad", message: `classified:${raw.slice(0, 4)}` };
    },
    classifyTransportError(err) {
      rec.transportErr = err;
      return { code: "provider_down", message: "interrupted" };
    },
    ...over,
  };
  return { hooks, rec };
}

function withTimeout<T>(p: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, rej) => {
      const t = setTimeout(() => rej(new Error("timeout")), ms);
      t.unref?.();
    }),
  ]);
}

async function main() {
  // ── protocol round-trip ────────────────────────────────────────────────────
  {
    const e = encodeError("rate_limited", "slow down");
    check("protocol: encodeError starts with ERROR_MARKER", e.startsWith(ERROR_MARKER));
    const d = decodeError("partial text" + e);
    check("protocol: decodeError code", d?.code === "rate_limited", JSON.stringify(d));
    check("protocol: decodeError message", d?.message === "slow down");
    check("protocol: decodeError null when absent", decodeError("just text") === null);
    const live = decodeLiveText("hello" + FINAL_MARKER + "clean");
    check("protocol: decodeLiveText final", live.text === "clean" && live.finalReceived);
    const partial = decodeLiveText("hello" + ERROR_SEP + "x"); // leading NUL hides remainder
    check("protocol: decodeLiveText hides partial marker", partial.text === "hello" && !partial.finalReceived);
    // ERROR_MARKER before a trailing FINAL_MARKER: payload stops at FINAL.
    const both = decodeError("Hi" + encodeError("c", "msg") + FINAL_MARKER + "Hi");
    check("protocol: decodeError stops at FINAL", both?.code === "c" && both?.message === "msg", JSON.stringify(both));
  }

  // ── parseSseStream ─────────────────────────────────────────────────────────
  {
    async function events(chunks: string[]): Promise<StreamEvent[]> {
      const evs: StreamEvent[] = [];
      for await (const e of parseSseStream(streamFrom(chunks).getReader())) evs.push(e);
      return evs;
    }
    // Event split across read boundaries must still parse.
    const split = await events([`data: ${JSON.stringify({ choices: [{ delta: { content: "hi" } }] })}`, "\n", "\n", DONE]);
    check("sse: text across chunk boundary", split.some((e) => e.type === "text" && e.text === "hi"));
    check("sse: [DONE] yields done", split.at(-1)?.type === "done");

    const usage = await events([delta("a"), usageEvent(7, 3, 0.01), DONE]);
    const u = usage.find((e) => e.type === "usage");
    check("sse: usage parsed", u?.type === "usage" && u.promptTokens === 7 && u.completionTokens === 3 && u.costUsd === 0.01);
    check("sse: cached tokens default to 0 when unreported", u?.type === "usage" && u.cachedTokens === 0);

    // C1: a provider prompt_tokens_details.cached_tokens chunk reaches ProviderUsage.
    const cachedEvs = await events([
      dataEvent({ choices: [], usage: { prompt_tokens: 9, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 6 } } }),
      DONE,
    ]);
    const cu = cachedEvs.find((e) => e.type === "usage");
    check("sse: cached tokens parsed from prompt_tokens_details", cu?.type === "usage" && cu.cachedTokens === 6);

    const errd = await events([delta("a"), errorEvent("boom"), delta("never"), DONE]);
    check("sse: error event surfaces", errd.some((e) => e.type === "error" && e.rawMessage === "boom"));
    check("sse: stops after error (no later text)", !errd.some((e) => e.type === "text" && e.text === "never"));

    const hb = await events([":heartbeat\n\n", "data: not-json\n\n", delta("ok"), DONE]);
    check("sse: heartbeats/non-JSON skipped", hb.filter((e) => e.type === "text").length === 1);

    check("sse: extractUsage rejects non-finite", extractUsage({ usage: { prompt_tokens: NaN, completion_tokens: 2 } }) === null);
    check("sse: extractUsage rejects missing", extractUsage({ usage: { prompt_tokens: 5 } }) === null);
  }

  // ── pump: happy path (text + usage) ─────────────────────────────────────────
  {
    const { hooks, rec } = makeHooks();
    const out = await collect(pumpTurn(sseUpstream([delta("Hello"), delta(" world"), usageEvent(10, 5, null), DONE]), hooks));
    check("pump: live deltas forwarded before FINAL", out.split(FINAL_MARKER)[0] === "Hello world");
    check("pump: FINAL_MARKER carries cleaned reply", out.includes(FINAL_MARKER + "Hello world"));
    check("pump: persistReply called once with cleaned", rec.persistCalled && rec.persistArgs?.cleaned === "Hello world");
    check("pump: meterTurn got assembled", rec.meter?.assembled === "Hello world");
    check("pump: meterTurn got provider usage", rec.meter?.providerUsage?.promptTokens === 10 && rec.meter?.providerUsage?.completionTokens === 5);
    check("pump: meterTurn got persisted ids", rec.meter?.messageId === "m1" && rec.meter?.swipeId === 0);
    check("pump: ttft + duration captured", rec.meter !== null && rec.meter.ttftMs !== null && rec.meter.durationMs >= 0);
  }

  // ── pump: no usage chunk → providerUsage null (route estimates) ─────────────
  {
    const { hooks, rec } = makeHooks();
    await collect(pumpTurn(sseUpstream([delta("hi"), DONE]), hooks));
    check("pump: providerUsage null when no usage chunk", rec.meter?.providerUsage === null);
  }

  // ── pump: empty cleaned → no FINAL, no persist, meter with cleaned="" ───────
  {
    const { hooks, rec } = makeHooks({ cleanReply: () => "" });
    const out = await collect(pumpTurn(sseUpstream([delta("garbage"), DONE]), hooks));
    check("pump: empty reply emits no FINAL_MARKER", !out.includes(FINAL_MARKER));
    check("pump: empty reply does not persist", rec.persistCalled === false);
    check("pump: empty reply still meters (release path)", rec.meter?.cleaned === "" && rec.meter?.messageId === null);
  }

  // ── pump: mid-stream error → ERROR_MARKER + partial still persisted ─────────
  {
    const { hooks, rec } = makeHooks();
    const out = await collect(pumpTurn(sseUpstream([delta("Hi"), errorEvent("sk-secret leaked"), delta("dropped"), DONE]), hooks));
    check("pump: mid-stream error classified (raw passed to hook)", rec.midErr === "sk-secret leaked");
    check("pump: ERROR_MARKER emitted", out.includes(ERROR_MARKER));
    check("pump: classified code on wire", decodeError(out)?.code === "bad");
    check("pump: partial reply persisted", rec.persistArgs?.cleaned === "Hi");
    check("pump: partial reply gets FINAL_MARKER", out.includes(FINAL_MARKER + "Hi"));
  }

  // ── pump: continue mode (finalize glues base) ───────────────────────────────
  {
    const { hooks, rec } = makeHooks({ finalize: (c) => `BASE ${c}` });
    const out = await collect(pumpTurn(sseUpstream([delta("more"), DONE]), hooks));
    check("pump: persisted finalText is joined whole", rec.persistArgs?.finalText === "BASE more");
    check("pump: persisted cleaned is just the new text", rec.persistArgs?.cleaned === "more");
    check("pump: FINAL_MARKER carries joined whole", out.includes(FINAL_MARKER + "BASE more"));
    check("pump: meterTurn finalText is joined whole", rec.meter?.finalText === "BASE more");
  }

  // ── pump: transport exception while reading → classifyTransportError ────────
  {
    const { hooks, rec } = makeHooks();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("data: {bad")); // no \n\n, never completes an event
        controller.error(new Error("conn reset"));
      },
    });
    const out = await collect(pumpTurn(new Response(body), hooks));
    check("pump: transport error passed to hook", rec.transportErr instanceof Error);
    check("pump: transport error rides ERROR_MARKER", decodeError(out)?.code === "provider_down");
    check("pump: no text/persist on transport failure", rec.persistCalled === false && rec.meter?.assembled === "");
  }

  // ── pump: client disconnect → drains-to-persist the FULL reply ──────────────
  {
    const { hooks, rec } = makeHooks();
    const stream = pumpTurn(sseUpstream([delta("part1"), delta("part2"), usageEvent(4, 4, null), DONE]), hooks);
    const reader = stream.getReader();
    await reader.read(); // consume the first forwarded chunk...
    await reader.cancel(); // ...then disconnect: subsequent emit() throws → clientGone
    await withTimeout(rec.whenMetered);
    check("pump: drains full reply after disconnect (persist)", rec.persistArgs?.cleaned === "part1part2");
    check("pump: drains full reply after disconnect (meter)", rec.meter?.assembled === "part1part2");
    check("pump: still meters provider usage after disconnect", rec.meter?.providerUsage?.promptTokens === 4);
  }

  // ── #24 A: mid-stream provider error event reclaims the upstream (the fix) ──
  {
    const { hooks, rec } = makeHooks();
    const { upstream, cancelled } = recordingUpstream([delta("Hi"), errorEvent("boom")]);
    const out = await collect(pumpTurn(upstream, hooks));
    check("pump #24A: upstream cancelled on mid-stream error event", cancelled.called);
    check("pump #24A: partial reply still persisted", rec.persistArgs?.cleaned === "Hi");
    check("pump #24A: ERROR_MARKER still on wire", out.includes(ERROR_MARKER));
  }

  // ── #24 B: happy [DONE] — unconditional cancel is harmless, reply intact ────
  {
    const { hooks, rec } = makeHooks();
    // Open body (autoClose:false) so the finally cancel actively FIRES even on the
    // happy path — proving it doesn't truncate the already-persisted reply.
    const { upstream, cancelled } = recordingUpstream([delta("part1"), delta("part2"), DONE]);
    await collect(pumpTurn(upstream, hooks));
    check("pump #24B: full reply persisted (cancel after loop can't truncate)", rec.persistArgs?.cleaned === "part1part2");
    check("pump #24B: unconditional cancel fires yet does no harm", cancelled.called);
  }

  // ── #24 C: client disconnect — cancel doesn't cut the drain-to-persist ──────
  {
    const { hooks, rec } = makeHooks();
    const { upstream, cancelled } = recordingUpstream([delta("part1"), delta("part2"), DONE]);
    const stream = pumpTurn(upstream, hooks);
    const reader = stream.getReader();
    await reader.read(); // consume the first forwarded chunk...
    await reader.cancel(); // ...then disconnect the OUTPUT stream → clientGone
    await withTimeout(rec.whenMetered);
    check("pump #24C: drains full reply after disconnect (persist)", rec.persistArgs?.cleaned === "part1part2");
    check("pump #24C: upstream reclaimed after the drain", cancelled.called);
  }

  // ── #24 D: transport error — rejecting cancel() swallowed, still finishes ───
  {
    const { hooks, rec } = makeHooks();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("data: {bad")); // no \n\n, never completes an event
        controller.error(new Error("conn reset")); // stream errored → cancel() rejects
      },
    });
    const out = await collect(pumpTurn(new Response(body), hooks));
    await withTimeout(rec.whenMetered); // finishes despite awaiting a rejecting cancel()
    check("pump #24D: transport error still rides ERROR_MARKER", decodeError(out)?.code === "provider_down");
    check("pump #24D: no persist on transport failure", rec.persistCalled === false && rec.meter?.assembled === "");
  }

  // ── Item 21: bodyless upstream → classified error, hold released, no crash ──
  // Was `upstream.body!.getReader()` — a null-deref crash if a raw provider/proxy
  // Response ever arrives bodyless. The guard must emit the error channel, release
  // the wallet hold (meterTurn on the empty path), and NOT persist.
  {
    const { hooks, rec } = makeHooks();
    const out = await collect(pumpTurn(new Response(null, { status: 200 }), hooks));
    check("pump #21: bodyless upstream classified as transport error", rec.transportErr instanceof Error);
    check("pump #21: bodyless upstream rides ERROR_MARKER (no crash)", decodeError(out)?.code === "provider_down");
    check("pump #21: wallet hold released via meterTurn (empty result)", rec.meter !== null && rec.meter?.assembled === "");
    check("pump #21: nothing persisted on a bodyless upstream", rec.persistCalled === false);
  }

  // ── onStreamEnd: the concurrency slot comes back on EVERY exit ─────────────
  // The route hands the chat slot (chat-concurrency.ts) to the pump and never
  // touches it again, so a path that forgets to call this leaks a slot for the
  // life of the process — the cap silently shrinks until every turn 503s.
  {
    // Normal completion, and BEFORE the client sees the close: a client that
    // fires its next turn the instant the stream ends must find the slot free.
    let ended = 0;
    let endedBeforeClose = false;
    const { hooks, rec } = makeHooks({
      async persistReply(args) {
        endedBeforeClose = ended === 1; // persist runs after onStreamEnd, before close
        rec.persistCalled = true;
        rec.persistArgs = args;
        return { messageId: "m1", swipeId: 0 };
      },
    });
    await collect(
      pumpTurn(sseUpstream([delta("hi"), usageEvent(1, 1), DONE]), hooks, {
        onStreamEnd: () => { ended++; },
      })
    );
    await withTimeout(rec.whenMetered);
    check("pump slot: released exactly once on a normal turn", ended === 1, `calls=${ended}`);
    check("pump slot: released BEFORE persist + close (no race with the next turn)", endedBeforeClose);
  }
  {
    // Transport error mid-stream.
    let ended = 0;
    const { hooks, rec } = makeHooks();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode("data: {bad"));
        controller.error(new Error("conn reset"));
      },
    });
    await collect(pumpTurn(new Response(body), hooks, { onStreamEnd: () => { ended++; } }));
    await withTimeout(rec.whenMetered);
    check("pump slot: released on a transport failure", ended === 1, `calls=${ended}`);
  }
  {
    // Bodyless upstream — the early return, the one path with no finally.
    let ended = 0;
    const { hooks } = makeHooks();
    await collect(
      pumpTurn(new Response(null, { status: 200 }), hooks, { onStreamEnd: () => { ended++; } })
    );
    check("pump slot: released on a bodyless upstream", ended === 1, `calls=${ended}`);
  }

  console.log(`\n=== ${pass} passed, ${fail} failed ===`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
