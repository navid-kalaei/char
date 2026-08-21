// The creator's REAL avatar generation wiring (roadmap creator-avatar-prompts §1).
//
// What must hold, per flow (a) — early-create:
//   • Generation needs a lineage to root in (§10.2): the first Generate click
//     creates the character (no avatar) and only then opens the modal; a missing
//     name blocks with a message, not a dead button.
//   • The money/safety failures are PRODUCT STATES inside the creator (rule 13):
//     402 shows price vs balance + a top-up path; 422 says nothing was charged.
//     These render through the REAL ImageStudio — only the wand and the wire are
//     mocked here.
//   • An applied image becomes a candidate `File` (byte copy, §10.3) and the
//     final Create becomes a PUT carrying `baseCardId` + the avatar bytes; with
//     no generation the original POST path is untouched.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { BlankCharacterEditor } from "./character-creator";
import { BILLING_BALANCE_API, CHARACTERS_API, IMAGES_GENERATE_API } from "@/lib/api-urls";

const apiSend = vi.fn();
/** key → { data, error } for whatever `useApiQuery` is asked for. */
let responses: Record<string, { data?: unknown; error?: Error }> = {};

// The full editor these cases exercise is its own page now
// (/characters/new) — `BlankCharacterEditor`, no props, no searchParams
// reading. Everything below is unchanged: the editor itself did not move.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: (key: string | null) => {
    const r = key ? responses[key] : undefined;
    return { data: r?.data, error: r?.error, isLoading: key != null && r === undefined, mutate: vi.fn() };
  },
}));

// The wand's behaviour is covered where it lives; here both its faces (the
// studio hook, the per-field chip) only need to render inertly.
vi.mock("@/components/generate-wand", () => ({
  useGenerateWand: () => ({ trigger: null, panel: null, recordOutcome: vi.fn() }),
  GenerateWand: () => null,
}));

const MODEL = {
  id: "realistic",
  name: "Realistic",
  hintTag: "photorealistic",
  priceMicroPerImage: 20_000, // $0.02
  explicitCapable: true,
  promptFormat: "booru" as const,
};
const IMAGE = { id: "img-1", hash: "a".repeat(64), url: `/img/${"a".repeat(64)}` };
const LINEAGE = "lin-new";
// The humane SHORT ref. The create response carries it and the follow-up PUT
// addresses the character by it (§10 A2) — the internal lineage id is only the
// avatar-generation subject now.
const LINEAGE_REF = "lnnew2qte4fk";

/** Wire the creator's dependencies for a character that early-creates as LINEAGE. */
function wireHappyModal() {
  responses[BILLING_BALANCE_API] = { data: { availableMicro: 5_000_000, availableUsd: 5 } };
  responses[IMAGES_GENERATE_API] = { data: { models: [MODEL] } };
  responses[`/api/images?characterLineageId=${LINEAGE}`] = { data: { images: [] } };
}

function nameCharacter(name: string) {
  fireEvent.change(screen.getByPlaceholderText(/seraphina/i), { target: { value: name } });
}

function clickGenerateAvatar() {
  fireEvent.click(screen.getByRole("button", { name: /generate ai avatar/i }));
}

/** apiSend stub routing by URL; create resolves with the early-create pair. */
function routeApiSend(
  onGenerate: () => Promise<unknown>,
  onSave: (method: string, fd: FormData) => Promise<unknown> = () =>
    Promise.resolve({ characterId: LINEAGE, shortId: LINEAGE_REF, cardId: "card-2" }),
) {
  apiSend.mockImplementation((method: string, url: string, body?: unknown) => {
    if (url === CHARACTERS_API && method === "POST") {
      return Promise.resolve({ characterId: LINEAGE, shortId: LINEAGE_REF, cardId: "card-1" });
    }
    if (url === IMAGES_GENERATE_API) return onGenerate();
    if (url === `/api/characters/${LINEAGE_REF}`) return onSave(method, body as FormData);
    return Promise.reject(new Error(`unexpected call: ${method} ${url}`));
  });
}

beforeEach(() => {
  apiSend.mockReset();
  responses = {};
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn());
  URL.createObjectURL = vi.fn(() => "blob:mock");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("creator avatar generation — the early-create gate", () => {
  it("blocks generation without a name instead of creating a nameless character", () => {
    render(<BlankCharacterEditor />);
    clickGenerateAvatar();
    expect(screen.getByRole("alert")).toHaveTextContent(/name your character first/i);
    expect(apiSend).not.toHaveBeenCalled();
  });

  it("first Generate click creates the character (no avatar) and opens the modal", async () => {
    wireHappyModal();
    routeApiSend(() => Promise.resolve({ ...IMAGE, explicit: false, verdict: "allow" }));
    render(<BlankCharacterEditor />);
    nameCharacter("Mirelle");
    clickGenerateAvatar();

    await screen.findByText(/create an avatar for mirelle/i);
    expect(apiSend).toHaveBeenCalledTimes(1);
    const [method, url, fd] = apiSend.mock.calls[0] as [string, string, FormData];
    expect(method).toBe("POST");
    expect(url).toBe(CHARACTERS_API);
    expect(fd.get("avatar")).toBeNull(); // early-create carries NO avatar
    expect(fd.get("baseCardId")).toBeNull();
    // The prompt arrives pre-seeded for free (no metered wand run on open).
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue(
      "Portrait of Mirelle, painterly lighting, head and shoulders",
    );
  });

  it("a failed early-create is a visible state, and the modal stays closed", async () => {
    apiSend.mockRejectedValue(new ApiError(502, "Failed to create the character. Try again."));
    render(<BlankCharacterEditor />);
    nameCharacter("Mirelle");
    clickGenerateAvatar();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/failed to create the character/i),
    );
    expect(screen.queryByText(/create an avatar for/i)).not.toBeInTheDocument();
  });
});

