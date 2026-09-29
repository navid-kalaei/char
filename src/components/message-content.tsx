"use client";

import React, { memo, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, {
  defaultSchema,
  type Options as SanitizeOptions,
} from "rehype-sanitize";
import { cn } from "@/lib/utils";

// Allow a small set of inline tags on top of the markdown defaults so we can
// emit <q> for quoted speech (SillyTavern convention).
const SANITIZE_SCHEMA: SanitizeOptions = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "q", "mark", "kbd", "sub", "sup"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...((defaultSchema.attributes ?? {})["*"] ?? []), "className"],
  },
};

// Each opener, and the marks that may close it. The straight/curly/fullwidth
// double quotes close EACH OTHER: models open with “ and close with " (and the
// reverse) routinely, and a strict pair left the whole speech uncoloured
// (VT-098). The CJK and guillemet pairs stay strict.
const DOUBLE_QUOTE_CLOSERS = "\"”＂";
const QUOTE_CLOSERS: Record<string, string> = {
  '"': DOUBLE_QUOTE_CLOSERS,
  "“": DOUBLE_QUOTE_CLOSERS,
  "＂": DOUBLE_QUOTE_CLOSERS,
  "«": "»",
  "「": "」",
  "『": "』",
};

/** Speech may open here: start of text or after whitespace / an opening mark. */
const OPENS_AFTER = /[\s*_([{—–-]/;

/**
 * Pre-process raw model output so quoted speech is wrapped in <q>…</q>.
 * Skips substrings inside fenced/inline code so quote chars inside code
 * survive unchanged. Mirrors ST's behaviour (st/public/script.js
 * messageFormatting).
 */
function wrapQuotes(input: string): string {
  const segments: string[] = [];
  const codePattern =
    /```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[^`\n]*`|<[a-z!/][^>]*>/gi;
  let lastIdx = 0;
  for (const match of input.matchAll(codePattern)) {
    const start = match.index ?? 0;
    if (start > lastIdx) segments.push(transformQuotes(input.slice(lastIdx, start)));
    segments.push(match[0]);
    lastIdx = start + match[0].length;
  }
  if (lastIdx < input.length) {
    segments.push(transformQuotes(input.slice(lastIdx)));
  }
  return segments.join("");
}

/**
 * Where the speech opened at `open` closes, or -1 when it doesn't.
 *
 * On its own line, the first closing mark wins (the old one-line rule). Past a
 * line break, speech continues only when it opened at a word boundary and
 * closes against a word ("…balances.\""): prose runs one speech across
 * paragraphs, reopening each with a mark at the line start, which is skipped.
 * A mark after a space mid-line is a NEW opener, so a stray unclosed quote
 * gives up there instead of swallowing the narration up to the next speech.
 */
function quoteEnd(text: string, open: number, closers: string): number {
  const atBoundary = open === 0 || OPENS_AFTER.test(text.charAt(open - 1));
  let crossed = false;
  for (let k = open + 1; k < text.length; k++) {
    const c = text.charAt(k);
    if (c === "\n") {
      if (!atBoundary) return -1;
      crossed = true;
      continue;
    }
    const isCloser = closers.includes(c);
    if (!isCloser && !(c in QUOTE_CLOSERS)) continue;
    if (!crossed) {
      if (!isCloser) continue;
      return k === open + 1 ? -1 : k; // "" is not speech
    }
    // Past a line break: a mark with only whitespace before it on its line is
    // that paragraph's reopening mark; one against a word closes; any other
    // mark opens new speech, so this one never closed.
    if (text.slice(text.lastIndexOf("\n", k) + 1, k).trim() === "") continue;
    return isCloser && !/\s/.test(text.charAt(k - 1)) ? k : -1;
  }
  return -1;
}

/** `<q>` each line of a speech on its own, so no tag spans a paragraph break
 *  (markdown would split it into two unbalanced halves). A continuation
 *  line's leading blockquote/indent stays outside the tag. */
function wrapSpeech(speech: string): string {
  return speech
    .split("\n")
    .map((line) => {
      const lead = /^[\s>]*/.exec(line)?.[0] ?? "";
      const body = line.slice(lead.length);
      return body ? `${lead}<q>${body}</q>` : line;
    })
    .join("\n");
}

function transformQuotes(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const closers = QUOTE_CLOSERS[text.charAt(i)];
    const end = closers ? quoteEnd(text, i, closers) : -1;
    if (end < 0) {
      out += text.charAt(i);
      i++;
      continue;
    }
    out += wrapSpeech(text.slice(i, end + 1));
    i = end + 1;
  }
  return out;
}

interface MessageContentProps {
  text: string;
  className?: string;
}

// Build the components map. Both bubbles are neutral surfaces in the same
// hue family, so the inline-style tokens (em/q/strong) use one set of colours
// regardless of who sent the message — keeps the page visually consistent.
function buildComponents(): Components {
  return {
    p({ node, className, children, ...rest }) {
      void node;
      return (
        <p
          // The paragraph sets its own leading, so a caller's line-height never
          // reaches it; zen's reading leading (chat audit Z2) is set HERE.
          className={cn("my-2 first:mt-0 last:mb-0 leading-relaxed zen:leading-[1.7]", className)}
          {...rest}
        >
          {children}
        </p>
      );
    },
    a({ node, className, children, ...rest }) {
      void node;
      return (
        <a
          target="_blank"
          rel="noreferrer noopener"
          className={cn(
            "text-primary underline underline-offset-2 decoration-primary/40 hover:decoration-primary",
            className
          )}
          {...rest}
        >
          {children}
        </a>
      );
    },
    // Italic actions — *like this*. Muted gray so narration reads as quieter
    // than dialogue (matches ST's --SmartThemeEmColor).
    em({ node, className, children, ...rest }) {
      void node;
      return (
        <em className={cn("italic font-normal text-chat-em", className)} {...rest}>
          {children}
        </em>
      );
    },
    i({ node, className, children, ...rest }) {
      void node;
      return (
        <i className={cn("italic text-chat-em", className)} {...rest}>
          {children}
        </i>
      );
    },
    strong({ node, className, children, ...rest }) {
      void node;
      return (
        <strong
          className={cn("font-semibold text-chat-strong", className)}
          {...rest}
        >
          {children}
        </strong>
      );
    },
    // Quoted speech (<q>) — warm amber, like ST's --SmartThemeQuoteColor.
    // Suppress the browser's automatic curly quotes so the originals survive.
    // not-italic (chat audit T4): models often wrap dialogue in *…*, which put
    // whole paragraphs of speech in italic. Italic marks action beats only.
    q({ node, className, children, ...rest }) {
      void node;
      return (
        <span
          className={cn(
            "font-medium not-italic text-chat-quote [quotes:none] before:content-none after:content-none",
            className
          )}
          {...rest}
        >
          {children}
        </span>
      );
    },
    blockquote({ node, className, children, ...rest }) {
      void node;
      return (
        <blockquote
          className={cn(
            "my-3 rounded-md border-l-[3px] border-chat-quote/70 py-1 pl-4 italic text-chat-em",
            className
          )}
          {...rest}
        >
          {children}
        </blockquote>
      );
    },
    ul({ node, className, children, ...rest }) {
      void node;
      return (
        <ul
          className={cn(
            "my-2 list-disc space-y-1 pl-5 marker:text-chat-em/70",
            className
          )}
          {...rest}
        >
          {children}
        </ul>
      );
    },
    ol({ node, className, children, ...rest }) {
      void node;
      return (
        <ol
          className={cn(
            "my-2 list-decimal space-y-1 pl-5 marker:text-chat-em/70",
            className
          )}
          {...rest}
        >
          {children}
        </ol>
      );
    },
    li({ node, className, children, ...rest }) {
      void node;
      return (
        <li className={cn("leading-relaxed", className)} {...rest}>
          {children}
        </li>
      );
    },
    h1({ node, className, children, ...rest }) {
      void node;
      return (
        <h1
          className={cn(
            "mb-2 mt-3 text-base font-semibold text-chat-strong",
            className
          )}
          {...rest}
        >
          {children}
        </h1>
      );
    },
    h2({ node, className, children, ...rest }) {
      void node;
      return (
        <h2
          className={cn(
            "mb-2 mt-3 text-base font-semibold text-chat-strong",
            className
          )}
          {...rest}
        >
          {children}
        </h2>
      );
    },
    h3({ node, className, children, ...rest }) {
      void node;
      return (
        <h3
          className={cn(
            "mb-1 mt-3 text-sm font-semibold uppercase tracking-wide text-chat-em",
            className
          )}
          {...rest}
        >
          {children}
        </h3>
      );
    },
    hr({ node, className, ...rest }) {
      void node;
      return <hr className={cn("my-3 border-border", className)} {...rest} />;
    },
    code({ node, className, children, ...rest }) {
      void node;
      const isBlock = /\bhljs\b|language-/i.test(className ?? "");
      if (isBlock) {
        return (
          <code
            className={cn(
              "block whitespace-pre rounded-md border border-border/60 bg-chat-code-bg p-3 font-mono text-xs not-italic leading-relaxed text-chat-code-fg",
              className
            )}
            {...rest}
          >
            {children}
          </code>
        );
      }
      return (
        <code
          className={cn(
            "rounded bg-chat-code-bg px-1 py-0.5 font-mono text-[0.85em] not-italic text-chat-code-fg",
            className
          )}
          {...rest}
        >
          {children}
        </code>
      );
    },
    pre({ node, className, children, ...rest }) {
      void node;
      return (
        <pre
          className={cn(
            "my-2 overflow-x-auto rounded-md border border-border/60 bg-chat-code-bg p-3 font-mono text-xs not-italic leading-relaxed text-chat-code-fg",
            className
          )}
          {...rest}
        >
          {children}
        </pre>
      );
    },
    table({ node, className, children, ...rest }) {
      void node;
      return (
        <div className="my-3 overflow-x-auto rounded-md border border-border/60">
          <table
            className={cn("w-full border-collapse text-xs", className)}
            {...rest}
          >
            {children}
          </table>
        </div>
      );
    },
    th({ node, className, children, ...rest }) {
      void node;
      return (
        <th
          className={cn(
            "border-b border-border/60 bg-muted/50 px-2 py-1 text-left font-semibold",
            className
          )}
          {...rest}
        >
          {children}
        </th>
      );
    },
    td({ node, className, children, ...rest }) {
      void node;
      return (
        <td className={cn("border-t border-border/40 px-2 py-1", className)} {...rest}>
          {children}
        </td>
      );
    },
    img({ node, alt, ...rest }) {
      void node;
      return (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          alt={alt ?? ""}
          className="my-2 max-h-80 max-w-full rounded-md"
          {...rest}
        />
      );
    },
  };
}

const SHARED_COMPONENTS = buildComponents();

const REHYPE_PLUGINS = [rehypeRaw, [rehypeSanitize, SANITIZE_SCHEMA]] as const;
const REMARK_PLUGINS = [remarkGfm] as const;

export const MessageContent = memo(function MessageContent({
  text,
  className,
}: MessageContentProps) {
  // Nav Hi-Fi 5b: plain narration is UPRIGHT --chat-body, quoted dialogue amber
  // (<q>, via wrapQuotes), *asterisk* actions italic --chat-em. Only the two
  // marked forms are styled — italic is what the author asked for with
  // asterisks, so an italic base left unmarked prose slanted with nothing to
  // contrast against. Applies to EVERY turn; the user's lines are roleplay too.
  const prepared = useMemo(() => wrapQuotes(text), [text]);
  return (
    <div className={cn("text-sm leading-relaxed text-chat-body", className)}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS as never}
        rehypePlugins={REHYPE_PLUGINS as never}
        components={SHARED_COMPONENTS}
      >
        {prepared}
      </ReactMarkdown>
    </div>
  );
});
