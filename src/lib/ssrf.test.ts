import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The DNS seam: assertPublicUrl / safeFetch resolve hostnames via node:dns.
vi.mock("node:dns/promises", () => {
  const lookup = vi.fn();
  return { lookup, default: { lookup } };
});

import { lookup } from "node:dns/promises";
import {
  assertByokUrl,
  assertPublicUrl,
  checkByokUrl,
  checkPublicUrl,
  isPrivateAddr,
  safeFetch,
  SsrfError,
} from "@/lib/ssrf";

const lookupMock = vi.mocked(lookup);
const PUBLIC_IP = "93.184.216.34"; // example.com

function redirect(location: string, status = 302): Response {
  return new Response(null, { status, headers: { location } });
}

beforeEach(() => {
  // Default: every hostname resolves to a public address unless a test overrides.
  lookupMock.mockResolvedValue([{ address: PUBLIC_IP, family: 4 }] as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("checkPublicUrl (structural, sync)", () => {
  it("accepts a normal public URL", () => {
    expect(checkPublicUrl("https://example.com/card.png")).toEqual({ url: expect.any(URL) });
  });

  it.each([
    ["non-http scheme", "file:///etc/passwd"],
    ["localhost", "http://localhost/x.png"],
    ["loopback v4", "http://127.0.0.1/x.png"],
    ["cloud metadata", "http://169.254.169.254/latest/meta-data/"],
    ["private v4", "http://10.0.0.1/x.png"],
    ["decimal-encoded loopback", "http://2130706433/x.png"], // URL folds → 127.0.0.1
    ["hex-encoded loopback", "http://0x7f000001/x.png"],
    ["IPv6 loopback", "http://[::1]/x.png"],
    ["IPv4-mapped IPv6 loopback", "http://[::ffff:127.0.0.1]/x.png"],
    [".internal suffix", "http://foo.internal/x.png"],
  ])("rejects %s", (_label, url) => {
    expect(checkPublicUrl(url)).toHaveProperty("error");
  });
});

describe("isPrivateAddr", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "192.168.1.1",
    "172.16.0.1",
    "169.254.169.254",
    "100.64.0.1", // CGNAT
    "::1",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1", // IPv4-mapped, dotted form
    "::ffff:7f00:1", // IPv4-mapped, hex form (= 127.0.0.1)
  ])("flags %s as private", (addr) => {
    expect(isPrivateAddr(addr)).toBe(true);
  });

  it.each(["8.8.8.8", "93.184.216.34", "2001:4860:4860::8888", "::ffff:8.8.8.8"])(
    "allows public %s",
    (addr) => {
      expect(isPrivateAddr(addr)).toBe(false);
    },
  );
});

describe("assertPublicUrl (resolves DNS)", () => {
  it("rejects a public hostname that resolves to a private IP (rebinding)", async () => {
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }] as never);
    const result = await assertPublicUrl("http://rebind.example.com/card.png");
    expect(result).toHaveProperty("error");
  });

  it("rejects when ANY resolved address is private", async () => {
    lookupMock.mockResolvedValue([
      { address: PUBLIC_IP, family: 4 },
      { address: "169.254.169.254", family: 4 },
    ] as never);
    expect(await assertPublicUrl("http://mixed.example.com/")).toHaveProperty("error");
  });

  it("accepts a hostname that resolves to a public IP", async () => {
    const result = await assertPublicUrl("https://example.com/card.png");
    expect(result).toHaveProperty("url");
  });

  it("treats a DNS failure as a rejection, never a pass", async () => {
    lookupMock.mockRejectedValue(new Error("ENOTFOUND"));
    expect(await assertPublicUrl("http://nope.example.com/")).toHaveProperty("error");
  });

  it("short-circuits on a structural failure without resolving DNS", async () => {
    expect(await assertPublicUrl("http://127.0.0.1/x")).toHaveProperty("error");
    expect(lookupMock).not.toHaveBeenCalled();
  });
});

