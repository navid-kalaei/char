import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  GALLERY_PATH,
  INBOX_PATH,
  STORIES_PATH,
  characterUrl,
  isCharacterPage,
  isPublicGroupPage,
  profileUrl,
  startChatUrl,
  startUrl,
  storiesIndexUrl,
  tagUrl,
} from "@/lib/community/urls";

describe("startUrl", () => {
  it("carries the guest studio's draft only when given, URL-encoded", () => {
    expect(startUrl("abc")).toBe("/start/abc");
    expect(startUrl("abc", { to: "images" })).toBe("/start/abc?to=images");
    expect(startUrl("abc", { to: "images", prompt: "a cat & a hat" })).toBe(
      "/start/abc?to=images&prompt=a+cat+%26+a+hat",
    );
    // A blank draft is no draft — the key never appears.
    expect(startUrl("abc", { to: "images", prompt: "" })).toBe("/start/abc?to=images");
  });
});

describe("isCharacterPage", () => {
  it("matches only /c/<id>…", () => {
    expect(isCharacterPage(characterUrl("abc"))).toBe(true);
    expect(isCharacterPage(characterUrl("abc", "Astrid"))).toBe(true);
    expect(isCharacterPage("/c")).toBe(false);
    expect(isCharacterPage(tagUrl("x"))).toBe(false);
    expect(isCharacterPage(null)).toBe(false);
  });
});

describe("isPublicGroupPage", () => {
  it("accepts the (public) pages and their indexes", () => {
    for (const p of ["/", tagUrl("x"), profileUrl("h"), GALLERY_PATH, `${GALLERY_PATH}/x`, STORIES_PATH, "/p/x"]) {
      expect(isPublicGroupPage(p), p).toBe(true);
    }
  });

  it("rejects paths that leave the group, including prefix look-alikes", () => {
    for (const p of [startChatUrl("abc"), "/login", "/studio/x", "/images/x", INBOX_PATH, "/tos"]) {
      expect(isPublicGroupPage(p), p).toBe(false);
    }
  });

  // Drift guard: a new top-level route under (public) is a page the overlay can
  // navigate to without unmounting its slot — it must be in the list, or RC1
  // (sheet left open over the new page) silently comes back for it.
  it("covers every top-level segment of src/app/(public)", () => {
    const root = path.resolve(import.meta.dirname, "../../app/(public)");
    const segments: string[] = [];
    const walk = (dir: string) => {
      if (existsSync(path.join(dir, "page.tsx"))) segments.push("");
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.startsWith("@")) continue;
        if (/^\(.*\)$/.test(e.name)) walk(path.join(dir, e.name));
        else segments.push(e.name);
      }
    };
    walk(root);
    expect(segments.length).toBeGreaterThan(1);
    for (const s of segments) {
      expect(isPublicGroupPage(s ? `/${s}` : "/"), s || "(discover) /").toBe(true);
    }
  });
});

describe("storiesIndexUrl", () => {
  it("is the bare canonical path when nothing (or only defaults) is set", () => {
    expect(storiesIndexUrl()).toBe(STORIES_PATH);
    expect(storiesIndexUrl({ sort: "trending", time: "any", q: "" })).toBe(STORIES_PATH);
  });

  it("emits only non-default fields, url-encoding the query", () => {
    expect(storiesIndexUrl({ sort: "viewed" })).toBe("/s?sort=viewed");
    expect(storiesIndexUrl({ time: "week" })).toBe("/s?time=week");
    expect(storiesIndexUrl({ q: "dragon tavern", sort: "top", time: "month" })).toBe(
      "/s?q=dragon+tavern&sort=top&time=month",
    );
  });
});
