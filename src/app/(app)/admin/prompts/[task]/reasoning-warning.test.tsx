// The prompt editor's slow-model warning. This is the "before" half of the
// timeout fix: the model pin is admin-editable per version, so ANY task can be
// pointed at a reasoning model, and nothing on this page said which kind you
// were picking — the pairing stayed invisible until it timed out in production.
//
// jsdom rather than a browser pass: /admin/* requires an admin WITH 2FA, so the
// dev browse account can't reach it (a TOTP would have to be forged).

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PromptDetailView } from "./prompt-detail-view";
import type { PromptDetailView as DetailView } from "@/lib/prompts/admin-prompts";

vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiSend: vi.fn() };
});

const MODELS = [
  { id: "char-saga", name: "Char Saga", reasoning: false },
  // char-prime's real shape — the pin that dead-ended the scene wand.
  { id: "char-prime", name: "Char Prime", reasoning: true },
];

function view(model: string): DetailView {
  return {
    task: "image_prompt_from_scene",
    description: "Derive an image prompt from the scene.",
    variables: [{ key: "scene", optional: false }],
    versions: [
      {
        id: "v1",
        version: 1,
        template: "Write a prompt for {{scene}}",
        model,
        fallbackModels: [],
        notes: null,
        active: true,
        createdAt: new Date("2026-08-01T00:00:00Z").toISOString(),
        createdBy: null,
        runCount: 0,
        meanCostMicro: null,
        acceptanceRate: null,
      },
    ],
    audit: [],
  } as unknown as DetailView;
}

const openEditor = () => fireEvent.click(screen.getByRole("button", { name: /Edit → new version/ }));

describe("prompt editor — slow-model warning", () => {
  it("warns when the version is pinned to a reasoning model", () => {
    render(<PromptDetailView initial={view("char-prime")} models={MODELS} />);
    openEditor();
    const warning = screen.getByRole("status");
    expect(warning.textContent).toContain("char-prime");
    expect(warning.textContent).toContain("reasoning");
    // The ceiling comes from the SAME constant the executor enforces.
    expect(warning.textContent).toContain("150s");
  });

  it("stays quiet for an ordinary model", () => {
    render(<PromptDetailView initial={view("char-saga")} models={MODELS} />);
    openEditor();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("appears as soon as a reasoning model is SELECTED, before saving", () => {
    render(<PromptDetailView initial={view("char-saga")} models={MODELS} />);
    openEditor();
    expect(screen.queryByRole("status")).toBeNull();
    const [select] = screen.getAllByRole("combobox");
    if (!select) throw new Error("model dropdown not rendered");
    fireEvent.change(select, { target: { value: "char-prime" } });
    expect(screen.getByRole("status").textContent).toContain("char-prime");
  });
});
