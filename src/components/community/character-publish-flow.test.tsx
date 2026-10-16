// The studio opt-in checkbox's default: a FIRST publish pre-checks it (the
// discovery nudge — the stored DB default stays false, so nothing is opted in
// without a human seeing this box), while a REPUBLISH mirrors the creator's
// current catalog choice. The pinned behavior is the `nextSeq` branch in
// `Flow`'s allowGen state — a regression here silently flips consent defaults.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CharacterPublishFlow,
  type CharacterPublishFlowProps,
} from "@/components/community/character-publish-flow";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

type Applied = { kind: "character"; avatarUrl: string; cardId: string; changed: boolean; version: number | null; image: { id: string; hash: string; url: string; explicit: boolean } };
let modalProps:
  | {
      portrait?: { url: string; uploaded: boolean };
      create?: { characterRef: string; onApplied: (res: Applied) => void | Promise<void> };
      onApply: (image: { id: string; hash: string; url: string }) => void | Promise<void>;
      onClose: () => void;
    }
  | undefined;
vi.mock("@/components/images/avatar-generation-modal", () => ({
  AvatarGenerationModal: (props: NonNullable<typeof modalProps> & { open: boolean }) => {
    modalProps = props;
    return props.open ? (
      <div data-testid="avatar-modal" data-uploaded={String(props.portrait?.uploaded ?? "")} />
    ) : null;
  },
}));
vi.mock("@/lib/moments/refetch", () => ({ refetchMoments: vi.fn() }));
import { refetchMoments } from "@/lib/moments/refetch";
const apiSend = vi.fn();
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: (...args: unknown[]) => apiSend(...args) };
});

afterEach(() => {
  vi.clearAllMocks();
  modalProps = undefined;
});

function flow(over: Partial<CharacterPublishFlowProps> = {}) {
  return render(
    <CharacterPublishFlow
      active
      character={{
        ref: "mrl3kx9qte2f",
        name: "Mirelle",
        description: "desc",
        personality: "p",
        tags: [],
        avatarPath: "/a",
      }}
      publisher={{ name: "Nav", handle: "nav" }}
      nextSeq={1}
      allowImageGeneration={false}
      onClose={vi.fn()}
      onPublished={vi.fn()}
      {...over}
    />,
  );
}

function optInBox(): HTMLInputElement {
  return screen.getByRole("checkbox", {
    name: /generate images of .* in the Studio/i,
  });
}

describe("CharacterPublishFlow — studio opt-in default", () => {
  it("FIRST publish: pre-checked, whatever the (unset) catalog value is", () => {
    flow({ nextSeq: 1, allowImageGeneration: false });
    expect(optInBox().checked).toBe(true);
  });

  it("republish mirrors the creator's current choice — off stays off", () => {
    flow({ nextSeq: 2, allowImageGeneration: false });
    expect(optInBox().checked).toBe(false);
  });

  it("republish mirrors the creator's current choice — on stays on", () => {
    flow({ nextSeq: 3, allowImageGeneration: true });
    expect(optInBox().checked).toBe(true);
  });
});

