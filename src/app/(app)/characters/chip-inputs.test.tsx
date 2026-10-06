// The chip inputs add on a typed comma even when keydown never reports it:
// Android soft keyboards send key "Unidentified" and the comma lands in the
// value, so the commit has to happen in onChange too.

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PhraseChips } from "./phrase-chips";
import { TagChipEditor } from "./tag-chips";

describe("TagChipEditor", () => {
  it("a comma that arrives only in the value commits the tag", () => {
    const onChange = vi.fn();
    render(<TagChipEditor tags={[]} onChange={onChange} />);
    const input = screen.getByLabelText("Add a tag");
    fireEvent.change(input, { target: { value: "Space opera," } });
    expect(onChange).toHaveBeenCalledWith(["Space opera"]);
    expect(input).toHaveValue("");
  });

  it("a pasted list commits every part and keeps the tail as the draft", () => {
    const onChange = vi.fn();
    render(<TagChipEditor tags={["cozy"]} onChange={onChange} />);
    const input = screen.getByLabelText("Add a tag");
    fireEvent.change(input, { target: { value: "noir, Cozy, heist, dra" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["cozy", "Noir", "heist"]);
    expect(input).toHaveValue(" dra");
  });

  it("typing without a comma only edits the draft", () => {
    const onChange = vi.fn();
    render(<TagChipEditor tags={[]} onChange={onChange} />);
    const input = screen.getByLabelText("Add a tag");
    fireEvent.change(input, { target: { value: "noi" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue("noi");
  });

  it("a lone comma adds nothing", () => {
    const onChange = vi.fn();
    render(<TagChipEditor tags={[]} onChange={onChange} />);
    const input = screen.getByLabelText("Add a tag");
    fireEvent.change(input, { target: { value: "," } });
    expect(onChange).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
  });
});

describe("PhraseChips", () => {
  it("a comma that arrives only in the value commits the phrase", () => {
    const onChange = vi.fn();
    render(<PhraseChips label="Turn-ons" value={[]} onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Turn-ons" });
    fireEvent.change(input, { target: { value: "slow burn," } });
    expect(onChange).toHaveBeenCalledWith(["slow burn"]);
    expect(input).toHaveValue("");
  });

  it("a pasted list skips duplicates and keeps the tail as the draft", () => {
    const onChange = vi.fn();
    render(<PhraseChips label="Turn-ons" value={["teasing"]} onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Turn-ons" });
    fireEvent.change(input, { target: { value: "Teasing, praise,  ,banter" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["teasing", "praise"]);
    expect(input).toHaveValue("banter");
  });

  it("Enter and the comma key still commit on a keyboard that reports them", () => {
    const onChange = vi.fn();
    render(<PhraseChips label="Turn-ons" value={[]} onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Turn-ons" });
    fireEvent.change(input, { target: { value: "praise" } });
    fireEvent.keyDown(input, { key: "," });
    expect(onChange).toHaveBeenLastCalledWith(["praise"]);
  });
});