describe("creator avatar generation — money & safety states (rule 13)", () => {
  it("402 shows the price vs the balance and a top-up path — inside the creator", async () => {
    wireHappyModal();
    routeApiSend(() => Promise.reject(new ApiError(402, "Add credit to generate images.")));
    render(<BlankCharacterEditor />);
    nameCharacter("Mirelle");
    clickGenerateAvatar();
    fireEvent.click(await screen.findByRole("button", { name: /generate — \$0\.02/i }));

    const status = await screen.findByText(/nothing was charged/i);
    expect(status).toHaveTextContent(/\$0\.02/);
    expect(status).toHaveTextContent(/you have \$5\.00/i);
    expect(screen.getByRole("link", { name: /top up/i })).toHaveAttribute(
      "href",
      "/settings/billing",
    );
  });

  it("422 screen refusal is calm, keeps the prompt, and states nothing was charged", async () => {
    wireHappyModal();
    routeApiSend(() =>
      Promise.reject(new ApiError(422, "Try describing the character without the injury.")),
    );
    render(<BlankCharacterEditor />);
    nameCharacter("Mirelle");
    clickGenerateAvatar();
    fireEvent.click(await screen.findByRole("button", { name: /generate — \$0\.02/i }));

    await screen.findByText(/couldn’t be created/i);
    expect(screen.getByText(/you were not charged/i)).toBeInTheDocument();
    expect(screen.getByText(/without the injury/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/image prompt/i)).toHaveValue(
      "Portrait of Mirelle, painterly lighting, head and shoulders",
    );
  });
});

describe("creator avatar generation — apply and save", () => {
  it("Use as avatar copies the bytes into a candidate, and Create becomes a PUT with baseCardId", async () => {
    wireHappyModal();
    routeApiSend(() => Promise.resolve({ ...IMAGE, explicit: false, verdict: "allow" }));
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      blob: () => Promise.resolve(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })),
    } as unknown as Response);

    render(<BlankCharacterEditor />);
    nameCharacter("Mirelle");
    clickGenerateAvatar();
    fireEvent.click(await screen.findByRole("button", { name: /generate — \$0\.02/i }));
    fireEvent.click(await screen.findByRole("button", { name: /use as avatar/i }));

    // The image's BYTES were fetched (a copy, §10.3 — never a pointer)…
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(IMAGE.url));
    // …and became the primary candidate back in the rail.
    await screen.findByText(/primary ✓/i);

    fireEvent.click(screen.getByRole("button", { name: /^create character$/i }));
    await screen.findByText(/mirelle is alive/i);
    const save = apiSend.mock.calls.find(([, url]) => url === `/api/characters/${LINEAGE_REF}`);
    expect(save).toBeDefined();
    const [method, , fd] = save as [string, string, FormData];
    expect(method).toBe("PUT"); // update the early-created character, not a second create
    expect(fd.get("baseCardId")).toBe("card-1");
    expect(fd.get("avatar")).toBeInstanceOf(File);
  });

  it("a failed byte fetch keeps the modal open with the error — the image isn't lost", async () => {
    wireHappyModal();
    routeApiSend(() => Promise.resolve({ ...IMAGE, explicit: false, verdict: "allow" }));
    vi.mocked(fetch).mockResolvedValue({ ok: false, status: 500 } as unknown as Response);

    render(<BlankCharacterEditor />);
    nameCharacter("Mirelle");
    clickGenerateAvatar();
    fireEvent.click(await screen.findByRole("button", { name: /generate — \$0\.02/i }));
    fireEvent.click(await screen.findByRole("button", { name: /use as avatar/i }));

    await screen.findByText(/couldn.t load the generated image/i);
    expect(screen.getByText(/create an avatar for mirelle/i)).toBeInTheDocument(); // still open
  });

  it("with no generation, Create stays the original POST (no baseCardId)", async () => {
    apiSend.mockResolvedValue({ characterId: LINEAGE, cardId: "card-1" });
    render(<BlankCharacterEditor />);
    nameCharacter("Solo");
    fireEvent.click(screen.getByRole("button", { name: /^create character$/i }));
    await screen.findByText(/solo is alive/i);
    const [method, url, fd] = apiSend.mock.calls[0] as [string, string, FormData];
    expect(method).toBe("POST");
    expect(url).toBe(CHARACTERS_API);
    expect(fd.get("baseCardId")).toBeNull();
  });
});
