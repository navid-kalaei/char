// @vitest-environment node
// F2 (private-chats audit): some providers echo the prompt back in a 4xx body,
// and logUpstreamError/reportUpstream used to forward ≤500 chars of it. For a
// PRIVATE turn they carry the status and the classified code only.

import { afterEach, describe, expect, it, vi } from "vitest";

const reportUpstream = vi.fn();
vi.mock("@/lib/report-error", () => ({ reportUpstream }));

import { handleUpstreamError, logUpstreamError } from "@/lib/inference/upstream-error";

const CANARY = "canary-c0de-echoed-prompt";
const BODY = JSON.stringify({ error: { message: `Invalid request: messages[3].content "${CANARY}" too long` } });

async function settle(): Promise<void> {
  // reportUpstream rides a lazy import().then — let it land.
  await new Promise((r) => setTimeout(r, 0));
}

describe("upstream logging on a private turn", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    reportUpstream.mockReset();
  });

  it("logs and reports status + code, never the body", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const friendly = handleUpstreamError("chat/generate", 400, BODY, { private: true });
    await settle();
    expect(friendly.code).toBe("bad_request"); // classification is unchanged
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain(CANARY);
    expect(logged).toContain("code=bad_request");
    expect(JSON.stringify(reportUpstream.mock.calls)).not.toContain(CANARY);
    expect(reportUpstream).toHaveBeenCalledTimes(1);
  });

  it("a thrown transport error's message is not logged either", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    logUpstreamError("chat/stream", null, new Error(`socket closed after ${CANARY}`), undefined, { private: true });
    await settle();
    expect(JSON.stringify(log.mock.calls)).not.toContain(CANARY);
    expect(JSON.stringify(reportUpstream.mock.calls)).not.toContain(CANARY);
  });

  it("a normal turn still logs the body (the detail ops debug with)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    handleUpstreamError("chat/generate", 400, BODY);
    await settle();
    expect(JSON.stringify(log.mock.calls)).toContain(CANARY);
  });
});
