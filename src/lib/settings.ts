import { promises as fs } from "fs";
import path from "path";
import { PERSONA_POSITION, PERSONA_ROLE, type PersonaPosition, type PersonaRole } from "./persona-types";

const DATA_DIR = path.join(process.cwd(), "data");
const SETTINGS_PATH = path.join(DATA_DIR, "settings.json");

export interface AppSettings {
  /** Top of system prompt — character-agnostic instructions. */
  systemPrompt: string;
  /** Optional NSFW addendum (appended after system prompt). */
  nsfwPrompt: string;
  nsfwEnabled: boolean;
  /** Jailbreak — re-injected at the END of the conversation as a user-role nudge. */
  jailbreakPrompt: string;
  jailbreakEnabled: boolean;
  /** Author's note — extra steering. */
  authorsNote: string;
  authorsNotePosition: PersonaPosition;
  authorsNoteDepth: number;
  authorsNoteRole: PersonaRole;
  /** Summarisation. */
  summaryEnabled: boolean;
  /** Trigger summarisation when chat has more than this many raw messages. */
  summaryThreshold: number;
  /** Keep this many most-recent messages raw; everything before is folded into the summary. */
  summaryKeepRecent: number;
  /** Custom instructions for the summariser. */
  summaryPrompt: string;
  /** Override the model used for summarisation (defaults to env ST_MODEL). */
  summaryModel: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  systemPrompt:
    "You are a roleplay engine. Reply as {{char}} would, staying fully in character. Use *asterisks* for actions and reserved language for thoughts. Quote dialogue with \"double quotes\". Never break character, never describe yourself as an AI, never write {{user}}'s actions or lines for them.",
  nsfwPrompt: "",
  nsfwEnabled: false,
  jailbreakPrompt: "",
  jailbreakEnabled: false,
  authorsNote: "",
  authorsNotePosition: PERSONA_POSITION.AT_DEPTH,
  authorsNoteDepth: 4,
  authorsNoteRole: PERSONA_ROLE.SYSTEM,
  summaryEnabled: true,
  summaryThreshold: 20,
  summaryKeepRecent: 10,
  summaryPrompt:
    "Summarise the roleplay so far in 4–8 bullet points. Preserve: key facts about {{char}} and {{user}}, the current scene/location, unresolved threads, emotional state, and any commitments made. Write in third person, present tense, no chit-chat.",
  summaryModel: "",
};

async function ensureDir() {
  await fs.mkdir(DATA_DIR, { recursive: true });
}

export async function readSettings(): Promise<AppSettings> {
  try {
    const raw = await fs.readFile(SETTINGS_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_SETTINGS };
    throw err;
  }
}

export async function writeSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
  const current = await readSettings();
  const next: AppSettings = { ...current, ...partial };
  // Defensive bounds.
  next.summaryThreshold = Math.max(4, Math.floor(next.summaryThreshold || 0));
  next.summaryKeepRecent = Math.max(2, Math.min(next.summaryThreshold - 2, Math.floor(next.summaryKeepRecent || 0)));
  next.authorsNoteDepth = Math.max(0, Math.floor(next.authorsNoteDepth || 0));
  await ensureDir();
  const tmp = `${SETTINGS_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2), "utf-8");
  await fs.rename(tmp, SETTINGS_PATH);
  return next;
}
