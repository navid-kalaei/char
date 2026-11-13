import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BindKeyOwner } from "@/lib/private-chat/bind-key-owner";

const bindOwner = vi.hoisted(() => vi.fn());
vi.mock("@/lib/private-chat/key-session", () => ({ bindOwner }));

describe("BindKeyOwner — the key session's one owner bind", () => {
  it("binds the signed-in user, rebinds on a change, and binds null for a guest", () => {
    const view = render(<BindKeyOwner userId="user-1" />);
    expect(bindOwner).toHaveBeenLastCalledWith("user-1");
    view.rerender(<BindKeyOwner userId="user-2" />);
    expect(bindOwner).toHaveBeenLastCalledWith("user-2");
    view.rerender(<BindKeyOwner userId={null} />);
    expect(bindOwner).toHaveBeenLastCalledWith(null);
    expect(bindOwner).toHaveBeenCalledTimes(3);
  });
});
