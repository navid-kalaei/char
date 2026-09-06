// Pins the panel-state contract of the admin catalog editor (§11.13): the three
// panels are single-slot discriminated unions, so opening one member of a scope
// CLOSES the other (the old independent boolean-ish flags left an edit form and a
// delete confirm rendered at once) — while the model panel and the backend panel
// are SEPARATE scopes and must still be able to coexist. Also covers the error
// path: a rejected edit surfaces the "✗ {error}" banner. Renders the real
// component (jsdom + RTL); no DB, no network.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminCatalogView } from "@/lib/billing/char-catalog";
import { apiSend } from "@/lib/api-client";
import { CharModelsView } from "./char-models-view";

// The health poll is the component's only mount-time fetch — stub the hook so the
// test never touches the network.
vi.mock("@/lib/hooks/use-api-query", () => ({
  useApiQuery: () => ({ data: undefined, mutate: vi.fn() }),
}));
vi.mock("@/lib/api-client", () => ({ apiSend: vi.fn() }));

const VIEW: AdminCatalogView = {
  ok: true,
  present: true,
  billingMode: "fixed",
  defaultModelId: "char-a",
  credentials: [
    { name: "or-primary", provider: "openrouter", hasKey: true, hasReverseProxy: false, hasProxyPassword: false },
  ],
  catalog: [
    {
      id: "char-a",
      name: "Char A",
      description: "Test model",
      enabled: true,
      showToUsers: true,
      inputPerMillion: 1,
      outputPerMillion: 2,
      structuredOutput: false,
      reasoning: false,
      backends: [
        { credential: "or-primary", model: "vendor/one", priority: 1, credentialResolved: true },
        { credential: "or-primary", model: "vendor/two", priority: 2, credentialResolved: true },
      ],
    },
  ],
};

/** The model's card element — scopes queries away from the credentials section. */
function modelCard(): HTMLElement {
  const card = screen.getByRole("heading", { name: "Char A", level: 3 }).closest("div.rounded-lg");
  if (!(card instanceof HTMLElement)) throw new Error("model card not found");
  return card;
}

/** The i-th button with this accessible name inside `scope` (0 = first in DOM). */
function btn(scope: HTMLElement, name: string | RegExp, i = 0): HTMLElement {
  const found = within(scope).getAllByRole("button", { name })[i];
  if (!found) throw new Error(`button "${String(name)}" #${i} not found`);
  return found;
}

/** The credentials <li> for the one seeded credential (the name also appears on
 *  the backend rows, so scope the lookup to the Credentials section). */
function credRow(): HTMLElement {
  const section = screen.getByRole("heading", { name: "Credentials" }).closest("section");
  if (!(section instanceof HTMLElement)) throw new Error("credentials section not found");
  const row = within(section).getAllByRole("listitem")[0];
  if (!row) throw new Error("credential row not found");
  return row;
}

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
});

describe("CharModelsView — modelPanel is one slot", () => {
  it("clicking Delete on the SAME model closes the open Edit form", () => {
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);
    // The model's own Edit is the first Edit inside its card (the button row
    // precedes the backend list, whose rows each have their own Edit).
    fireEvent.click(btn(modelCard(), "Edit"));
    expect(screen.getByRole("button", { name: "Save fields" })).toBeInTheDocument();

    fireEvent.click(btn(modelCard(), "Delete"));
    // The fix: one slot, so the field form is gone — not rendered alongside the
    // confirm, as the two independent flags used to leave it.
    expect(screen.queryByRole("button", { name: "Save fields" })).not.toBeInTheDocument();
    expect(screen.getByText("Delete char-a?")).toBeInTheDocument();
  });

  it("clicking Edit while the delete confirm is open closes the confirm", () => {
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);
    fireEvent.click(btn(modelCard(), "Delete"));
    expect(screen.getByText("Delete char-a?")).toBeInTheDocument();

    fireEvent.click(btn(modelCard(), "Edit"));
    expect(screen.queryByText("Delete char-a?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save fields" })).toBeInTheDocument();
  });
});

describe("CharModelsView — the reasoning tag is not violet", () => {
  // The design pack reserves violet for remix + the AI wand, so this capability
  // tag is neutral. /admin/models is behind admin + 2FA and could not be
  // reached in the browser pass, so the class swap is asserted here instead.
  it("renders the capability tag in muted-foreground", () => {
    const catalogEntry = VIEW.catalog[0];
    if (!catalogEntry) throw new Error("fixture model missing");
    render(
      <CharModelsView
        initial={{ ...VIEW, catalog: [{ ...catalogEntry, reasoning: true }] }}
        backendLimits={{}}
      />
    );
    const tag = within(modelCard()).getByText("reasoning");
    expect(tag).toHaveClass("text-muted-foreground");
    expect(tag.className).not.toMatch(/purple|violet/);
  });
});

