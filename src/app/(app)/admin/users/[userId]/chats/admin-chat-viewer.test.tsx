// A private chat is a row and a statement, never a transcript.

import { cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminChatListPage, AdminChatTranscript } from "@/lib/chat/admin-chat-wire";
import { AdminChatViewer } from "./admin-chat-viewer";

vi.mock("@/components/show-more", () => ({ ShowMore: () => null }));

afterEach(cleanup);

const row = {
  chatRef: "cht1",
  title: "Private chat",
  characterId: "card1",
  characterName: "Astrid",
  messageCount: 12,
  lastActivityAt: 1_800_000_000_000,
  modelSummary: [],
  archived: false,
  deleted: false,
  private: true,
};
const first = { items: [row], total: 1 } as unknown as AdminChatListPage;
const transcript: AdminChatTranscript = {
  chat: { ...row, createdAt: 1_800_000_000_000, summary: "", messages: [] },
  timeline: [],
};

describe("AdminChatViewer, private chat", () => {
  it("lists it with a lock and the statement, and opens it to the same statement", () => {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AdminChatViewer userRef="usr1" first={first} initial={transcript} />
      </SWRConfig>,
    );
    // The list row and the pane both carry it.
    expect(screen.getAllByText("Private — content not available").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("admin-private-chat")).toBeInTheDocument();
    // Never the empty-transcript placeholder, which would imply a readable chat.
    expect(screen.queryByText("No messages.")).toBeNull();
  });
});
