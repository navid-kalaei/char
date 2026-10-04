// VT-135: a comment post that never reached the server showed the browser's raw
// "Failed to fetch". It must say our sentence AND keep the draft, so the user
// can press Post again. Real api-client, fetch stubbed: the mapping lives in
// api-client, and this proves the composer surfaces it.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentComposer } from "@/components/community/comment-forms";
import { NETWORK_ERROR_MESSAGE } from "@/lib/api-client";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh, replace: vi.fn() }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const DRAFT = "The lamp scene is the best part.";

function typeAndPost(compact: boolean) {
  render(<CommentComposer targetKind="character" targetId="abc" signedIn compact={compact} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: DRAFT } });
  fireEvent.click(screen.getByRole("button", { name: "Post" }));
}

describe("CommentComposer — a post that never reaches the server", () => {
  for (const compact of [false, true]) {
    it(`${compact ? "compact rail form" : "page form"}: our sentence, never "Failed to fetch", and the draft stays`, async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
      typeAndPost(compact);

      expect(await screen.findByRole("alert")).toHaveTextContent(NETWORK_ERROR_MESSAGE);
      expect(screen.getByRole("alert")).not.toHaveTextContent(/fetch/i);
      expect(screen.getByRole("textbox")).toHaveValue(DRAFT);
      // Post is live again — retry is one tap.
      await waitFor(() => expect(screen.getByRole("button", { name: "Post" })).toBeEnabled());
      expect(refresh).not.toHaveBeenCalled();
    });
  }

  it("a retry that succeeds clears the draft and the error", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "c1" }), { status: 200, headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    typeAndPost(false);
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveValue(""));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
