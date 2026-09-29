// XSS: imported SillyTavern messages are UNTRUSTED HTML, and we render them.
//
// ST message bodies legitimately contain raw HTML and ST renders it, so people's real
// chat logs are full of it — which means chat import hands attacker-authorable markup
// straight to our renderer. MessageContent runs rehype-raw (so raw HTML is PARSED,
// not escaped) and then rehype-sanitize. The plugin ORDER is the whole defence, and
// order is exactly the kind of thing a future refactor reshuffles by accident.
//
// So this asserts the DOM, not the intention: script/iframe/object elements must not
// exist, event handlers must not survive, and javascript: URLs must be dropped.

import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageContent } from "./message-content";

afterEach(cleanup);

function renderText(text: string): HTMLElement {
  const { container } = render(<MessageContent text={text} />);
  return container;
}

describe("MessageContent — hostile imported content renders inert", () => {
  it("strips <script> entirely", () => {
    const c = renderText('Hi <script>window.__pwned = 1</script> there');
    expect(c.querySelector("script")).toBeNull();
    expect(c.innerHTML).not.toContain("__pwned");
  });

  it("drops onerror from an <img> (img itself is allowed)", () => {
    const c = renderText('<img src=x onerror="window.__pwned=1">');
    const img = c.querySelector("img");
    expect(img?.getAttribute("onerror")).toBeNull();
    expect(c.innerHTML).not.toContain("onerror");
  });

  it("strips <iframe> and <object>", () => {
    const c = renderText('<iframe src="https://evil.example"></iframe><object data="x"></object>');
    expect(c.querySelector("iframe")).toBeNull();
    expect(c.querySelector("object")).toBeNull();
  });

  it("drops javascript: hrefs", () => {
    const c = renderText('<a href="javascript:alert(1)">click</a>');
    const href = c.querySelector("a")?.getAttribute("href");
    expect(href ?? "").not.toContain("javascript:");
  });

  it("drops javascript: in a MARKDOWN link too (not just raw HTML)", () => {
    const c = renderText("[click](javascript:alert(1))");
    const href = c.querySelector("a")?.getAttribute("href");
    expect(href ?? "").not.toContain("javascript:");
  });

  it("strips inline event handlers from any allowed element", () => {
    const c = renderText('<p onmouseover="window.__pwned=1">hover</p><b onclick="x()">b</b>');
    expect(c.innerHTML).not.toContain("onmouseover");
    expect(c.innerHTML).not.toContain("onclick");
  });

  it("neutralizes HTML wrapped in markdown emphasis/blockquote", () => {
    const c = renderText("> *<script>bad()</script>* and **<iframe></iframe>**");
    expect(c.querySelector("script")).toBeNull();
    expect(c.querySelector("iframe")).toBeNull();
  });

  it("does not execute an svg/onload payload", () => {
    const c = renderText('<svg onload="window.__pwned=1"><circle r="10"/></svg>');
    expect(c.innerHTML).not.toContain("onload");
  });

  it("still renders the legitimate content ST users actually write", () => {
    renderText("*She smiles.* **Bold** and `code`");
    expect(screen.getByText("She smiles.")).toBeInTheDocument();
    expect(screen.getByText("Bold")).toBeInTheDocument();
    expect(screen.getByText("code")).toBeInTheDocument();
  });

  // Regression: the user's own turn used to render as flat unstyled text —
  // no amber dialogue, no muted narration. Every turn is roleplay prose.
  it("styles quoted dialogue and *asterisk* narration", () => {
    const c = renderText('*She smiles.* "Hello there."');
    expect(c.querySelector("em")?.className).toContain("text-chat-em");
    const quote = screen.getByText('"Hello there."');
    expect(quote.className).toContain("text-chat-quote");
  });

  // Chat audit T4: models wrap dialogue in *…*; it stays amber but upright,
  // while a real action beat keeps its italic.
  it("keeps quoted dialogue upright even inside *asterisks*", () => {
    const c = renderText('*"It held,"* he says. *He turns away.*');
    expect(screen.getByText('"It held,"')).toHaveClass("not-italic", "text-chat-quote");
    expect(c.querySelectorAll("em")[1]).toHaveClass("italic");
  });

  // VT-098: real replies run one speech across paragraphs and mix curly and
  // straight marks; both used to render the speech as plain narration.
  const quoted = (c: HTMLElement) =>
    [...c.querySelectorAll(".text-chat-quote")].map((el) => el.textContent);

  it("colours speech that spans a paragraph break, per paragraph", () => {
    const c = renderText('"Two books. One for the Guild.\n\nOnly one balances." *He waits.*');
    expect(quoted(c)).toEqual(['"Two books. One for the Guild.', 'Only one balances."']);
    expect(c.querySelectorAll("p")).toHaveLength(2);
    expect(c.querySelector("em")?.textContent).toBe("He waits.");
  });

  it("skips the reopening mark of a continued paragraph", () => {
    const c = renderText('"First paragraph.\n\n"Second paragraph."');
    expect(quoted(c)).toEqual(['"First paragraph.', '"Second paragraph."']);
  });

  it("closes a curly opening quote with a straight one", () => {
    const c = renderText('*He lets that sit.* “And before you ask — it isn\'t the Guild\'s."');
    expect(quoted(c)).toEqual(['“And before you ask — it isn\'t the Guild\'s."']);
  });

  it("does not let a stray quote swallow narration across paragraphs", () => {
    expect(quoted(renderText('He is 6\'2" tall.\n\n"Hello."'))).toEqual(['"Hello."']);
    expect(quoted(renderText('She said "fine.\n\nLater, "Hello," he said.'))).toEqual(['"Hello,"']);
  });
});
