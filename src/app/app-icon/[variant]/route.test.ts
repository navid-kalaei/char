// @vitest-environment node
import { describe, expect, it } from "vitest";
import manifest from "../../manifest";
import { GET, generateStaticParams } from "./route";

const get = (variant: string) =>
  GET(new Request(`http://x/app-icon/${variant}`), { params: Promise.resolve({ variant }) });

describe("app-icon route", () => {
  it("prerenders exactly the icons the manifest lists", () => {
    const listed = manifest()
      .icons?.map((i) => i.src)
      .filter((s) => s.startsWith("/app-icon/"))
      .map((s) => s.slice("/app-icon/".length));
    expect(generateStaticParams().map((p) => p.variant).sort()).toEqual(listed?.sort());
  });

  it("serves a PNG for a known variant and 404s anything else", async () => {
    const ok = await get("192");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect((await get("1024")).status).toBe(404);
  });
});
