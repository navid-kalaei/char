#!/usr/bin/env node
// promptgen — a multistage pipeline that turns a chat-session message reference
// into an IMAGE-GENERATION prompt: a vivid, structured caption (+ negative
// prompt) you can paste into a text-to-image model (SDXL / Flux / Midjourney /
// DALL·E) to render the scene at that moment of the roleplay.
//
// It reads everything straight off disk (no running ST / Next required) and
// accepts BOTH loob `.json` chats (data/users/<id>/chats/…) and SillyTavern
// `.jsonl` chats (<st>/<user>/chats/<Char>/….jsonl — including external installs):
//   • the chat session                           (the transcript + summary state)
//   • the character card PNG                      (appearance / description / …)
//   • the linked world / lorebook                (setting facts matched to scene)
// and walks the material through staged LLM distillation that extracts the
// VISUALS, then composes the final image prompt. The LLM is configured ENTIRELY
// from scripts/.env (NEVER the repo-root .env), so this testing tool can point at
// a different key/model than the app with no variable collision — every var it
// reads is PROMPTGEN_*.
//
// Pipeline stages:
//   1. resolve & load        chat + focal message + character card + world
//   2. character appearance  visual descriptors only (HIGH weight)
//   3. setting / environment location, lighting, atmosphere
//   4. current moment        the focal message's pose / expression / action
//                            / lighting — what the image actually depicts (HIGH)
//   5. visual continuity     persistent visual facts from earlier history only
//                            (wounds, outfit changes, held items) — LOW weight
//   6. compose               assemble into one image prompt + negative prompt
//
// Weighting matches a single still image: the character's appearance and the
// most recent moment dominate; older history contributes only persistent visual
// facts (it can't all fit in one frame), so it gets the smallest share.
//
// Usage:
//   node scripts/promptgen.mjs <chat.json | chat-dir> [messageLine] [options]
//
//   messageLine   1-based index of the message to depict (default: last
//                 message). That message IS the moment rendered; earlier
//                 messages supply visual context/continuity. Ignored if --find
//                 is given.
//
// Options:
//   --find <text>   pick the (last) message containing this snippet instead of a
//                   line number — quote/whitespace-normalized, case-insensitive
//   --chat <id>     when arg1 is a directory, pick this chat by file/name
//   --style <text>  art-style modifiers appended to the prompt (overrides env)
//   --out <file>    also write the composed image prompt to a file
//   --json          print the full staged result as JSON (prompt + parts)
//   --no-llm        skip all LLM calls (rough assembly) — runs with no key
//   --recent <n>    recent-message window feeding the moment stage (default 8)
//   -h, --help      show this help
//
// See scripts/.env.example for configuration.

import { promises as fs } from "node:fs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

// ─────────────────────────────────────────────────────────────────────────────
// Config — loaded ONLY from scripts/.env so it never inherits/collides with the
// app's root .env. Process env still wins (handy for one-off overrides in CI).
// ─────────────────────────────────────────────────────────────────────────────
function loadScriptEnv() {
  const env = {};
  try {
    const raw = readFileSync(path.join(SCRIPT_DIR, ".env"), "utf8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
      if (!m) continue;
      env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no scripts/.env — rely on process env / defaults */
  }
  // Real process env overrides the file, but we only ever read PROMPTGEN_* keys,
  // so nothing from the root .env that the shell exported can leak in by accident.
  return (key, fallback) => process.env[key] ?? env[key] ?? fallback;
}
const get = loadScriptEnv();

const CONFIG = {
  provider: (get("PROMPTGEN_PROVIDER", "anthropic") || "anthropic").toLowerCase(),
  apiKey: get("PROMPTGEN_API_KEY", ""),
  model: get("PROMPTGEN_MODEL", ""),
  baseUrl: get("PROMPTGEN_BASE_URL", ""),
  // Roots let you run against a snapshot/backup instead of the live data dir.
  dataRoot: path.resolve(REPO_ROOT, get("PROMPTGEN_DATA_ROOT", "data")),
  stRoot: path.resolve(REPO_ROOT, get("PROMPTGEN_ST_ROOT", "st/data")),
  recentWindow: int(get("PROMPTGEN_RECENT_MESSAGES", "8"), 8),
  // Messages AFTER the focal to also feed the moment stage. A single line is
  // often one beat of an ongoing tableau; a small lookahead helps reconstruct
  // who is present and the full configuration (overrides with --after).
  contextAfter: int(get("PROMPTGEN_CONTEXT_AFTER", "3"), 3),
  longThreshold: int(get("PROMPTGEN_LONG_THRESHOLD", "20"), 20),
  maxPromptTokens: int(get("PROMPTGEN_MAX_TOKENS", "6000"), 6000),
  timeoutMs: int(get("PROMPTGEN_TIMEOUT_MS", "60000"), 60000),
  artStyle: get(
    "PROMPTGEN_ART_STYLE",
    // Default to a PHOTO look — "digital painting/artstation" push illustration.
    "raw photo, photorealistic, realistic skin texture, film grain, depth of field, sharp focus, 4k"
  ),
  // Max characters for the POSITIVE / NEGATIVE prompt. Many image APIs cap the
  // field (Novita = 1024 runes); diffusion models also ignore very long tails.
  // Kept a little under 1024 to leave room for tags callers prepend (e.g. Pony
  // "score_9, …"). Hard-clamped on a comma boundary after composing.
  maxPromptChars: int(get("PROMPTGEN_MAX_PROMPT_CHARS", "950"), 950),
};

function defaultModel() {
  return CONFIG.provider === "openai" ? "gpt-4o-mini" : "claude-sonnet-4-6";
}

function int(v, fallback) {
  const n = parseInt(String(v), 10);
  return Number.isFinite(n) ? n : fallback;
}

// Rough token estimate (chars/4). Good enough for budgeting a testing tool;
// the real app uses per-model tokenizers, but we deliberately stay zero-dep.
const estTokens = (s) => Math.ceil((s || "").length / 4);

// ─────────────────────────────────────────────────────────────────────────────
// CLI parsing
// ─────────────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const opts = {
    positional: [],
    chat: null,
    out: null,
    json: false,
    noLlm: false,
    recent: null,
    after: null,
    style: null,
    find: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--no-llm") opts.noLlm = true;
    else if (a === "--chat") opts.chat = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--style") opts.style = argv[++i];
    else if (a === "--find") opts.find = argv[++i];
    else if (a === "--recent") opts.recent = int(argv[++i], CONFIG.recentWindow);
    else if (a === "--after") opts.after = int(argv[++i], CONFIG.contextAfter);
    else if (a.startsWith("--")) fail(`Unknown option: ${a}`);
    else opts.positional.push(a);
  }
  return opts;
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// HELP = the leading comment block (everything from the first `//` line after
// the shebang up to the first non-comment line), with the `// ` prefix stripped.
function buildHelp() {
  const lines = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
  const out = [];
  let started = false;
  for (const l of lines) {
    if (l.startsWith("#!")) continue;
    if (l.startsWith("//")) {
      started = true;
      out.push(l.replace(/^\/\/ ?/, ""));
    } else if (started) {
      break;
    }
  }
  return out.join("\n");
}
const HELP = buildHelp();

