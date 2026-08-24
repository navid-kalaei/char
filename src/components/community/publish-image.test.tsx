// The "publish the character first" wall. It used to be a paragraph ending in
// "then come back" with nowhere to go — then a door into a SECOND confirm. Now,
// with `publishCharacter`, tapping Publish opens ONE combined confirm (character
// + image: one preview of both, one "I understand", one button) and fires the
// two POSTs in order; a failed image half reports the character as published
// and retries only the image. Without the props, the library link is the way
// forward. Never a dead end, never two ceremonies for one intent.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMUNITY_IMAGES_API, communityCharacterPublishApi } from "@/lib/api-urls";
import { PublishImageButton, type PublishImageProps } from "@/components/community/publish-image";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

const apiSend = vi.fn();
vi.mock("@/lib/api-client", () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  ApiError: class ApiError extends Error {
    code = "";
    body: unknown = undefined;
  },
}));

afterEach(() => vi.clearAllMocks());

const publishCharacter: NonNullable<PublishImageProps["publishCharacter"]> = {
  ref: "mrl3kx9qte2f",
  nextSeq: 1,
  allowImageGeneration: false,
  publisher: { name: "Nav", handle: "nav" },
  target: { name: "Suki", description: "desc", personality: "p", tags: [], avatarPath: "/a" },
};

function mount(over: Partial<PublishImageProps> = {}) {
  const view = render(
    <PublishImageButton
      imageId="img1"
      url="/img/abc"
      characterName="Suki"
      explicit={false}
      characterPublic={false}
      imagesAllowed={false}
      {...over}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /^publish$/i }));
  return view;
}

function confirmBoth() {
  fireEvent.click(screen.getByRole("checkbox", { name: /I understand publishing is permanent/i }));
  fireEvent.click(screen.getByRole("button", { name: /^publish both$/i }));
}

describe("PublishImageButton — character not public yet", () => {
  it("with the character's publish props: ONE combined confirm, no wall", () => {
    mount({ publishCharacter });
    expect(screen.queryByText(/has to be published first/i)).toBeNull();
    expect(screen.getByText(/publish suki and this image — permanently/i)).toBeInTheDocument();
    // Both halves previewed; the character's one real setting; one button.
    expect(screen.getByText(/and this image of suki/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /generate images of .* in the Studio/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^publish both$/i })).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox", { name: /I understand publishing is permanent/i })).toHaveLength(1);
  });

  it("without them it links to the library instead of dead-ending", () => {
    mount();
    expect(screen.getByText(/has to be published first/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /open your library/i })).toHaveAttribute("href", "/characters");
  });

  it("Publish both: character POST, then image POST, then done", async () => {
    apiSend
      .mockResolvedValueOnce({ publicId: "c1", seq: 1, url: "/c/c1/suki" })
      .mockResolvedValueOnce({ publicId: "i1", url: "/i/i1" });
    const onPublished = vi.fn();
    mount({ publishCharacter, onPublished });
    confirmBoth();
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith("i1"));
    expect(apiSend).toHaveBeenCalledTimes(2);
    expect(apiSend.mock.calls[0]?.[1]).toBe(communityCharacterPublishApi);
    expect(apiSend.mock.calls[1]?.[1]).toBe(COMMUNITY_IMAGES_API);
    expect(apiSend.mock.calls[1]?.[2]).toEqual({ imageRef: "img1" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a failed image half says the character IS published, and a retry redoes only the image", async () => {
    // A plain Error: the flow special-cases ApiError only for `email_unverified`.
    const refused = new Error("The image was refused by the screen.");
    apiSend
      .mockResolvedValueOnce({ publicId: "c1", seq: 1, url: "/c/c1/suki" })
      .mockRejectedValueOnce(refused)
      .mockResolvedValueOnce({ publicId: "i1", url: "/i/i1" });
    const onPublished = vi.fn();
    mount({ publishCharacter, onPublished });
    confirmBoth();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/suki is published/i));
    expect(screen.getByRole("alert")).toHaveTextContent(/refused by the screen/i);
    fireEvent.click(screen.getByRole("button", { name: /^publish both$/i }));
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith("i1"));
    // Three calls total: character once, image twice — never the character again.
    expect(apiSend).toHaveBeenCalledTimes(3);
    expect(apiSend.mock.calls[2]?.[1]).toBe(COMMUNITY_IMAGES_API);
  });
});
