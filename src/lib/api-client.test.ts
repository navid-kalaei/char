import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiBlob, apiGet, apiSend, NETWORK_ERROR_MESSAGE, NetworkError } from "@/lib/api-client";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(res: Response) {
  const fetchMock = vi.fn().mockResolvedValue(res);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
const ok = (body: unknown = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

describe("apiSend", () => {
  it("JSON-encodes a plain object body and sets Content-Type", async () => {
    const fetchMock = stubFetch(ok({ saved: true }));
    await apiSend("PATCH", "/api/x", { a: 1 });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.body).toBe(JSON.stringify({ a: 1 }));
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("passes FormData through untouched (no JSON Content-Type, no stringify)", async () => {
    const fetchMock = stubFetch(ok({ characterId: "c1" }));
    const fd = new FormData();
    fd.append("avatar", new Blob(["x"]), "a.png");
    await apiSend("POST", "/api/upload", fd);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.body).toBeInstanceOf(FormData);
    // The browser sets multipart Content-Type + boundary — we must NOT force JSON.
    expect((init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
  });

  it("throws ApiError carrying the server's { error } message on a non-2xx", async () => {
    stubFetch(new Response(JSON.stringify({ error: "nope" }), { status: 400 }));
    await expect(apiSend("DELETE", "/api/x")).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "nope",
    });
    await expect(apiSend("DELETE", "/api/x")).rejects.toBeInstanceOf(ApiError);
  });
});

// VT-135: a request that never got a response rejected with the browser's own
// TypeError ("Failed to fetch" / "Load failed"), and ~46 sites show
// `err.message`, so a failed comment post read "Failed to fetch".
describe("network failure", () => {
  it("rejects with a NetworkError that says something a user can act on", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const err: unknown = await apiSend("POST", "/api/x", { a: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NetworkError);
    expect(err).not.toBeInstanceOf(ApiError);
    expect((err as Error).message).toBe(NETWORK_ERROR_MESSAGE);
    expect((err as Error).message).not.toMatch(/fetch/i);
  });

  it("apiGet and apiBlob map it the same way", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Load failed")));
    await expect(apiGet("/api/x")).rejects.toBeInstanceOf(NetworkError);
    await expect(apiBlob("/api/x")).rejects.toBeInstanceOf(NetworkError);
  });

  it("an abort passes through untouched — it is the caller's own doing", async () => {
    const abort = new DOMException("The operation was aborted.", "AbortError");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abort));
    await expect(apiSend("POST", "/api/x")).rejects.toBe(abort);
  });
});
