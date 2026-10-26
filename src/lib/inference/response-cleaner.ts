// Post-processing for model replies — a focused port of SillyTavern's
// `cleanUpMessage` pipeline (st/public/script.js) plus the stop-string builder
// (`getStoppingStrings`). These are the FRONTEND fixes ST applies that the raw
// chat-completion API does not: they stop the model from speaking as the user,
// strip leaked speaker labels, drop a trailing half-finished sentence, and
// clean up stray control tokens. Without them you get exactly the symptoms
// users report — replies that ramble into the user's turn (repetition) or end
// mid-sentence (truncation).
//
// Kept dependency-free so it can run on the server (chat route) and, if needed,
// the client. Mirrors ST behaviour closely; comments cite the ST source.

export interface CleanOptions {
  charName: string;
  userName: string;
  /** Trim a trailing incomplete sentence (ST `power_user.trim_sentences`). */
  trimIncompleteSentences?: boolean;
  /** Collapse runs of newlines into one (ST `power_user.collapse_newlines`). */
  collapseNewlines?: boolean;
  /** Stop strings to shave off any trailing partial-match (ST cleanUpMessage). */
  stopStrings?: string[];
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * End-of-text / end-of-turn control tokens that bleed through from various model
 * families. `cleanResponse` truncates at the EARLIEST occurrence of any present
 * token (truncate-at-first, NOT a global replace — these are control tokens, so a
 * global replace would delete legitimate mid-content and change more than
 * intended). Families: `<|endoftext|>` (GPT-2 & co), `</s>` (Llama-2/Mistral EOS),
 * `<|eot_id|>` (Llama-3), `<end_of_turn>` (Gemma), `<|im_end|>` (ChatML/Qwen).
 * NOTE: `</s>` also spells an HTML `<s>…</s>` strikethrough close — an accepted
 * false-positive; truncate-at-first keeps the blast radius to trailing EOS bleed.
 */
const EOT_TOKENS = ["<|endoftext|>", "</s>", "<|eot_id|>", "<end_of_turn>", "<|im_end|>"];

/**
 * OpenAI-style chat-completion APIs reject more than this many stop strings, so
 * `buildStopStrings` caps its output here. A per-provider capability override is
 * deliberately deferred — see `docs/archive/code-quality/code-fragility-audit.md` item #7.
 */
const MAX_STOP_STRINGS = 4;

/**
 * Trim a string back to the end of the nearest complete sentence. Faithful port
 * of ST's `trimToEndSentence` (st/public/scripts/utils.js). Used to drop a
 * dangling partial sentence when the model is cut off by the token limit.
 *
 * @example trimToEndSentence("Hello, world! I am from") // "Hello, world!"
 */
function trimToEndSentence(input: string): string {
  if (!input) return "";

  const isEmoji = (x: string) =>
    /(\p{Emoji_Presentation}|\p{Extended_Pictographic})/gu.test(x);
  // Sentence-ending punctuation across scripts, plus closing marks RP uses.
  const punctuation = new Set([
    ".", "!", "?", "*", '"', ")", "}", "`", "]", "$",
    "。", "！", "？", "”", "）", "】", "’", "」", "_",
  ]);
  let last = -1;

  const characters = Array.from(input);
  for (let i = characters.length - 1; i >= 0; i--) {
    const char = characters[i];
    if (char === undefined) continue;
    const emoji = isEmoji(char);
    if (punctuation.has(char) || emoji) {
      const prev = i > 0 ? characters[i - 1] : undefined;
      if (!emoji && prev !== undefined && /[\s\n]/.test(prev)) {
        last = i - 1;
      } else {
        last = i;
      }
      break;
    }
  }

  if (last === -1) return input.trimEnd();
  return characters.slice(0, last + 1).join("").trimEnd();
}

/** Collapse consecutive newlines into a single one (ST `collapseNewlines`). */
function collapseNewlines(x: string): string {
  return x.replaceAll(/\n+/g, "\n");
}

/**
 * Build the `stop` array sent to the model — adapted from ST's
 * `getStoppingStrings`. The decisive one is `\n{{user}}:`: it halts generation
 * before the model writes the user's next turn, which is the usual source of
 * runaway/repetitive replies. Custom strings are appended and the whole list is
 * capped at `MAX_STOP_STRINGS` (ST `openai_max_stop_strings`) since OpenAI-style
 * APIs reject more.
 */
export function buildStopStrings(opts: {
  charName: string;
  userName: string;
  namesAsStopStrings?: boolean;
  customStopStrings?: string[];
}): string[] {
  const result: string[] = [];
  if (opts.namesAsStopStrings !== false) {
    const user = opts.userName.trim();
    if (user) {
      result.push(`\n${user}:`);
      result.push(`${user}:`);
    }
  }
  for (const s of opts.customStopStrings ?? []) {
    const v = s.trim();
    if (v) result.push(v);
  }
  return result.filter((x, i) => x && result.indexOf(x) === i).slice(0, MAX_STOP_STRINGS);
}

/**
 * Clean a finished reply. Order mirrors ST's `cleanUpMessage`, minus the
 * instruct/group/impersonate branches that don't apply to a chat-completion RP
 * client. Should run on the FINAL assembled text, not per streamed chunk (ST
 * shows incomplete sentences while streaming, then cleans on completion).
 */
export function cleanResponse(text: string, opts: CleanOptions): string {
  let msg = text;
  if (!msg) return "";

  // 0. A reasoning close tag left at the very start when a host splits the
  //    thinking out but not its delimiter (`</mm:think>` on DeepInfra's
  //    minimax-m3, 7/16 replies, 2026-10-25). Start-only: mid-text it is prose.
  msg = msg.replace(/^\s*<\/(?:[a-z]+:)?think>\s*/i, "");

  // 1. Shave off any trailing partial overlap with a stop string. The API
  //    sometimes emits the first chars of a stop string before halting.
  for (const stop of opts.stopStrings ?? []) {
    if (!stop) continue;
    for (let j = stop.length; j > 0; j--) {
      if (msg.slice(-j) === stop.slice(0, j)) {
        msg = msg.slice(0, -j);
        break;
      }
    }
  }

  // 2. Optional newline collapse.
  if (opts.collapseNewlines) msg = collapseNewlines(msg);

  // 3. Strip trailing invisible whitespace on each line (ST cleanUpMessage).
  msg = msg.replace(/[^\S\r\n]+$/gm, "");

  // 4. trimWrongNames — the model speaking as {{user}}. ST deletes the whole
  //    reply if it *starts* as the user; we instead strip just that leading
  //    label so a stray prefix doesn't nuke an otherwise-good reply. Any point
  //    where it switches to the user's turn (`\n{{user}}:`) is cut — this is
  //    the core anti-repetition fix.
  const user = opts.userName.trim();
  if (user) {
    const userEsc = escapeRegex(user);
    msg = msg.replace(new RegExp(`^${userEsc}:\\s*`), "");
    const turnIdx = msg.search(new RegExp(`\\n${userEsc}:`));
    if (turnIdx >= 0) msg = msg.slice(0, turnIdx);
  }

  // 5. Drop the model's own speaker label wherever it leaks (ST name2 strip).
  const char = opts.charName.trim();
  if (char) {
    const charEsc = escapeRegex(char);
    msg = msg.replace(new RegExp(`(^|\\n)${charEsc}:\\s*`, "g"), "$1");
  }

  // 6. Truncate at the first end-of-text/-turn control token that bled through
  //    (earliest occurrence of ANY known family — see EOT_TOKENS).
  let cut = -1;
  for (const tok of EOT_TOKENS) {
    const i = msg.indexOf(tok);
    if (i !== -1 && (cut === -1 || i < cut)) cut = i;
  }
  if (cut !== -1) msg = msg.substring(0, cut);

  // 7. Trim a dangling incomplete sentence (the "left halfway" fix).
  if (opts.trimIncompleteSentences) msg = trimToEndSentence(msg);

  return msg.trim();
}