// ─────────────────────────────────────────────────────────────────────────────
// Stage 0 — Resolve the message reference into loaded material.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolve the message reference into a normalized source, supporting BOTH:
 *   • loob `.json`     — { messages:[{role,content,hidden}], characterId, summary… }
 *                        under data/users/<id>/chats/; card/world via the ST handle.
 *   • SillyTavern `.jsonl` — line 1 metadata, then one message object per line
 *                        ({name,is_user,is_system,mes,…}); under <st>/<user>/chats/
 *                        <CharFolder>/<file>.jsonl; card/world live in sibling dirs.
 *
 * Returns: { path, title, messages, characterName, charactersDir, worldsDir,
 *            cardName, summary, summarisedThrough, format }.
 */
async function resolveSource(target, chatId) {
  let file = path.resolve(target);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat) fail(`Chat path not found: ${target}`);
  if (stat.isDirectory()) {
    const entries = (await fs.readdir(file)).filter(
      (f) => f.endsWith(".json") || f.endsWith(".jsonl")
    );
    if (chatId) {
      const match = entries.find(
        (f) => f === chatId || f === `${chatId}.json` || f === `${chatId}.jsonl`
      );
      if (!match) fail(`Chat "${chatId}" not found in ${target}`);
      file = path.join(file, match);
    } else if (entries.length === 1) {
      file = path.join(file, entries[0]);
    } else {
      console.error(`Multiple chats in ${target}; pass one with --chat <name>:`);
      for (const e of entries) console.error(`  - ${e}`);
      process.exit(1);
    }
  }

  const raw = await fs.readFile(file, "utf8");
  return file.endsWith(".jsonl")
    ? resolveStJsonl(file, raw)
    : resolveLoobJson(file, raw);
}

function resolveLoobJson(file, raw) {
  const chat = JSON.parse(raw);
  if (!Array.isArray(chat.messages)) fail(`Not a loob chat session file: ${file}`);
  // loob characters/worlds live in the per-user ST dir, addressed by handle.
  const m = path.resolve(file).match(/[/\\]users[/\\]([^/\\]+)[/\\]/);
  if (!m) {
    fail(
      `Could not derive userId from loob chat path (expected …/users/<id>/chats/…): ${file}`
    );
  }
  const handle = stHandle(m[1]);
  const userDir = path.join(CONFIG.stRoot, handle);
  return {
    path: file,
    title: chat.title || chat.id || path.basename(file),
    messages: chat.messages.map((mm) => ({
      role: mm.role === "character" ? "character" : "user",
      content: mm.content || "",
      hidden: Boolean(mm.hidden),
    })),
    characterName: chat.characterId,
    cardName: chat.characterId,
    charactersDir: path.join(userDir, "characters"),
    worldsDir: path.join(userDir, "worlds"),
    summary: chat.summarisedThrough > 0 ? chat.summary || "" : "",
    summarisedThrough: chat.summarisedThrough || 0,
    format: "loob",
  };
}

