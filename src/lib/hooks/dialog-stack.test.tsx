import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dialogLayerCount, pushDialogLayer, subscribeModalOpen } from "@/lib/hooks/dialog-stack";
import { useDialogChrome } from "@/lib/hooks/use-dialog-chrome";
import { useEscapeToClose } from "@/lib/hooks/use-escape-to-close";
import { usePopoverDismiss } from "@/lib/hooks/use-popover-dismiss";

// ── The dialog stack (discover-character-overlay-audit RC3 / F12) ────────────
//
// Three hooks used to each own a `document` keydown listener, so one Escape
// closed a nested Remix dialog AND the route overlay under it, and two focus
// traps fought over Tab. These harnesses use the REAL hooks, nested the way the
// overlay nests them: an outer modal (RouteModal's useDialogChrome), an inner
// modal (ui/modal) or a popover (the reaction picker's usePopoverDismiss)
// opened from a control inside the outer.

function Modal({
  name,
  onClose,
  children,
}: {
  name: string;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const ref = useDialogChrome<HTMLDivElement>(true, onClose);
  return (
    <div role="dialog" aria-label={name} ref={ref} tabIndex={-1}>
      <button type="button">{name} first</button>
      {children}
      <button type="button">{name} last</button>
    </div>
  );
}

/** An outer modal holding a trigger that opens an inner modal. */
function Nested({
  onOuterClose,
  onInnerClose,
}: {
  onOuterClose: () => void;
  onInnerClose?: () => void;
}) {
  const [inner, setInner] = React.useState(false);
  const closeInner = () => {
    setInner(false);
    onInnerClose?.();
  };
  return (
    <Modal name="outer" onClose={onOuterClose}>
      <button type="button" onClick={() => setInner(true)}>
        Remix
      </button>
      {inner ? <Modal name="inner" onClose={closeInner} /> : null}
    </Modal>
  );
}

function Popover({ onClose }: { onClose: () => void }) {
  const ref = usePopoverDismiss<HTMLDivElement>(true, onClose);
  return (
    <div role="menu" ref={ref}>
      <button type="button">glyph</button>
    </div>
  );
}

function ModalWithPopover({
  onOuterClose,
  onPopoverClose,
}: {
  onOuterClose: () => void;
  onPopoverClose: () => void;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <Modal name="outer" onClose={onOuterClose}>
      <button type="button" onClick={() => setOpen(true)}>
        Add a reaction
      </button>
      {open ? (
        <Popover
          onClose={() => {
            setOpen(false);
            onPopoverClose();
          }}
        />
      ) : null}
    </Modal>
  );
}

function EscapeOnly({ onClose }: { onClose: () => void }) {
  useEscapeToClose(true, onClose);
  return null;
}

// jsdom has no layout, so `offsetParent` is always null and the trap's visible
// filter would see zero focusables. Pretend everything is laid out — except an
// inline `display: none` subtree, the stand-in for a `hidden sm:flex` control.
const offsetParent = vi.spyOn(HTMLElement.prototype, "offsetParent", "get");
offsetParent.mockImplementation(function (this: HTMLElement) {
  return this.closest('[style*="display: none"]') ? null : document.body;
});

const esc = () => fireEvent.keyDown(document, { key: "Escape" });
const tab = (shift = false) => fireEvent.keyDown(document, { key: "Tab", shiftKey: shift });

afterEach(() => {
  // Unmount BEFORE asserting: after-hooks run last-registered-first, so this
  // would otherwise see the still-mounted tree of the test that just ran.
  cleanup();
  document.body.style.overflow = "";
  expect(dialogLayerCount()).toBe(0);
});

describe("dialog stack — Escape belongs to the topmost layer", () => {
  it("nested modals: Escape closes only the inner, the next Escape the outer", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(<Nested onOuterClose={outer} onInnerClose={inner} />);
    fireEvent.click(screen.getByText("Remix"));
    expect(screen.getByRole("dialog", { name: "inner" })).toBeInTheDocument();

    esc();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "inner" })).toBeNull();

    esc();
    expect(outer).toHaveBeenCalledTimes(1);
  });

  it("a popover over a modal: Escape closes only the popover", () => {
    const outer = vi.fn();
    const pop = vi.fn();
    render(<ModalWithPopover onOuterClose={outer} onPopoverClose={pop} />);
    fireEvent.click(screen.getByText("Add a reaction"));
    expect(screen.getByRole("menu")).toBeInTheDocument();

    esc();
    expect(pop).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: "outer" })).toBeInTheDocument();
  });

  it("useEscapeToClose over a modal: Escape reaches only the top entry", () => {
    const outer = vi.fn();
    const top = vi.fn();
    render(
      <>
        <Modal name="outer" onClose={outer} />
        <EscapeOnly onClose={top} />
      </>,
    );
    esc();
    expect(top).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("an inline-arrow onClose does not re-register (the entry keeps its place)", () => {
    const outer = vi.fn();
    const top = vi.fn();
    function Rerendering() {
      const [, tick] = React.useState(0);
      const [child, setChild] = React.useState(false);
      // A NEW arrow every render: with per-render re-registration the outer
      // layer would be hoisted above the child and steal Escape.
      useEscapeToClose(true, () => outer());
      return (
        <>
          <button type="button" onClick={() => tick((n) => n + 1)}>
            rerender
          </button>
          <button type="button" onClick={() => setChild(true)}>
            open
          </button>
          {child ? <EscapeOnly onClose={top} /> : null}
        </>
      );
    }
    render(<Rerendering />);
    fireEvent.click(screen.getByText("open"));
    fireEvent.click(screen.getByText("rerender"));
    fireEvent.click(screen.getByText("rerender"));
    esc();
    expect(top).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("a keydown something else already handled (defaultPrevented) is ignored", () => {
    const outer = vi.fn();
    render(<Modal name="outer" onClose={outer} />);
    const e = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
    e.preventDefault();
    act(() => {
      document.dispatchEvent(e);
    });
    expect(outer).not.toHaveBeenCalled();
  });

  it("locked suppresses Escape without giving it to the layer below", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    function Busy() {
      const ref = useDialogChrome<HTMLDivElement>(true, inner, { locked: true });
      return <div role="dialog" aria-label="busy" ref={ref} />;
    }
    function Host() {
      const [busy, setBusy] = React.useState(false);
      return (
        <Modal name="outer" onClose={outer}>
          <button type="button" onClick={() => setBusy(true)}>
            save
          </button>
          {busy ? <Busy /> : null}
        </Modal>
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByText("save"));
    esc();
    expect(inner).not.toHaveBeenCalled();
    expect(outer).not.toHaveBeenCalled();
  });
});

describe("dialog stack — only the topmost modal traps Tab (F12)", () => {
  it("Tab from the inner dialog's last control wraps inside the inner, never to the outer", () => {
    render(<Nested onOuterClose={() => {}} />);
    fireEvent.click(screen.getByText("Remix"));
    // Opening focused the inner's first control.
    expect(document.activeElement).toBe(screen.getByText("inner first"));

    screen.getByText("inner last").focus();
    tab();
    expect(document.activeElement).toBe(screen.getByText("inner first"));

    tab(true);
    expect(document.activeElement).toBe(screen.getByText("inner last"));
  });

  it("closing the inner restores focus to its trigger and the outer trap resumes", () => {
    render(<Nested onOuterClose={() => {}} />);
    const remix = screen.getByText("Remix");
    remix.focus();
    fireEvent.click(remix);
    esc();
    expect(document.activeElement).toBe(remix);

    // The outer is the only modal again: its trap wraps its own edges.
    screen.getByText("outer last").focus();
    tab();
    expect(document.activeElement).toBe(screen.getByText("outer first"));
  });

  it("a popover over a modal leaves Tab to the modal beneath it", () => {
    render(<ModalWithPopover onOuterClose={() => {}} onPopoverClose={() => {}} />);
    fireEvent.click(screen.getByText("Add a reaction"));
    screen.getByText("outer last").focus();
    tab();
    expect(document.activeElement).toBe(screen.getByText("outer first"));
  });
});

describe("dialog stack — body scroll lock survives nesting", () => {
  it("stays hidden across an inner open/close; the outer restores the original", () => {
    document.body.style.overflow = "auto";
    const view = render(<Nested onOuterClose={() => {}} />);
    expect(document.body.style.overflow).toBe("hidden");

    fireEvent.click(screen.getByText("Remix"));
    expect(document.body.style.overflow).toBe("hidden");
    esc();
    expect(screen.queryByRole("dialog", { name: "inner" })).toBeNull();
    expect(document.body.style.overflow).toBe("hidden");

    view.unmount();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("unmounting both at once (outer first, as React does) still restores the original", () => {
    document.body.style.overflow = "auto";
    const view = render(<Nested onOuterClose={() => {}} />);
    fireEvent.click(screen.getByText("Remix"));
    expect(screen.getByRole("dialog", { name: "inner" })).toBeInTheDocument();
    view.unmount();
    expect(document.body.style.overflow).toBe("auto");
  });

  it("a popover never takes the lock", () => {
    document.body.style.overflow = "auto";
    const view = render(<Popover onClose={() => {}} />);
    expect(document.body.style.overflow).toBe("auto");
    view.unmount();
  });
});

describe("focus lands on a VISIBLE control on open (overlay audit F13)", () => {
  it("skips a display:none [data-autofocus] for the next visible one", () => {
    // RouteModal's shape: the desktop ✕ (hidden on phones) comes first in the
    // DOM, the profile's mobile "‹" carries the same role further down.
    function Sheet() {
      const ref = useDialogChrome<HTMLDivElement>(true, () => {});
      return (
        <div role="dialog" ref={ref} tabIndex={-1}>
          <button type="button" data-autofocus style={{ display: "none" }}>
            desktop close
          </button>
          <a href="/login">Sign in</a>
          <button type="button" data-autofocus>
            mobile back
          </button>
        </div>
      );
    }
    render(<Sheet />);
    expect(document.activeElement).toBe(screen.getByText("mobile back"));
  });

  it("falls back to the first visible focusable, then to the panel", () => {
    function Sheet({ controls }: { controls: boolean }) {
      const ref = useDialogChrome<HTMLDivElement>(true, () => {});
      return (
        <div role="dialog" aria-label="sheet" ref={ref} tabIndex={-1}>
          <span style={{ display: "none" }}>
            <button type="button" data-autofocus>
              desktop close
            </button>
            <button type="button">hidden twin</button>
          </span>
          {controls ? <a href="/login">Sign in</a> : null}
        </div>
      );
    }
    const view = render(<Sheet controls />);
    expect(document.activeElement).toBe(screen.getByText("Sign in"));
    view.unmount();

    render(<Sheet controls={false} />);
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "sheet" }));
  });
});

// ── The attention slot's hold (moments Session 4) ────────────────────────────
//
// The Discord card painted over the open "More" sheet. The slot now holds while
// a MODAL layer is registered here; a menu/popover (non-modal) never counts.
describe("subscribeModalOpen", () => {
  it("reports modal layers only — at once, and on every change", () => {
    const seen: boolean[] = [];
    const unsubscribe = subscribeModalOpen((open) => seen.push(open));
    expect(seen).toEqual([false]);
    const popMenu = pushDialogLayer({ onEscape: () => {} });
    expect(seen).toEqual([false]);
    const popModal = pushDialogLayer({ onEscape: () => {}, onTab: () => {} });
    expect(seen).toEqual([false, true]);
    popMenu();
    expect(seen).toEqual([false, true]);
    popModal();
    expect(seen).toEqual([false, true, false]);
    unsubscribe();
    pushDialogLayer({ onEscape: () => {}, onTab: () => {} })();
    expect(seen).toEqual([false, true, false]);
    expect(dialogLayerCount()).toBe(0);
  });
});