describe("CharacterPublishFlow — §10.2 answered up front", () => {
  it("avatarGenerated=false opens AT the picker (why-card on), and a cancel there closes the flow", () => {
    const onClose = vi.fn();
    flow({ avatarGenerated: false, onClose });
    expect(screen.getByTestId("avatar-modal")).toHaveAttribute("data-uploaded", "true");
    expect(screen.queryByText(/publish this character — permanently/i)).toBeNull();
    act(() => modalProps?.onClose());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("applying a portrait leads to the ONE consent, with the new portrait in the preview", async () => {
    apiSend.mockResolvedValueOnce({ kind: "character", avatarUrl: "/img/new", cardId: "c2", changed: true, version: 2 });
    flow({ avatarGenerated: false });
    await act(async () => {
      await modalProps?.onApply({ id: "img-9", hash: "f".repeat(64), url: "/img/new" });
    });
    act(() => modalProps?.onClose()); // the modal's trailing close after a success
    expect(apiSend).toHaveBeenCalledWith("POST", "/api/images/img-9/avatar", { characterRef: "mrl3kx9qte2f" });
    expect(screen.getByText(/publish this character — permanently/i)).toBeInTheDocument();
    // alt="" → presentation role, so query the src directly.
    expect(document.querySelector('img[src="/img/new"]')).not.toBeNull(); // portal: query the document
  });

  it("the one-click create leads to the same ONE consent, with no client-side crossover", async () => {
    flow({ avatarGenerated: false });
    expect(modalProps?.create?.characterRef).toBe("mrl3kx9qte2f");
    await act(async () => {
      await modalProps?.create?.onApplied({ kind: "character", avatarUrl: "/img/created", cardId: "c3", changed: true, version: 3, image: { id: "img-c", hash: "e".repeat(64), url: "/img/created", explicit: false } });
    });
    act(() => modalProps?.onClose());
    expect(apiSend).not.toHaveBeenCalled();
    expect(screen.getByText(/publish this character — permanently/i)).toBeInTheDocument();
    expect(document.querySelector('img[src="/img/created"]')).not.toBeNull();
  });

  it("omitted (unknown) or true opens at the confirm, as before", () => {
    const { unmount } = flow();
    expect(screen.getByText(/publish this character — permanently/i)).toBeInTheDocument();
    expect(screen.queryByTestId("avatar-modal")).toBeNull();
    unmount();
    flow({ avatarGenerated: true });
    expect(screen.getByText(/publish this character — permanently/i)).toBeInTheDocument();
  });

  it("an admin with the curation waiver still gets the gate screen first (that is where the waiver lives)", () => {
    flow({ avatarGenerated: false, adminBypass: true });
    expect(screen.getByText(/needs a portrait made on char/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /publish anyway \(admin\)/i })).toBeInTheDocument();
    expect(screen.queryByTestId("avatar-modal")).toBeNull();
  });
});

// VT-120's publish half: a character created with NO avatar. The gate must not
// call a missing portrait "uploaded" (its why-card would say so over a broken
// image), and the confirm's preview shows initials, never a broken <img>.
describe("CharacterPublishFlow — a character with no portrait", () => {
  const bare = { ref: "mrl3kx9qte2f", name: "Mirelle", description: "desc", personality: "p", tags: [], avatarPath: null };

  it("the gate opens WITHOUT the uploaded why-card", () => {
    flow({ character: bare, avatarGenerated: false });
    expect(screen.getByTestId("avatar-modal")).toHaveAttribute("data-uploaded", "");
    expect(modalProps?.portrait).toBeUndefined();
  });

  it("the confirm preview shows initials and requests no image", () => {
    const { container } = flow({ character: bare });
    expect(container.ownerDocument.querySelector('img[src="null"], img:not([src])')).toBeNull();
    expect(screen.getByText("MI")).toBeInTheDocument();
  });
});

// Decision 5 (in-page delivery): a FIRST publish asks the moments mount to
// refetch so "Now showing" lands on this page; an update spends no GET and a
// failed publish fires nothing.
describe("CharacterPublishFlow — in-page achievement delivery", () => {
  const PUBLISHED = { publicId: "pub1", url: "/c/pub1", seq: 1, name: "Mirelle" };

  async function confirmPublish(label: RegExp) {
    fireEvent.click(screen.getByRole("checkbox", { name: /i understand publishing is permanent/i }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: label }));
    });
  }

  it("refetches exactly once after a successful FIRST publish, before the caller is told", async () => {
    apiSend.mockResolvedValueOnce(PUBLISHED);
    const onPublished = vi.fn();
    flow({ nextSeq: 1, onPublished });
    await confirmPublish(/^publish character$/i);
    expect(apiSend).toHaveBeenCalledOnce();
    expect(refetchMoments).toHaveBeenCalledOnce();
    expect(onPublished).toHaveBeenCalledWith(PUBLISHED, undefined);
  });

  it("an update (version N) publishes without a refetch", async () => {
    apiSend.mockResolvedValueOnce({ ...PUBLISHED, seq: 2 });
    const onPublished = vi.fn();
    flow({ nextSeq: 2, onPublished });
    await confirmPublish(/^publish v2$/i);
    expect(onPublished).toHaveBeenCalledOnce();
    expect(refetchMoments).not.toHaveBeenCalled();
  });

  it("a refused publish fires nothing", async () => {
    apiSend.mockRejectedValueOnce(new Error("nope"));
    const onPublished = vi.fn();
    flow({ nextSeq: 1, onPublished });
    await confirmPublish(/^publish character$/i);
    expect(onPublished).not.toHaveBeenCalled();
    expect(refetchMoments).not.toHaveBeenCalled();
  });
});
