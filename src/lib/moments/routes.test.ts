import { describe, expect, it } from "vitest";
import { isFocusedRoute } from "./routes";

// One case per predicate the slot holds on, and the calm neighbours each one
// must NOT catch (the index beside the member, the record pages under the wallet).
describe("isFocusedRoute", () => {
  it.each([
    ["chat room", "/chats/abc123"],
    ["chat room, specific chat", "/chats/abc123/def456"],
    ["studio session", "/studio/abc123"],
    ["studio session, specific session", "/studio/abc123/def456"],
    ["private image viewer", "/images/abc123"],
    ["character page / overlay", "/c/abc123-slug"],
    ["account settings (delete-account dialog)", "/settings/account"],
    ["wallet (in-sheet checkout)", "/settings/billing"],
  ])("holds on the %s", (_name, pathname) => {
    expect(isFocusedRoute(pathname)).toBe(true);
  });

  it.each([
    ["Discover", "/"],
    ["the chats index", "/chats"],
    ["chat import", "/chats/import"],
    ["the studio index", "/studio"],
    ["My images", "/images"],
    ["the gallery", "/i"],
    ["billing payments", "/settings/billing/payments"],
    ["billing usage", "/settings/billing/usage"],
    ["settings", "/settings"],
    ["null", null],
    ["undefined", undefined],
  ])("is calm on %s", (_name, pathname) => {
    expect(isFocusedRoute(pathname)).toBe(false);
  });
});
