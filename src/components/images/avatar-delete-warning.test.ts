import { describe, expect, it } from "vitest";
import { avatarDeleteWarning } from "@/components/images/avatar-delete-warning";

describe("avatarDeleteWarning", () => {
  it("is null when no image is anyone's portrait", () => {
    expect(avatarDeleteWarning([{ avatarFor: [] }])).toBeNull();
    expect(avatarDeleteWarning([])).toBeNull();
  });

  it("names the one character whose portrait it is", () => {
    expect(avatarDeleteWarning([{ avatarFor: ["Mirelle"] }])).toBe(
      "This image is Mirelle’s portrait. It keeps showing, but Mirelle can’t be published with it once the original is deleted.",
    );
  });

  it("joins several characters and de-duplicates across a batch", () => {
    const w = avatarDeleteWarning([{ avatarFor: ["Mirelle", "Sander"] }, { avatarFor: ["Sander", "Wren"] }, { avatarFor: [] }]);
    expect(w).toBe(
      "These include the portrait of Mirelle, Sander and Wren. It keeps showing, but they can’t be published with it once the original is deleted.",
    );
  });
});
