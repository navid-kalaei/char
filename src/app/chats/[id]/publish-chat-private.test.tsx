// Publishing a PRIVATE chat: the body carries `transcript`, the preview comes
// from the decrypted messages (never server text), and the confirm says it is a
// copy. A normal chat shows none of that and sends no transcript.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatPublishModals, PRIVATE_PUBLISH_COPY_LINE, type ChatPublishInfo } from "./publish-chat";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...a: unknown[]) => apiSend(...a),
  ApiError: class ApiError extends Error {},
}));
vi.mock("@/lib/private-chat/publish-transcript", () => ({
  publishTranscriptFor: (msgs: Array<{ role: string; content: string }>) =>
    msgs.map((m) => ({ role: m.role, content: m.content })),
}));

const info: ChatPublishInfo = {
  chatId: "chat1",
  characterName: "Suki",
  characterAvatar: null,
  previewMessages: [{ role: "character", content: "SERVER-TEXT" }],
  visibleMessageCount: 99,
  speakerName: "Nav",
  characterPublic: true,
  characterPublish: null,
  persona: null,
  publisher: { name: "N", handle: "nav" },
  published: null,
};
const decrypted = [
  { role: "character", content: "decrypted hello" },
  { role: "user", content: "decrypted reply" },
] as never;

afterEach(() => vi.clearAllMocks());

const run = () => {
  fireEvent.click(screen.getByRole("checkbox", { name: /I understand publishing is permanent/i }));
  fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
};

describe("publish a private chat", () => {
  it("shows the copy line, previews decrypted text, and sends the transcript", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/x" });
    render(
      <ChatPublishModals info={info} chatTitle="T" open="publish" onClose={vi.fn()} privateMessages={decrypted} />,
    );
    expect(screen.getByText(PRIVATE_PUBLISH_COPY_LINE)).toBeInTheDocument();
    expect(screen.getByText("decrypted hello")).toBeInTheDocument();
    expect(screen.queryByText("SERVER-TEXT")).toBeNull();
    expect(screen.getByText(/Full transcript \(2 msgs/)).toBeInTheDocument();
    run();
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    const body = apiSend.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(body.transcript).toEqual([
      { role: "character", content: "decrypted hello" },
      { role: "user", content: "decrypted reply" },
    ]);
  });

  it("a normal chat: no copy line, no transcript in the body", async () => {
    apiSend.mockResolvedValueOnce({ publicId: "s1", url: "/s/s1/x" });
    render(<ChatPublishModals info={info} chatTitle="T" open="publish" onClose={vi.fn()} />);
    expect(screen.queryByText(PRIVATE_PUBLISH_COPY_LINE)).toBeNull();
    expect(screen.getByText("SERVER-TEXT")).toBeInTheDocument();
    run();
    await waitFor(() => expect(apiSend).toHaveBeenCalled());
    expect((apiSend.mock.calls[0]?.[2] as Record<string, unknown>).transcript).toBeUndefined();
  });
});
