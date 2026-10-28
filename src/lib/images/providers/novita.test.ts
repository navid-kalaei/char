// Audit B4: the Novita client parsed provider responses with `JSON.parse(...) as T`
// outside any try. A 200 carrying an HTML error page — proxy, CDN interstitial,
// maintenance splash — threw a bare SyntaxError that escaped the "Novita …" error
// vocabulary entirely, so upstream-error.ts never saw a shape it recognised. On a
// path that has already reserved credit, that is a generic failure the user can't
// act on and an alert nobody can triage.
//
// These stub `fetch` rather than exporting the internals, so what's asserted is
// the real submit → poll → download path, not a helper in isolation.

import { afterEach, describe, expect, it, vi } from "vitest";
import { novitaRender } from "@/lib/images/providers/novita";
import type { ImageRenderRequest } from "@/lib/images/render";

const REQ: ImageRenderRequest = {
  checkpoint: "test.safetensors",
  prompt: "a portrait",
  negative: "blurry",
  width: 832,
  height: 1216,
  steps: 30,
  guidance: 5,
  sampler: "Euler a",
  seed: -1,
};

const DEADLINE = () => Date.now() + 30_000;
const res = (body: string, status = 200) => new Response(body, { status });

/** Answer each fetch in order; extra calls reuse the last reply. `first` is a
 *  separate param so the array is provably non-empty (rule 9 — no `!`). */
function stubFetch(first: Response, ...rest: Response[]) {
  const replies = [first, ...rest];
  let i = 0;
  const spy = vi.fn(() => Promise.resolve((replies[Math.min(i++, replies.length - 1)] ?? first).clone()));
  vi.stubGlobal("fetch", spy);
  return spy;
}

afterEach(() => vi.unstubAllGlobals());

const HTML = "<!doctype html><html><body>502 Bad Gateway</body></html>";

describe("novitaRender response validation (B4)", () => {
  it("classifies an HTML body on submit instead of throwing SyntaxError", async () => {
    stubFetch(res(HTML));
    // The point of the finding: the message must carry the Novita vocabulary
    // AND a slice of the body, not "Unexpected token '<'".
    await expect(novitaRender("k", REQ, DEADLINE())).rejects.toThrow(
      /^Novita submit: response was not JSON: <!doctype html/,
    );
  });

  it("rejects a well-formed JSON body that is missing task_id", async () => {
    stubFetch(res(JSON.stringify({ code: 3, message: "quota exceeded" })));
    await expect(novitaRender("k", REQ, DEADLINE())).rejects.toThrow(
      /^Novita submit: unexpected response shape/,
    );
  });

  it("classifies an HTML body on the poll leg too", async () => {
    stubFetch(res(JSON.stringify({ task_id: "t1" })), res(HTML));
    await expect(novitaRender("k", REQ, DEADLINE())).rejects.toThrow(
      /^Novita task-result: response was not JSON/,
    );
  }, 10_000);

  it("still passes a real success through — schemas must not reject valid bodies", async () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    stubFetch(
      res(JSON.stringify({ task_id: "t1" })),
      res(
        JSON.stringify({
          task: { status: "TASK_STATUS_SUCCEED" },
          images: [{ image_url: "https://cdn.example/x.png" }],
        }),
      ),
      new Response(png, { status: 200 }),
    );
    await expect(novitaRender("k", REQ, DEADLINE())).resolves.toEqual(png);
  }, 10_000);

  it("keeps reading a provider's documented failure reason", async () => {
    stubFetch(
      res(JSON.stringify({ task_id: "t1" })),
      res(JSON.stringify({ task: { status: "TASK_STATUS_FAILED", reason: "nsfw refused" } })),
    );
    await expect(novitaRender("k", REQ, DEADLINE())).rejects.toThrow(/Novita task failed: nsfw refused/);
  }, 10_000);

  it("sends img2img with the strength carried ON the request, not a local constant", async () => {
    const spy = stubFetch(res(HTML));
    await expect(
      novitaRender("k", { ...REQ, init: { imageBase64: "AAA", mime: "image/webp", strength: 0.42 } }, DEADLINE()),
    ).rejects.toThrow(/Novita submit/);
    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v3/async/img2img");
    expect(JSON.parse(String(init.body))).toMatchObject({
      request: { image_base64: "AAA", strength: 0.42 },
    });
  });
});
