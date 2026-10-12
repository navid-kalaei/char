import { describe, expect, it } from "vitest";
import {
  CHAT_SORTS,
  CHAT_SORT_LABELS,
  CHAT_VIEWS,
  CHAT_VIEW_LABELS,
  DEFAULT_CHAT_SORT,
  DEFAULT_CHAT_VIEW,
  parseChatSort,
  parseChatView,
} from "@/lib/chat/chat-list-arrange";

// The arranging itself (view, window, search, sort) runs in SQL and is covered
// by `npm run test:chat-list-paging`; this pins the URL vocabulary.
describe("chat list vocabulary", () => {
  it("parses sorts and labels every member; unknown → default", () => {
    for (const s of CHAT_SORTS) {
      expect(parseChatSort(s)).toBe(s);
      expect(CHAT_SORT_LABELS[s].length).toBeGreaterThan(0);
    }
    for (const bad of ["", "nope", null, undefined]) expect(parseChatSort(bad)).toBe(DEFAULT_CHAT_SORT);
  });

  it("parses views and labels every member; unknown → the default", () => {
    for (const v of CHAT_VIEWS) {
      expect(parseChatView(v)).toBe(v);
      expect(CHAT_VIEW_LABELS[v].length).toBeGreaterThan(0);
    }
    for (const bad of ["", "nope", "ARCHIVED", null, undefined]) {
      expect(parseChatView(bad)).toBe(DEFAULT_CHAT_VIEW);
    }
  });
});