function resolveStJsonl(file, raw) {
  // JSONL: line 1 is chat metadata; every later non-blank line is a message.
  // `mes` already holds the active swipe, so we read it directly.
  const lines = raw.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) fail(`Empty chat file: ${file}`);
  let meta = {};
  try {
    meta = JSON.parse(lines[0]);
  } catch {
    /* some exports omit the metadata header; treat every line as a message */
  }
  const msgLines = meta.chat_metadata !== undefined ? lines.slice(1) : lines;
  const messages = [];
  for (const line of msgLines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue; // skip any malformed line rather than aborting the whole chat
    }
    if (typeof obj.mes !== "string") continue;
    messages.push({
      role: obj.is_user ? "user" : "character",
      content: obj.mes,
      hidden: Boolean(obj.is_system),
    });
  }
  if (messages.length === 0) fail(`No messages parsed from ST chat: ${file}`);

  // <stUser>/chats/<CharFolder>/<file>.jsonl → character card + worlds are in
  // the ST user dir two levels up. The chat FOLDER name is the character name
  // (ST names the card file identically); fall back to metadata.character_name.
  const charFolder = path.basename(path.dirname(file));
  const stUserDir = path.resolve(path.dirname(file), "..", "..");
  const characterName =
    meta.character_name && meta.character_name !== "unused"
      ? meta.character_name
      : charFolder;
  return {
    path: file,
    title: path.basename(file, ".jsonl"),
    messages,
    characterName,
    cardName: charFolder, // card file matches the chat-folder name
    charactersDir: path.join(stUserDir, "characters"),
    worldsDir: path.join(stUserDir, "worlds"),
    summary: "", // ST stores summaries in extensions; not read here
    summarisedThrough: 0,
    format: "st-jsonl",
  };
}

/** Normalize curly quotes/whitespace so snippet matching is robust. */
function normalizeForMatch(s) {
  return (s || "")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

/** ST account handle for a loob user id (mirrors src/lib/auth/st-provision.ts). */
function stHandle(userId) {
  const slug = userId.toLowerCase().replace(/[^a-z0-9]/g, "");
  return `loob-${slug}`.slice(0, 64);
}

// ─────────────────────────────────────────────────────────────────────────────
// Character card — parse the v2/v3 PNG (tEXt `chara` chunk, base64 JSON).
// ─────────────────────────────────────────────────────────────────────────────
function readPngTextChunks(buf) {
  // PNG signature is 8 bytes; chunks are [len:4][type:4][data:len][crc:4].
  const chunks = {};
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "tEXt" || type === "iTXt") {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const kw = data.toString("latin1", 0, nul).toLowerCase();
        // iTXt has extra header bytes; for our purpose the payload is base64
        // JSON either way and the decoders tolerate the small prefix slop by
        // trimming non-base64 chars before decoding.
        chunks[kw] = data.toString("latin1", nul + 1);
      }
    }
    off += 12 + len;
    if (type === "IEND") break;
  }
  return chunks;
}

function decodeCardPayload(b64) {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  return JSON.parse(Buffer.from(clean, "base64").toString("utf8"));
}