describe("CharModelsView — backendPanel is a SEPARATE slot", () => {
  it("a backend-row form and the model's field form stay open together", () => {
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);
    fireEvent.click(btn(modelCard(), "Edit")); // model field form
    // Its trigger now reads "Close", so the card's remaining Edits are the two
    // backend rows — open the first one on top of the still-open field form.
    fireEvent.click(btn(modelCard(), "Edit"));

    expect(screen.getByRole("button", { name: "Save fields" })).toBeInTheDocument();
    expect(screen.getByLabelText("upstream model id")).toHaveValue("vendor/one");
  });

  it("opening a second backend row replaces the first (one backend slot)", () => {
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);
    fireEvent.click(btn(modelCard(), "Edit", 1));
    expect(screen.getByLabelText("upstream model id")).toHaveValue("vendor/one");

    // With row 0 in a form, row 1's Edit is now the 2nd Edit in the card.
    fireEvent.click(btn(modelCard(), "Edit", 1));
    expect(screen.getAllByLabelText("upstream model id")).toHaveLength(1);
    expect(screen.getByLabelText("upstream model id")).toHaveValue("vendor/two");
  });
});

describe("CharModelsView — credPanel is one slot", () => {
  it("clicking Remove on the SAME credential closes the open Edit form", () => {
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);
    fireEvent.click(btn(credRow(), "Edit"));
    expect(screen.getByRole("button", { name: "Save credential" })).toBeInTheDocument();

    fireEvent.click(btn(credRow(), "Remove"));
    expect(screen.queryByRole("button", { name: "Save credential" })).not.toBeInTheDocument();
    expect(btn(credRow(), "Cancel")).toBeInTheDocument();
  });

  it("the add form is the { mode: 'add' } member, not a \"\"-named credential", () => {
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add credential" }));

    expect(screen.getByRole("button", { name: "Add credential" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Add credential" })).not.toBeInTheDocument();
    // The add form is its own slot — the existing credential's row is untouched.
    expect(screen.queryByRole("button", { name: "Save credential" })).not.toBeInTheDocument();
  });
});

describe("CharModelsView — error path", () => {
  it("a rejected edit still surfaces the inline ✗ banner", async () => {
    vi.mocked(apiSend).mockRejectedValue(new Error("inputPerMillion: expected number"));
    render(<CharModelsView initial={VIEW} backendLimits={{}} />);

    fireEvent.click(btn(modelCard(), "Disable"));
    await waitFor(() =>
      expect(screen.getByText("✗ inputPerMillion: expected number")).toBeInTheDocument(),
    );
  });
});

// §11.18 — the contextWindow-vs-backend advisory. resolveContextWindow() trusts
// the declared window, so a value above the backend's real limit builds a prompt
// the provider rejects. The editor warns (non-blocking) when the known min backend
// limit is exceeded; it stays SILENT when the window fits or no limit is known.
describe("ModelFieldsForm — contextWindow backend warning", () => {
  const VIEW_WITH_CTX: AdminCatalogView = {
    ...VIEW,
    catalog: VIEW.catalog.map((m) => ({ ...m, contextWindow: 131072 })),
  };
  const warnRe = /exceeds the smallest backend/i;

  it("warns when the declared window exceeds the known backend limit", () => {
    // char-a declares 131072 but the min real backend limit is 32768.
    render(<CharModelsView initial={VIEW_WITH_CTX} backendLimits={{ "char-a": 32768 }} />);
    fireEvent.click(btn(modelCard(), "Edit"));
    expect(screen.getByText(warnRe)).toBeInTheDocument();
  });

  it("stays silent when the declared window fits the backend limit", () => {
    render(<CharModelsView initial={VIEW_WITH_CTX} backendLimits={{ "char-a": 200000 }} />);
    fireEvent.click(btn(modelCard(), "Edit"));
    expect(screen.queryByText(warnRe)).not.toBeInTheDocument();
  });

  it("stays silent when no backend limit is known (private/self-hosted)", () => {
    render(<CharModelsView initial={VIEW_WITH_CTX} backendLimits={{}} />);
    fireEvent.click(btn(modelCard(), "Edit"));
    expect(screen.queryByText(warnRe)).not.toBeInTheDocument();
  });

  it("updates live as the admin edits the field below the limit", () => {
    render(<CharModelsView initial={VIEW_WITH_CTX} backendLimits={{ "char-a": 32768 }} />);
    fireEvent.click(btn(modelCard(), "Edit"));
    expect(screen.getByText(warnRe)).toBeInTheDocument();
    // Lower the window to within the limit — the warning clears without a save.
    fireEvent.change(within(modelCard()).getByDisplayValue("131072"), { target: { value: "32768" } });
    expect(screen.queryByText(warnRe)).not.toBeInTheDocument();
  });
});
