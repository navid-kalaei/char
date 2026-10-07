import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => {
  const lookup = vi.fn();
  return { lookup, default: { lookup } };
});

import { lookup } from "node:dns/promises";
import { rejectedByokUrl } from "@/lib/connection/byok-urls";

const lookupMock = vi.mocked(lookup);

beforeEach(() => {
  vi.stubEnv("CHAR_ALLOW_PRIVATE_BYOK", "");
  lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("rejectedByokUrl", () => {
  it("is null when every URL field is blank", async () => {
    expect(await rejectedByokUrl({ reverseProxy: "", customUrl: "  ", azureBaseUrl: "" })).toBeNull();
  });

  it("is null when every URL is public", async () => {
    expect(
      await rejectedByokUrl({ reverseProxy: "https://proxy.example/v1", customUrl: "https://llm.example/v1" }),
    ).toBeNull();
  });

  it("names the field that points at a loopback literal", async () => {
    const bad = await rejectedByokUrl({ reverseProxy: "http://127.0.0.1:5432/" });
    expect(bad?.field).toBe("reverseProxy");
  });

  it("catches a public hostname that RESOLVES inward, on azureBaseUrl too", async () => {
    lookupMock.mockResolvedValue([{ address: "10.0.0.5", family: 4 }] as never);
    const bad = await rejectedByokUrl({ azureBaseUrl: "https://rebind.example.com/" });
    expect(bad?.field).toBe("azureBaseUrl");
  });

  it("rejects a non-http scheme regardless of host", async () => {
    expect((await rejectedByokUrl({ customUrl: "file:///etc/passwd" }))?.field).toBe("customUrl");
  });
});