async function loadCharacter(charactersDir, cardName) {
  const cardPath = path.join(charactersDir, `${cardName}.png`);
  const buf = await fs.readFile(cardPath).catch(() => null);
  if (!buf) {
    return {
      path: cardPath,
      found: false,
      name: cardName,
      description: "",
      personality: "",
      scenario: "",
      firstMessage: "",
      messageExample: "",
      systemPrompt: "",
      world: null,
      characterBook: null,
    };
  }
  const chunks = readPngTextChunks(buf);
  const raw = chunks["chara"] || chunks["ccv3"];
  if (!raw) fail(`No character metadata in card: ${cardPath}`);
  const card = decodeCardPayload(raw);
  const d = card.data ?? card;
  return {
    path: cardPath,
    found: true,
    name: d.name || card.name || cardName,
    description: d.description || "",
    personality: d.personality || "",
    scenario: d.scenario || "",
    firstMessage: d.first_mes || "",
    messageExample: d.mes_example || "",
    systemPrompt: d.system_prompt || "",
    world: d.extensions?.world || null,
    characterBook: d.character_book || null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// World / lorebook — normalize ST world files AND embedded character_books into
// one entry shape, then match against the recent scene text.
// ─────────────────────────────────────────────────────────────────────────────
function normalizeWorldEntries(source) {
  // ST world file: { entries: { "0": {key, keysecondary, content, constant…} } }
  // v2/v3 book:     { entries: [ {keys, secondary_keys, content, constant…} ] }
  if (!source || !source.entries) return [];
  const raw = Array.isArray(source.entries)
    ? source.entries
    : Object.values(source.entries);
  return raw
    .map((e) => ({
      keys: (e.key || e.keys || []).filter(Boolean),
      content: (e.content || "").trim(),
      constant: Boolean(e.constant),
      disabled: Boolean(e.disable) || e.enabled === false,
      comment: e.comment || e.name || "",
      order:
        typeof e.order === "number"
          ? e.order
          : typeof e.insertion_order === "number"
            ? e.insertion_order
            : 100,
    }))
    .filter((e) => e.content && !e.disabled);
}

async function loadWorldEntries(worldsDir, character) {
  // Prefer the external ST world file the card names; fall back to the lorebook
  // embedded in the card. Both feed the same normalizer.
  const out = [];
  if (character.world && worldsDir) {
    const wp = path.join(worldsDir, `${character.world}.json`);
    const raw = await fs.readFile(wp, "utf8").catch(() => null);
    if (raw) out.push(...normalizeWorldEntries(JSON.parse(raw)));
  }
  if (out.length === 0 && character.characterBook) {
    out.push(...normalizeWorldEntries(character.characterBook));
  }
  return out;
}

/** Keyword-match world entries against the recent scene (constant = always). */
function selectWorldEntries(entries, sceneText) {
  const hay = sceneText.toLowerCase();
  const hit = (e) =>
    e.constant ||
    e.keys.some((k) => {
      const key = String(k).toLowerCase().trim();
      return key && hay.includes(key);
    });
  return entries
    .filter(hit)
    .sort((a, b) => b.order - a.order)
    .slice(0, 12);
}

// ─────────────────────────────────────────────────────────────────────────────
// LLM client — Anthropic Messages OR OpenAI-compatible chat/completions.
// ─────────────────────────────────────────────────────────────────────────────
async function llm(system, user, { maxTokens = 1024 } = {}) {
  const model = CONFIG.model || defaultModel();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);
  try {
    if (CONFIG.provider === "anthropic") {
      const base = CONFIG.baseUrl || "https://api.anthropic.com";
      const res = await fetch(`${base}/v1/messages`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": CONFIG.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: "user", content: user }],
        }),
      });
      if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
      const json = await res.json();
      return (json.content || []).map((b) => b.text || "").join("").trim();
    }
    // openai-compatible
    const base = CONFIG.baseUrl || "https://api.openai.com/v1";
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${CONFIG.apiKey}`,
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
    const json = await res.json();
    return (json.choices?.[0]?.message?.content || "").trim();
  } finally {
    clearTimeout(timer);
  }
}

/** Truncate to roughly `tokens` worth of characters on a word boundary. */
function clampToTokens(text, tokens) {
  const max = tokens * 4;
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + " […]";
}

// ─────────────────────────────────────────────────────────────────────────────
// Visual-extraction stages. Each turns roleplay prose into VISUAL descriptors
// for an image generator. With --no-llm they fall back to raw/truncated source
// so the pipeline is exercisable without an API key (rougher prompt).
// ─────────────────────────────────────────────────────────────────────────────
async function stageCharacterVisual(character, budgetTokens, noLlm) {
  const source = [
    character.description && `DESCRIPTION:\n${character.description}`,
    character.personality && `PERSONALITY:\n${character.personality}`,
    character.scenario && `SCENARIO:\n${character.scenario}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!source.trim()) return "";
  if (noLlm) return clampToTokens(source, budgetTokens);
  // Always call the LLM here: the card is full of non-visual noise (personality,
  // backstory, example dialogue) and we want appearance only — that's extraction,
  // not mere compression.
  return llm(
    "You extract a character's PHYSICAL APPEARANCE for a text-to-image model. " +
      "Output ONLY visual descriptors as comma-separated phrases, keeping EVERY " +
      "concrete physical detail in the source: species/kind, apparent age, " +
      "gender, body type and proportions, skin, hair (color, length, style), " +
      "eyes, face, distinctive marks/features, and default outfit/clothing, plus " +
      "any signature visual aura or effects. If two or more distinct characters " +
      "are described, give each one its own labeled block. Ignore personality and " +
      "backstory. Invent nothing not implied by the text.",
    `Character source:\n\n${source}`,
    { maxTokens: budgetTokens }
  );
}

