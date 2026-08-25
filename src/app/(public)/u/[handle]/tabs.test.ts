// The profile's URL vocabulary (./tabs). Pure — no DOM, no server.
// `npx vitest run "src/app/(public)/u/[handle]/tabs.test.ts"`

import { describe, it, expect } from "vitest";
import {
  parseProfileTab,
  profileViewUrl,
  DEFAULT_PROFILE_TAB,
  PROFILE_SORT_LABELS,
} from "./tabs";
import { PROFILE_IMAGE_SORTS } from "@/lib/community/types";
import { parseProfileImageSort } from "@/lib/community/validators";

const BASE = "/u/mika";

describe("profileViewUrl", () => {
  it("omits both defaults so a bare profile URL stays canonical", () => {
    expect(profileViewUrl(BASE, "characters", "top")).toBe(BASE);
  });

  it("carries the SORT through a tab link", () => {
    // The bug this builder exists for: the tab links used to be built straight
    // off the bare basePath, which dropped ?sort= on every tab switch.
    expect(profileViewUrl(BASE, "images", "new")).toBe("/u/mika?tab=images&sort=new");
  });

  it("carries the TAB through a sort link", () => {
    expect(profileViewUrl(BASE, "stories", "new")).toBe("/u/mika?tab=stories&sort=new");
    // ...and going back to the default sort drops only that half.
    expect(profileViewUrl(BASE, "stories", "top")).toBe("/u/mika?tab=stories");
  });

  it("round-trips through the parsers for every tab × sort", () => {
    for (const tab of ["characters", "stories", "images", "personas"] as const) {
      for (const sort of PROFILE_IMAGE_SORTS) {
        const url = profileViewUrl(BASE, tab, sort);
        const q = new URLSearchParams(url.split("?")[1] ?? "");
        expect(parseProfileTab(q.get("tab") ?? undefined)).toBe(tab);
        expect(parseProfileImageSort(q.get("sort") ?? undefined)).toBe(sort);
      }
    }
  });
});

describe("profile vocabularies", () => {
  it("labels exactly the sorts the shared union declares (no second copy)", () => {
    // profile-tabs.tsx used to declare its own ["top","new"]; the labels must
    // now be driven by PROFILE_IMAGE_SORTS, so a new sort can't ship unlabelled.
    expect(Object.keys(PROFILE_SORT_LABELS).sort()).toEqual([...PROFILE_IMAGE_SORTS].sort());
  });

  it("falls back rather than 404ing on junk", () => {
    expect(parseProfileTab("sideways")).toBe(DEFAULT_PROFILE_TAB);
    expect(parseProfileImageSort("sideways")).toBe("top");
  });
});
