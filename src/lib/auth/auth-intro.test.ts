import { describe, expect, it } from "vitest";
import { authIntro, destinationNoun } from "./auth-intro";

describe("authIntro", () => {
  it("names the feature page `next` points at, most-specific prefix first", () => {
    expect(authIntro("login", "/chats")).toBe("Sign in to open your chats.");
    expect(authIntro("signup", "/chats/abc")).toBe("Create a free account to open your chats.");
    expect(destinationNoun("/chats/import")).toBe("chat import");
    expect(destinationNoun("/ideas")).toBe("your characters");
    expect(destinationNoun("/studio")).toBe("the Studio");
    expect(destinationNoun("/personas?x=1")).toBe("your personas");
  });

  it("keeps the default copy for Discover, share links and unknown paths", () => {
    expect(authIntro("login", "/")).toBeUndefined();
    expect(authIntro("login", "/start/abc")).toBeUndefined();
    expect(authIntro("signup", "/settings")).toBeUndefined();
  });

  it("is segment-safe — a prefix never matches a longer sibling route", () => {
    expect(destinationNoun("/charactersx")).toBeNull();
    expect(destinationNoun("/images-of")).toBeNull();
  });
});