async function stageSettingVisual(worldEntries, scenario, budgetTokens, noLlm) {
  const source = [
    scenario && `SCENARIO:\n${scenario}`,
    worldEntries.length &&
      "WORLD:\n" +
        worldEntries.map((e) => (e.comment ? `[${e.comment}] ` : "") + e.content).join("\n\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!source.trim()) return "";
  if (noLlm) return clampToTokens(source, budgetTokens);
  return llm(
    "You extract the VISUAL SETTING for a text-to-image model. Output ONLY " +
      "scene descriptors as concise comma-separated phrases: location and " +
      "architecture/nature, time of day, weather, lighting, color palette, " +
      "atmosphere/mood, and notable background objects. No lore, no story, no names " +
      "of events. Invent nothing not implied by the text.",
    `Setting source:\n\n${source}`,
    { maxTokens: budgetTokens }
  );
}

async function stageMomentVisual(focal, recent, charName, userName, budgetTokens, noLlm) {
  // The single most important stage: what the IMAGE actually depicts. The focal
  // message is the moment; the few preceding lines give immediate visual context.
  if (!focal && recent.length === 0) return "";
  const transcript = recent
    .map(
      (m) =>
        `${m.role === "character" ? charName : userName}${m._idx === focal?._idx ? " [MOMENT]" : ""}: ${m.content}`
    )
    .join("\n\n");
  if (noLlm) return clampToTokens(focal?.content || transcript, budgetTokens);
  return llm(
    "You are a forensic scene describer for a text-to-image model. The excerpt " +
      "is an ongoing scene; the line marked [MOMENT] is the instant to freeze, " +
      "but READ ALL the surrounding lines (before and after) to reconstruct the " +
      "complete tableau — a single line often mentions only part of it. First " +
      "settle the facts true at this instant: EVERY person physically present " +
      "(do not drop a participant just because the [MOMENT] line doesn't name " +
      "them), and the established configuration (who is where, who is doing what " +
      "to whom). " +
      "Your VERY FIRST output line must be exactly `CAST: males=<n>, females=<m>` " +
      "counting every person in frame — this drives the image's count tags, so it " +
      "must be exact. Then be EXHAUSTIVE and explicit and OMIT NOTHING physical. " +
      "Structure the rest as one labeled block PER PERSON in frame:\n" +
      "  <name>: state of dress (every garment AND what is removed/displaced/" +
      "exposed, or full nudity), exact body posture and position (kneeling, " +
      "straddling, bent over, on back, etc.), where they are in frame and " +
      "relative to the others, limb and hand placement, facial expression and " +
      "emotion, and the precise physical action/act they are performing right " +
      "now.\n" +
      "Then a CONTACT line: every point of physical contact, penetration, grip, " +
      "or interaction between the people. Then a COMPOSITION line: the camera " +
      "framing, who is positioned where relative to the others (who is on top / " +
      "underneath / behind / between), the gaze direction and eye contact, and " +
      "the SINGLE defining action of this exact instant. Then a SCENE line: " +
      "props, furniture, surroundings, lighting and mood implied right now.\n" +
      "Describe the explicit acts and the bodies plainly and concretely — do not " +
      "sanitize, soften, abstract, or summarize them away. Present tense. Ground " +
      "every detail in the text; invent nothing.",
    `Excerpt (the [MOMENT] line is what to depict):\n\n${transcript}`,
    { maxTokens: budgetTokens }
  );
}

async function stageContinuityVisual(storedSummary, olderMessages, charName, budgetTokens, noLlm) {
  // Lowest weight: only persistent VISUAL facts from earlier that would change
  // how this frame looks (wounds, torn/changed clothing, items held, dirt, etc.).
  const transcript = olderMessages
    .map((m) => `${m.role === "character" ? charName : "User"}: ${m.content}`)
    .join("\n");
  const source = [
    storedSummary && `EARLIER SUMMARY:\n${storedSummary}`,
    transcript && `EARLIER TRANSCRIPT:\n${transcript}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  if (!source.trim()) return "";
  if (noLlm) return "";
  return llm(
    "List ONLY persistent VISUAL continuity facts from earlier in this story " +
      "that would still be visible on the character or scene now: injuries/wounds, " +
      "changes to clothing or appearance, items being worn or held, dirt/blood, " +
      "or a fixed location. Comma-separated phrases. Ignore all plot and dialogue. " +
      "If there are none, output exactly: none",
    `Earlier material:\n\n${source}`,
    { maxTokens: budgetTokens }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Compose — turn the visual parts into ONE image prompt + negative prompt. With
// a key this is an LLM call (best quality); with --no-llm it falls back to a
// deterministic concatenation so the tool still produces a usable prompt.
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_NEGATIVE =
  "extra limbs, extra arms, extra legs, extra hands, fused limbs, fused bodies, " +
  "conjoined, multiple bodies, malformed limbs, missing limbs, mutated hands, " +
  "extra fingers, fused fingers, bad anatomy, bad proportions, deformed, " +
  "disfigured, malformed, lowres, blurry, text, watermark, signature, logo, " +
  "jpeg artifacts, cropped, out of frame, duplicate, worst quality, low quality";

function cleanDescriptors(text) {
  return (text || "")
    .replace(/^\s*(POSITIVE|NEGATIVE|PROMPT)\s*:?\s*/gim, "")
    .replace(/\s*\n\s*/g, ", ")
    .replace(/\s*,\s*,\s*/g, ", ")
    .replace(/^[,\s]+|[,\s]+$/g, "")
    .trim();
}

/**
 * Clamp a comma-separated prompt to `maxChars` WITHOUT cutting mid-clause: drop
 * whole trailing tags until it fits. Because the prompt is front-loaded (the
 * defining action/composition lead), trimming the tail loses the least.
 */
function clampClausesToChars(text, maxChars) {
  if (!text || text.length <= maxChars) return text;
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  const kept = [];
  let len = 0;
  for (const p of parts) {
    const add = (kept.length ? 2 : 0) + p.length; // ", "
    if (len + add > maxChars) break;
    kept.push(p);
    len += add;
  }
  return kept.join(", ");
}

/**
 * Canonical booru count/group tags from a male/female headcount. Built in code
 * (not by the LLM) because the model honors these literally and getting the
 * number or ffm/mmf ratio wrong drops or duplicates people in the render.
 */
function countTags(males, females) {
  const total = males + females;
  if (total <= 0) return "";
  const tags = [];
  if (males > 0) tags.push(`${males}boy${males > 1 ? "s" : ""}`);
  if (females > 0) tags.push(`${females}girl${females > 1 ? "s" : ""}`);
  if (total === 3) {
    tags.push("(threesome:1.3)");
    if (males === 1 && females === 2) tags.push("ffm threesome");
    else if (males === 2 && females === 1) tags.push("mmf threesome");
    tags.push("group sex");
  } else if (total >= 4) {
    tags.push("(group sex:1.3)", "orgy");
  }
  return tags.join(", ");
}

/** Pull `CAST: males=N, females=M` out of the moment description. */
function parseCast(momentText) {
  const m = /CAST:\s*males\s*=\s*(\d+)\s*,\s*females\s*=\s*(\d+)/i.exec(momentText || "");
  return m ? { males: parseInt(m[1], 10), females: parseInt(m[2], 10) } : null;
}

/**
 * True if a tag encodes a people-count or group label. The LLM keeps leaking
 * these (e.g. "MFM threesome") even when told not to, and a wrong/extra one
 * fights the deterministic count and makes the model render the wrong number of
 * people — so we strip them ALL and keep only the count we computed.
 */
function isCountGroupTag(tag) {
  const s = tag.toLowerCase().replace(/[()]/g, "").replace(/:[0-9.]+/g, "").trim();
  return (
    /\b\d+\s*(boy|girl|futa|male|female)s?\b/.test(s) ||
    /\b(solo|duo|couple|trio|threesome|foursome|fivesome|sixsome|gangbang|orgy)\b/.test(s) ||
    /\bgroup(\s*sex)?\b/.test(s) ||
    /\b[mf]{3,4}\b/.test(s) || // ffm, mmf, mfm, fmf, mmmf …
    /\bmultiple\s+(girls|boys|people|women|men)\b/.test(s)
  );
}

// Body-position booru tags. Listing several mutually-exclusive ones (missionary
// + doggystyle + reverse cowgirl …) makes the model grow extra limbs trying to
// satisfy all of them, so we keep only the first few and drop the rest.
const POSITION_TAGS = [
  "missionary", "doggystyle", "reverse cowgirl", "cowgirl position", "cowgirl",
  "girl on top", "straddling", "kneeling", "standing", "sex from behind",
  "from behind", "spooning", "mating press", "prone bone", "bent over",
  "squatting", "lying on back", "on back", "on side", "sitting",
];
function capPositions(str, max = 2) {
  let kept = 0;
  return (str || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => {
      const s = t.toLowerCase();
      const isPos = POSITION_TAGS.some((p) => s === p || s.includes(p));
      if (!isPos) return true;
      kept += 1;
      return kept <= max;
    })
    .join(", ");
}

/** Dedupe comma-separated tags case-insensitively, preserving order. */
function dedupeTags(str) {
  const seen = new Set();
  return (str || "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .filter((t) => {
      const k = t.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .join(", ");
}

async function composeImagePrompt(parts, character, artStyle, budgetTokens, noLlm) {
  const { characterVisual, settingVisual, momentVisual, continuityVisual, focalText } = parts;
  const cast = parseCast(momentVisual);
  const countTag = cast ? countTags(cast.males, cast.females) : "";
  const continuity =
    continuityVisual && continuityVisual.trim().toLowerCase() !== "none"
      ? continuityVisual
      : "";

  if (noLlm) {
    // Deterministic assembly: subject+appearance → moment → setting → continuity
    // → style. Ordering encodes the weighting (appearance & moment lead).
    const positive = clampClausesToChars(
      cleanDescriptors(
        [
          character.name && `${character.name}`,
          momentVisual,
          characterVisual,
          settingVisual,
          continuity,
          artStyle,
        ]
          .filter(Boolean)
          .join(", ")
      ),
      CONFIG.maxPromptChars
    );
    return { positive, negative: DEFAULT_NEGATIVE };
  }

  const user = [
    momentVisual && `CURRENT MOMENT TO DEPICT (highest priority — keep ALL of it):\n${momentVisual}`,
    // The raw focal message is included so no physical detail or act is lost to a
    // second summarization pass — the model can recover anything the moment stage
    // under-stated straight from the source.
    focalText && `RAW SOURCE MESSAGE (authoritative — mine it for any missed physical detail):\n${focalText}`,
    characterVisual && `CHARACTER REFERENCE (use ONLY for fixed traits like face/hair/build; the MOMENT overrides clothing & state):\n${characterVisual}`,
    settingVisual && `SETTING / ENVIRONMENT:\n${settingVisual}`,
    continuity && `VISUAL CONTINUITY (persistent details):\n${continuity}`,
    `DESIRED ART STYLE: ${artStyle}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const text = await llm(
    "You are an expert prompt engineer for Pony/SDXL booru-trained image models. " +
      "Output a FLAT, comma-separated list of canonical danbooru tags and short " +
      "tag-phrases — NO sentences, NO labels, NO 'person 1:'/'1boy:' headers, NO " +
      "colons except a single numeric attention weight like (tag:1.3). Use the " +
      "model's real vocabulary (booru tags), and never repeat a tag. " +
      "The CURRENT MOMENT reconstructs the full tableau; depict that whole scene " +
      "in this tag order:\n" +
      "1) Do NOT emit people-count tags (no `1boy`/`2girls`/`threesome`/`solo` — " +
      "those are added separately and exactly). Begin instead with FRAMING: " +
      "`full body, wide shot, all bodies in frame` — never close-up.\n" +
      "2) POSITION/ACT tags: pick ONE single coherent body configuration that " +
      "matches the scene and at most ~5 mutually-consistent act tags. CRITICAL: " +
      "NEVER list contradictory or alternative positions together (e.g. do NOT " +
      "combine reverse cowgirl + doggystyle + missionary, and do not pile on every " +
      "penetration tag). Conflicting position tags make the model grow extra " +
      "limbs. Choose the few that are actually true at this instant (e.g. `girl on " +
      "top, straddling, sex from behind, double penetration, hair pull, eye " +
      "contact`) and stop.\n" +
      "3) APPEARANCE tags (merged, not per-person labelled): hair, eyes, body, e.g. " +
      "`raven hair, ponytail, blue eyes, large breasts, muscular male, nude`.\n" +
      "4) SETTING + lighting, then art-style/quality tags including `anatomically " +
      "correct, perfect anatomy`.\n" +
      "Use ONLY positions and acts actually present in the MOMENT / RAW SOURCE — " +
      "do NOT invent acts that aren't there (no added anilingus, kissing, etc.). " +
      "Keep ALL the people, but favor a CLEAN, coherent, anatomically-plausible " +
      "image over cramming in every act. Don't soften or censor; state comes from " +
      `the MOMENT/RAW SOURCE. Keep POSITIVE under ${CONFIG.maxPromptChars} ` +
      "characters and avoid tag spam. NEGATIVE must lead with anatomy + count " +
      "fixes: `extra limbs, extra arms, extra legs, extra hands, fused limbs, " +
      "fused bodies, conjoined, multiple bodies, malformed limbs, missing limbs, " +
      "deformed, mutated, disfigured, bad anatomy, bad hands, extra fingers, " +
      "solo, duo, couple, extra person, cropped, out of frame, lowres, blurry, " +
      "watermark, text, cartoon, 3d`. Respond EXACTLY:\nPOSITIVE: <tags>\n" +
      "NEGATIVE: <tags>",
    user,
    { maxTokens: budgetTokens }
  );

  // Parse the POSITIVE / NEGATIVE blocks; fall back gracefully if the model
  // didn't follow the format.
  const posMatch = text.match(/POSITIVE\s*:?\s*([\s\S]*?)(?:\n\s*NEGATIVE\s*:|$)/i);
  const negMatch = text.match(/NEGATIVE\s*:?\s*([\s\S]*)$/i);
  // Front-load the deterministic count tags (the LLM was told NOT to emit them);
  // strip EVERY count/group tag it leaked anyway so only the correct count
  // survives, then dedupe — conflicting/duplicate count tags warp the headcount.
  let posBody = cleanDescriptors(posMatch ? posMatch[1] : text);
  if (countTag) {
    posBody = posBody
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t && !isCountGroupTag(t))
      .join(", ");
  }
  const positive = clampClausesToChars(
    capPositions(dedupeTags([countTag, posBody].filter(Boolean).join(", "))),
    CONFIG.maxPromptChars
  );
  const negative = clampClausesToChars(
    negMatch ? cleanDescriptors(negMatch[1]) : DEFAULT_NEGATIVE,
    CONFIG.maxPromptChars
  );
  return { positive, negative: negative || DEFAULT_NEGATIVE };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts.positional.length === 0) {
    console.log(HELP);
    process.exit(opts.help ? 0 : 1);
  }

  const recentWindow = opts.recent ?? CONFIG.recentWindow;

  // ── Stage 0: resolve & load (loob .json or SillyTavern .jsonl) ────────────
  const src = await resolveSource(opts.positional[0], opts.chat);
  const chatPath = src.path;
  const allMessages = src.messages;

  // Visible messages tagged with their absolute index (so the stored-summary
  // boundary stays exact even when hidden messages are filtered out mid-stream).
  const visible = allMessages
    .map((m, idx) => ({ ...m, _idx: idx }))
    .filter((m) => !m.hidden);

  // Focal message = the one to depict. Selected by --find "<snippet>" (matched
  // against message content, quote/whitespace-normalized) or by 1-based message
  // line; default is the last message.
  let focalPos;
  let foundBy = null;
  if (opts.find) {
    const needle = normalizeForMatch(opts.find);
    // Last match wins — snippets usually identify a specific later beat.
    for (let i = visible.length - 1; i >= 0; i--) {
      if (normalizeForMatch(visible[i].content).includes(needle)) {
        focalPos = i;
        break;
      }
    }
    if (focalPos === undefined) {
      fail(`--find: no message contains that text in ${chatPath}`);
    }
    foundBy = `--find (message ${visible[focalPos]._idx + 1} of ${allMessages.length})`;
  } else {
    const line = opts.positional[1]
      ? int(opts.positional[1], allMessages.length)
      : allMessages.length;
    if (line < 1) fail(`messageLine must be >= 1 (got ${line})`);
    const focalAbsIdx = Math.min(Math.max(1, line), allMessages.length) - 1;
    focalPos = visible.findIndex((m) => m._idx === focalAbsIdx);
    if (focalPos === -1) focalPos = visible.length - 1;
  }
  const focal = visible[focalPos] || null;
  const line = (focal?._idx ?? allMessages.length - 1) + 1;

  const character = await loadCharacter(src.charactersDir, src.cardName);
  const worldEntriesAll = await loadWorldEntries(src.worldsDir, character);

  // ── Scene window: the messages around the focal that the moment stage reads
  // to reconstruct what's happening — a few before for buildup AND a few after
  // so an ongoing tableau (all participants, established positions) is captured,
  // not just the single focal beat. Older history → low-weight continuity. ───
  const after = opts.after ?? CONFIG.contextAfter;
  const recentStart = Math.max(0, focalPos - recentWindow + 1);
  const windowEnd = Math.min(visible.length, focalPos + 1 + Math.max(0, after));
  const recent = visible.slice(recentStart, windowEnd); // before + focal + lookahead
  const older = visible.slice(0, recentStart);
  const isLong = visible.length > Math.max(CONFIG.longThreshold, recentWindow);

  // The stored summary already stands in for messages with absolute index
  // < summarisedThrough; only the older tail BEYOND that boundary needs reading.
  const summarisedThrough = src.summarisedThrough || 0;
  const storedSummary = src.summary || "";
  const olderForContinuity = older.filter((m) => m._idx >= summarisedThrough);

  // Scene text drives world matching: the recent window carries active topics.
  const sceneText = recent.map((m) => m.content).join("\n");
  const worldEntries = selectWorldEntries(worldEntriesAll, sceneText);

  // ── Per-stage LLM output caps. These bound how much each call may WRITE, so
  // the moment and compose stages (which must retain every act, garment, and
  // posture) get the most room. Generous floors keep detail even when
  // PROMPTGEN_MAX_TOKENS is set low. ─────────────────────────────────────────
  const total = CONFIG.maxPromptTokens;
  const budget = {
    character: Math.max(Math.round(total * 0.12), 600),
    setting: Math.max(Math.round(total * 0.08), 400),
    moment: Math.max(Math.round(total * 0.3), 1600),
    continuity: Math.max(Math.round(total * 0.05), 300),
    compose: Math.max(Math.round(total * 0.3), 1400),
  };

  const artStyle = opts.style ?? CONFIG.artStyle;
  const noLlm = opts.noLlm || !CONFIG.apiKey;
  if (opts.noLlm) {
    console.error("ℹ --no-llm: visual stages use raw source, compose is concatenated.");
  } else if (!CONFIG.apiKey) {
    console.error(
      "⚠ No PROMPTGEN_API_KEY set — falling back to rough assembly (no LLM).\n" +
        "  Configure scripts/.env (see scripts/.env.example) to enable distillation."
    );
  }

  // ── Stages 2–5: extract visuals (run independently) ───────────────────────
  const [characterVisual, settingVisual, momentVisual, continuityVisual] =
    await Promise.all([
      stageCharacterVisual(character, budget.character, noLlm),
      stageSettingVisual(worldEntries, character.scenario, budget.setting, noLlm),
      stageMomentVisual(focal, recent, character.name, "User", budget.moment, noLlm),
      stageContinuityVisual(
        storedSummary,
        olderForContinuity,
        character.name,
        budget.continuity,
        noLlm
      ),
    ]);

  // ── Stage 6: compose the image prompt ─────────────────────────────────────
  // Pass the focal message verbatim so compose can recover any physical detail
  // or act the moment stage under-stated, rather than losing it to a 2nd pass.
  const parts = {
    characterVisual,
    settingVisual,
    momentVisual,
    continuityVisual,
    focalText: focal?.content || "",
  };
  const { positive, negative } = await composeImagePrompt(
    parts,
    character,
    artStyle,
    budget.compose,
    noLlm
  );

  const prompt = `POSITIVE PROMPT:\n${positive}\n\nNEGATIVE PROMPT:\n${negative}`;

  // ── Output ────────────────────────────────────────────────────────────────
  const report = {
    chat: { path: chatPath, title: src.title, format: src.format, characterName: src.characterName },
    reference: { line, focalRole: focal?.role ?? null, foundBy },
    character: { name: character.name, cardFound: character.found, path: character.path },
    counts: {
      totalMessages: allMessages.length,
      recentInMoment: recent.length,
      olderForContinuity: olderForContinuity.length,
      worldEntriesMatched: worldEntries.length,
      isLong,
    },
    budget,
    distillation: noLlm ? "rough assembly (no LLM)" : `${CONFIG.provider}:${CONFIG.model || defaultModel()}`,
  };

  if (opts.json) {
    console.log(JSON.stringify({ ...report, parts, positive, negative, prompt }, null, 2));
  } else {
    console.error("─".repeat(72));
    console.error(`chat:      ${src.title}  [${src.format}]`);
    console.error(`character: ${character.name}${character.found ? "" : " (card NOT found — using name)"}`);
    console.error(
      `moment:    message ${line}/${allMessages.length} (${focal?.role ?? "n/a"})` +
        `${foundBy ? ` via ${foundBy}` : ""}; ${recent.length} in moment, ` +
        `${olderForContinuity.length} older for continuity${isLong ? " [long]" : ""}`
    );
    console.error(`world:     ${worldEntries.length} entries matched`);
    console.error(`compose:   ${report.distillation}`);
    console.error("─".repeat(72));
    console.log(prompt);
  }

  if (opts.out) {
    await fs.writeFile(opts.out, prompt, "utf8");
    console.error(`\n✓ prompt written to ${opts.out}`);
  }
}

main().catch((err) => {
  console.error(`✗ ${err.stack || err.message || err}`);
  process.exit(1);
});
