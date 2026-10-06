// The keywords box must keep a typed comma: it used to rebuild its text from
// the parsed list on every keystroke, so "Marra," came straight back as "Marra".

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KeywordsInput } from "./creator-lorebook";

describe("KeywordsInput", () => {
  it("keeps a trailing comma so a second keyword can be typed", () => {
    const onChange = vi.fn();
    render(<KeywordsInput keys={["Marra"]} onChange={onChange} />);
    const input = screen.getByLabelText("Trigger keywords");
    expect(input).toHaveValue("Marra");

    fireEvent.change(input, { target: { value: "Marra," } });
    expect(input).toHaveValue("Marra,");
    expect(onChange).toHaveBeenLastCalledWith(["Marra"]);

    fireEvent.change(input, { target: { value: "Marra, innkeeper" } });
    expect(onChange).toHaveBeenLastCalledWith(["Marra", "innkeeper"]);
  });
});