describe("safeFetch (redirect-safe)", () => {
  it("follows a redirect to a public host and returns the final response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(redirect("https://cdn.example.com/real.png"))
      .mockResolvedValueOnce(new Response("card-bytes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await safeFetch("https://example.com/card.png");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("card-bytes");
    // Redirects are followed manually, not by the runtime.
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
  });

  it("blocks a redirect that points at cloud metadata", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(redirect("http://169.254.169.254/latest/"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(safeFetch("https://example.com/card.png")).rejects.toBeInstanceOf(SsrfError);
    // The metadata endpoint was never contacted.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks a redirect to a hostname that resolves inward", async () => {
    lookupMock
      .mockResolvedValueOnce([{ address: PUBLIC_IP, family: 4 }] as never) // origin
      .mockResolvedValueOnce([{ address: "10.0.0.9", family: 4 }] as never); // redirect target
    const fetchMock = vi.fn().mockResolvedValueOnce(redirect("https://internal.example.com/"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(safeFetch("https://example.com/card.png")).rejects.toBeInstanceOf(SsrfError);
  });

  it("drains the abandoned body of a redirect hop", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const hop = redirect("https://cdn.example.com/real.png");
    // `new Response(null).body` is null and read-only — install a stub body so
    // the drain path is observable.
    Object.defineProperty(hop, "body", { value: { cancel } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(hop)
      .mockResolvedValueOnce(new Response("card-bytes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await safeFetch("https://example.com/card.png");
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("enforces the redirect hop cap", async () => {
    // Always redirects to another (public) host → must give up, not loop forever.
    const fetchMock = vi.fn(async () => redirect("https://example.com/next"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(safeFetch("https://example.com/start", {}, 2)).rejects.toBeInstanceOf(SsrfError);
    expect(fetchMock).toHaveBeenCalledTimes(3); // hops 0,1,2 then bail
  });
});

describe("isPrivateAddr — reserved ranges beyond RFC1918 (2026-10-07 audit)", () => {
  it.each([
    "::", // unspecified
    "0:0:0:0:0:0:0:1", // long-hand loopback — normalized to ::1 before the test
    "2002:7f00:1::1", // 6to4 embedding 127.0.0.1
    "2001:0:abcd::1", // Teredo
    "2001::1", // Teredo with the zero group compressed away
    "64:ff9b::7f00:1", // NAT64 embedding 127.0.0.1
    "ff02::1", // multicast
    "192.0.0.8", // IETF protocol assignments
    "198.18.0.1", // benchmarking
    "224.0.0.1", // multicast
    "240.0.0.1", // reserved
    "255.255.255.255", // broadcast
  ])("flags %s as private", (addr) => {
    expect(isPrivateAddr(addr)).toBe(true);
  });

  it.each(["2606:4700::1111", "2a00:1450:4001:80b::200e", "2001:4860:4860::8888", "223.255.255.1"])(
    "still allows public %s",
    (addr) => {
      expect(isPrivateAddr(addr)).toBe(false);
    },
  );
});

describe("BYOK base-URL gate honours CHAR_ALLOW_PRIVATE_BYOK", () => {
  it("blocks a private BYOK URL by default (flag unset)", async () => {
    vi.stubEnv("CHAR_ALLOW_PRIVATE_BYOK", "");
    expect(checkByokUrl("http://localhost:11434/v1")).toHaveProperty("error");
    expect(await assertByokUrl("http://127.0.0.1:11434/v1")).toHaveProperty("error");
  });

  it("an explicit off-token stays blocked", () => {
    vi.stubEnv("CHAR_ALLOW_PRIVATE_BYOK", "off");
    expect(checkByokUrl("http://10.0.0.1/v1")).toHaveProperty("error");
  });

  it("the dev flag allows a private host but never a non-http scheme", async () => {
    vi.stubEnv("CHAR_ALLOW_PRIVATE_BYOK", "1");
    expect(checkByokUrl("http://localhost:11434/v1")).toHaveProperty("url");
    expect(await assertByokUrl("http://127.0.0.1:11434/v1")).toHaveProperty("url");
    expect(checkByokUrl("file:///etc/passwd")).toHaveProperty("error");
  });

  it("a public BYOK URL passes with the flag off", async () => {
    vi.stubEnv("CHAR_ALLOW_PRIVATE_BYOK", "");
    expect(await assertByokUrl("https://openrouter.ai/api/v1")).toHaveProperty("url");
  });
});
