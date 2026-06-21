import { promises as fs } from "fs";
import path from "path";
import { PERSONA_POSITION, PERSONA_ROLE, type PersonaPosition, type PersonaRole } from "./persona-types";
import { userDataDir, userDataPath } from "./user-paths";
import { defaultCatalogModelId } from "./billing/loob-catalog";

const settingsPath = (userId: string) => userDataPath(userId, "settings.json");
const ADMIN_SETTINGS_PATH = path.join(process.cwd(), "data", "admin-settings.json");

/**
 * The active LLM connection — provider, model, sampling, and the
 * SillyTavern-compatible connection fields. The API key itself is NOT stored
 * here; it lives server-side in SillyTavern's secrets store, keyed per source.
 */
export interface ConnectionSettings {
  /** ST `chat_completion_source` id (see lib/providers). */
  source: string;
  model: string;
  /**
   * DEPRECATED. The old per-connection managed trigger. Managed inference is now
   * driven by selecting the "loob" provider (source === "loob"), whose branded
   * model resolves in the admin catalog (lib/billing/loob-catalog). Retained only
   * so stored settings.json files with this field still parse; nothing reads it.
   */
  managed?: boolean;
  // Sampling parameters.
  temperature: number;
  maxTokens: number;
  topP: number;
  frequencyPenalty: number;
  presencePenalty: number;
  // OpenAI-compatible reverse proxy override.
  reverseProxy: string;
  proxyPassword: string;
  // Custom source (any OpenAI-compatible endpoint).
  customUrl: string;
  customIncludeHeaders: string;
  customIncludeBody: string;
  // Azure OpenAI.
  azureBaseUrl: string;
  azureDeploymentName: string;
  azureApiVersion: string;
  // Cloudflare Workers AI.
  workersAiAccountId: string;
}

/**
 * A named, saved snapshot of a connection — a provider+model+sampling bundle the
 * user can switch to in one tap. The API key is NOT part of the profile; it lives
 * per-provider in SillyTavern's secrets store, so switching to a profile reuses
 * whatever key is already saved for that profile's `source`.
 */
export interface ConnectionProfile {
  id: string;
  name: string;
  connection: ConnectionSettings;
}

/**
 * A (source, model) pair the user has switched to or pinned. Source + model are
 * stored together so the chat-header picker can switch BOTH atomically — the
 * model alone is ambiguous (the same id can live on more than one provider, and
 * a model never makes sense detached from its source).
 */
export interface ModelRef {
  source: string;
  model: string;
}

/** A recently-used connection, newest first. */
export interface RecentModel extends ModelRef {
  usedAt: number;
}

/** Newest-first cap for the recents list. */
const MAX_RECENT_MODELS = 8;

const sameModelRef = (a: ModelRef, b: ModelRef) => a.source === b.source && a.model === b.model;

/** Sanitise an untrusted ModelRef[]; drop anything missing source or model. */
function normalizeModelRefs(value: unknown): ModelRef[] {
  if (!Array.isArray(value)) return [];
  const out: ModelRef[] = [];
  for (const entry of value) {
    const source = typeof (entry as ModelRef)?.source === "string" ? (entry as ModelRef).source.trim() : "";
    const model = typeof (entry as ModelRef)?.model === "string" ? (entry as ModelRef).model.trim() : "";
    if (source && model && !out.some((o) => sameModelRef(o, { source, model }))) {
      out.push({ source, model });
    }
  }
  return out;
}

/** Sanitise + cap an untrusted RecentModel[], keeping newest-first order. */
function normalizeRecentModels(value: unknown): RecentModel[] {
  if (!Array.isArray(value)) return [];
  const out: RecentModel[] = [];
  for (const entry of value) {
    const source = typeof (entry as RecentModel)?.source === "string" ? (entry as RecentModel).source.trim() : "";
    const model = typeof (entry as RecentModel)?.model === "string" ? (entry as RecentModel).model.trim() : "";
    const usedAt = Number((entry as RecentModel)?.usedAt);
    if (source && model && !out.some((o) => sameModelRef(o, { source, model }))) {
      out.push({ source, model, usedAt: Number.isFinite(usedAt) ? usedAt : 0 });
    }
  }
  return out.sort((a, b) => b.usedAt - a.usedAt).slice(0, MAX_RECENT_MODELS);
}

/**
 * Fold a just-used connection into a recents list: dedupe, move to front, cap.
 * Returns a fresh array — callers persist it via writeSettings.
 */
export function withRecentModel(
  recents: RecentModel[],
  ref: ModelRef,
  usedAt: number
): RecentModel[] {
  const rest = recents.filter((r) => !sameModelRef(r, ref));
  return [{ source: ref.source, model: ref.model, usedAt }, ...rest].slice(0, MAX_RECENT_MODELS);
}

/** Toggle a favorite (source, model) pair on or off. Returns a fresh array. */
export function toggleFavoriteModel(
  favorites: ModelRef[],
  ref: ModelRef,
  pinned: boolean
): ModelRef[] {
  const rest = favorites.filter((f) => !sameModelRef(f, ref));
  return pinned ? [{ source: ref.source, model: ref.model }, ...rest] : rest;
}

export const DEFAULT_CONNECTION: ConnectionSettings = {
  source: process.env.ST_COMPLETION_SOURCE ?? "openrouter",
  model: process.env.ST_MODEL ?? "openai/gpt-4o-mini",
  temperature: Number(process.env.ST_TEMPERATURE ?? 0.9),
  // ST's chat-completion default is 300. Anything tiny (e.g. 64) cuts replies
  // off mid-sentence — the usual "left halfway" complaint.
  maxTokens: Number(process.env.ST_MAX_TOKENS ?? 300),
  topP: 1,
  frequencyPenalty: 0,
  presencePenalty: 0,
  reverseProxy: "",
  proxyPassword: "",
  customUrl: "",
  customIncludeHeaders: "",
  customIncludeBody: "",
  azureBaseUrl: "",
  azureDeploymentName: "",
  azureApiVersion: "",
  workersAiAccountId: "",
};

export interface AppSettings {
  /** Top of system prompt — character-agnostic instructions. */
  systemPrompt: string;
  /** Optional NSFW addendum (appended after system prompt). */
  nsfwPrompt: string;
  nsfwEnabled: boolean;
  /** Jailbreak — re-injected at the END of the conversation as a user-role nudge. */
  jailbreakPrompt: string;
  jailbreakEnabled: boolean;
  /**
   * Let a character card's own Main Prompt (`system_prompt`) and Post-History
   * Instructions override the global system prompt / jailbreak — SillyTavern's
   * `prefer_character_prompt` / `prefer_character_jailbreak` (both default on).
   * The card's `{{original}}` macro expands to the global text it replaced.
   */
  preferCardPrompts: boolean;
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
  /** Override the model used for summarisation (defaults to the chat model). */
  summaryModel: string;
  // === Reply cleanup (SillyTavern parity — see lib/response-cleaner). ========
  /** Trim a trailing incomplete sentence off finished replies. */
  trimIncompleteSentences: boolean;
  /** Collapse runs of blank lines into one. */
  collapseNewlines: boolean;
  /** Send `\n{{user}}:` etc. as stop strings so the model can't write the user's turn. */
  namesAsStopStrings: boolean;
  /** Extra stop strings, one per line (templating + {{char}}/{{user}} supported). */
  customStopStrings: string;
  /** Active LLM connection (provider, model, sampling). */
  connection: ConnectionSettings;
  /** Saved connections the user can switch between (the chat-header switcher). */
  connectionProfiles: ConnectionProfile[];
  /**
   * Which saved profile `connection` currently mirrors. "" = ad-hoc — the live
   * connection has been edited (e.g. a one-off model pick) and isn't tied to a
   * saved profile.
   */
  activeProfileId: string;
  /**
   * Recently-used (source, model) pairs, newest first — powers the "Recent"
   * section of the chat-header model picker so the common switch is one tap.
   * Maintained automatically as connections are switched (see withRecentModel).
   */
  recentModels: RecentModel[];
  /**
   * Models the user has pinned (starred) in the picker. Always surfaced at the
   * top regardless of provider, so a curated rotation never gets buried under a
   * large BYOK catalog.
   */
  favoriteModels: ModelRef[];
  // === Semantic memory (vector recall of earlier messages). ==================
  /** Embed older messages and recall the relevant ones each turn (RAG). */
  vectorMemoryEnabled: boolean;
  /** ST embedding source id (e.g. "transformers" = local, no API key). */
  vectorMemorySource: string;
  /** Optional embedding model override (blank = ST default for the source). */
  vectorMemoryModel: string;
  /** How many recent messages to concatenate as the recall query. */
  vectorQueryMessageCount: number;
  /** How many relevant memories to inject per turn. */
  vectorRetrieveTopK: number;
  /** Minimum similarity score (0–1) for a memory to be injected. */
  vectorScoreThreshold: number;
  /** Recent messages excluded from recall (already present verbatim). */
  vectorProtectRecent: number;
  /** Token cap on total injected world-info/lorebook content. 0 = unlimited. */
  worldInfoBudgetTokens: number;
  /**
   * Max tokens the assembled prompt may occupy (system + summary + history).
   * Acts as a hard ceiling so the request always fits the model's real context
   * window — the provider never silently truncates our system prompt from the
   * front. The generation budget (connection.maxTokens) is reserved on top.
   */
  maxContextTokens: number;
  /**
   * Global commission, in PERCENT, added on top of the provider's cost for
   * metered (managed) inference. Uniform for all users. 0 = effective price ==
   * OpenRouter exactly. Admin-only and instance-wide; it is the SINGLE place the
   * markup lives — every wallet quote reads it through lib/usage-pricing. Change
   * it here (no deploy) and every model's effective price moves with it.
   */
  commissionPercent: number;
   /**
   * Force MANAGED, metered inference instance-wide: every connection is flipped
   * onto the Loob catalog's DEFAULT branded model (loob's own credentials +
   * prepaid wallet), in readEffectiveSettings. No effect without a configured
   * catalog (data/loob-models.yaml) to bill against. Off = users keep their own
   * choice — BYOK, or the "Loob" provider if they pick it individually.
   */
  managedInferenceEnabled: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  systemPrompt:
    "You are a roleplay engine. Reply as {{char}} would, staying fully in character. Use *asterisks* for actions and reserved language for thoughts. Quote dialogue with \"double quotes\". Never break character, never describe yourself as an AI, never write {{user}}'s actions or lines for them.",
  nsfwPrompt: "",
  nsfwEnabled: false,
  jailbreakPrompt: "",
  jailbreakEnabled: false,
  preferCardPrompts: true,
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
  trimIncompleteSentences: true,
  collapseNewlines: false,
  namesAsStopStrings: true,
  customStopStrings: "",
  connection: DEFAULT_CONNECTION,
  connectionProfiles: [],
  activeProfileId: "",
  recentModels: [],
  favoriteModels: [],
  vectorMemoryEnabled: true,
  vectorMemorySource: process.env.ST_VECTOR_SOURCE ?? "transformers",
  vectorMemoryModel: "",
  vectorQueryMessageCount: 3,
  vectorRetrieveTopK: 4,
  vectorScoreThreshold: 0.3,
  vectorProtectRecent: 6,
  worldInfoBudgetTokens: 0,
  // 8k is a safe floor across virtually every hosted model. A reliable 8k that
  // always keeps system + summary + recent turns beats a nominal 32k that gets
  // front-truncated by the provider. Raise it if your model serves more.
  maxContextTokens: Number(process.env.ST_MAX_CONTEXT_TOKENS ?? 8192),
  commissionPercent: 0,
  managedInferenceEnabled: false,
};

/**
 * Instance-wide, admin-only settings. Two flavors of knob live here:
 *  - operator POLICY framing: the system/NSFW/jailbreak prompt texts, jailbreak
 *    enablement, and whether character cards may override them. Exposing these
 *    per-user would hand every user a UI to rewrite the operator's rules.
 *  - shared RESOURCE knobs: summary model routing, the embedding engine the ST
 *    server loads, and the per-request context budget (token cost ceiling).
 *
 * They are stored ONCE in data/admin-settings.json, editable only by admins,
 * and override every user's per-user values at read time (readEffectiveSettings)
 * — so a stale value in a user's settings.json is dead weight, never live.
 * nsfwEnabled deliberately stays per-user: opting in is the user's choice; the
 * text of the addendum is the operator's.
 */
export const ADMIN_SETTING_KEYS = [
  "systemPrompt",
  "nsfwPrompt",
  "jailbreakPrompt",
  "jailbreakEnabled",
  "preferCardPrompts",
  "summaryModel",
  "vectorMemorySource",
  "vectorMemoryModel",
  "maxContextTokens",
  "commissionPercent",
  "managedInferenceEnabled",
] as const;
export type AdminSettingKey = (typeof ADMIN_SETTING_KEYS)[number];
export type AdminSettings = Pick<AppSettings, AdminSettingKey>;

function pickAdminKeys(source: Partial<AppSettings>): Partial<AdminSettings> {
  const out: Partial<AdminSettings> = {};
  for (const key of ADMIN_SETTING_KEYS) {
    const value = source[key];
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

export const DEFAULT_ADMIN_SETTINGS: AdminSettings = pickAdminKeys(
  DEFAULT_SETTINGS
) as AdminSettings;

export async function readAdminSettings(): Promise<AdminSettings> {
  try {
    const raw = await fs.readFile(ADMIN_SETTINGS_PATH, "utf-8");
    const parsed = JSON.parse(raw) as Partial<AdminSettings>;
    return { ...DEFAULT_ADMIN_SETTINGS, ...pickAdminKeys(parsed) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...DEFAULT_ADMIN_SETTINGS };
    }
    throw err;
  }
}

export async function writeAdminSettings(
  partial: Partial<AppSettings>
): Promise<AdminSettings> {
  const next: AdminSettings = { ...(await readAdminSettings()), ...pickAdminKeys(partial) };
  next.maxContextTokens = Math.max(
    1024,
    Math.floor(next.maxContextTokens || DEFAULT_SETTINGS.maxContextTokens)
  );
  // Commission is a percentage: clamp to a sane, non-negative range. NaN/blank
  // falls back to 0 (effective price == provider exactly).
  next.commissionPercent = Math.min(
    1000,
    Math.max(0, Number(next.commissionPercent) || 0)
  );
  await fs.mkdir(path.dirname(ADMIN_SETTINGS_PATH), { recursive: true });
  const tmp = `${ADMIN_SETTINGS_PATH}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2), "utf-8");
  await fs.rename(tmp, ADMIN_SETTINGS_PATH);
  return next;
}

/**
 * What prompt assembly (and anything else acting on a user's behalf) must
 * read: the user's own settings with every admin-only key overridden by the
 * instance-wide values.
 */
export async function readEffectiveSettings(userId: string): Promise<AppSettings> {
  const [user, admin] = await Promise.all([readSettings(userId), readAdminSettings()]);
  const effective = { ...user, ...admin };
  // Instance-wide managed switch (the successor to the old `connection.managed`
  // auto-flip): when ON, force every non-Loob connection onto the Loob catalog's
  // DEFAULT branded model — read-time only, never persisted, so a user who later
  // picks a specific branded model (source already "loob") is left untouched.
  // Inert without a catalog to bill against (defaultCatalogModelId() is null), so
  // existing setups stay on BYOK until the operator authors data/loob-models.yaml.
  // Clone the connection so we never mutate a shared default object.
  if (effective.managedInferenceEnabled && effective.connection.source !== "loob") {
    const defaultId = await defaultCatalogModelId();
    if (defaultId) {
      effective.connection = { ...effective.connection, source: "loob", model: defaultId };
    }
  }
  return effective;
}

/**
 * Blank the admin-only string values before serialising settings for a
 * NON-admin client. Regular users never receive the operator's prompt texts or
 * model/engine choices — their UI doesn't render these fields at all.
 */
export function redactAdminFieldsForUser(s: AppSettings): AppSettings {
  return {
    ...s,
    systemPrompt: "",
    nsfwPrompt: "",
    jailbreakPrompt: "",
    summaryModel: "",
    vectorMemorySource: "",
    vectorMemoryModel: "",
  };
}

/**
 * Connection secrets the browser must never receive. The reverse-proxy password
 * is a bearer credential; it stays server-side and is treated as write-only
 * (the client can set a new one but never reads the stored value back).
 */
const SECRET_CONNECTION_FIELDS = ["proxyPassword"] as const;

export interface ClientSecretFlags {
  /** Whether a reverse-proxy password is stored (so the UI can show "saved"). */
  proxyPasswordSet: boolean;
}

/** A copy of settings safe to serialise to the browser — secrets blanked. */
export function redactSettingsForClient(s: AppSettings): AppSettings {
  const blankSecrets = (c: ConnectionSettings): ConnectionSettings => {
    const out = { ...c };
    for (const f of SECRET_CONNECTION_FIELDS) out[f] = "";
    return out;
  };
  return {
    ...s,
    connection: blankSecrets(s.connection),
    connectionProfiles: s.connectionProfiles.map((p) => ({
      ...p,
      connection: blankSecrets(p.connection),
    })),
  };
}

/** Booleans telling the client which write-only secrets are currently set. */
export function secretFlags(s: AppSettings): ClientSecretFlags {
  return { proxyPasswordSet: Boolean(s.connection.proxyPassword?.trim()) };
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

async function ensureDir(userId: string) {
  await fs.mkdir(userDataDir(userId), { recursive: true });
}

/** A human label for a connection when the user hasn't named it: "source · model". */
export function deriveProfileName(c: ConnectionSettings): string {
  const model = c.model?.trim() || "default";
  return c.source ? `${c.source} · ${model}` : model;
}

/**
 * Existing users have only `connection` and no `connectionProfiles`. On first
 * read, seed one profile mirroring their current connection so the chat-header
 * switcher always has at least the active connection to show — and so nothing
 * about their saved setup is lost.
 *
 * The seed id is a fixed sentinel, NOT a random uuid: seeding happens on every
 * read until the profiles are persisted, and a fresh id each time would make
 * the chat page's id disagree with the one /api/connection/active re-derives
 * (→ "unknown profile"). New profiles the user creates get real uuids.
 */
const SEED_PROFILE_ID = "default";

function withSeededProfiles(s: AppSettings): AppSettings {
  if (s.connectionProfiles.length > 0) return s;
  const seed: ConnectionProfile = {
    id: SEED_PROFILE_ID,
    name: deriveProfileName(s.connection),
    connection: { ...s.connection },
  };
  return { ...s, connectionProfiles: [seed], activeProfileId: seed.id };
}

export async function readSettings(userId: string): Promise<AppSettings> {
  try {
    const raw = await fs.readFile(settingsPath(userId), "utf-8");
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return withSeededProfiles({
      ...DEFAULT_SETTINGS,
      ...parsed,
      connection: { ...DEFAULT_CONNECTION, ...(parsed.connection ?? {}) },
      connectionProfiles: parsed.connectionProfiles ?? [],
      activeProfileId: parsed.activeProfileId ?? "",
      recentModels: normalizeRecentModels(parsed.recentModels),
      favoriteModels: normalizeModelRefs(parsed.favoriteModels),
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT")
      return withSeededProfiles({ ...DEFAULT_SETTINGS });
    throw err;
  }
}

export async function writeSettings(
  userId: string,
  partial: Partial<AppSettings>
): Promise<AppSettings> {
  const current = await readSettings(userId);
  const next: AppSettings = {
    ...current,
    ...partial,
    connection: { ...current.connection, ...(partial.connection ?? {}) },
  };
  // Write-only secrets: a blank/omitted incoming value means "keep the stored
  // one". This lets the redacted client round-trip settings without wiping the
  // saved reverse-proxy password it was never allowed to see.
  for (const f of SECRET_CONNECTION_FIELDS) {
    const incoming = partial.connection?.[f];
    if (incoming === undefined || incoming === "") {
      next.connection[f] = current.connection[f];
    }
  }
  // A proxy password is only meaningful alongside a reverse-proxy URL. Once
  // the URL is removed, drop the stored credential too — the write-only
  // "blank means keep" rule above would otherwise retain it forever.
  if (!next.connection.reverseProxy.trim()) next.connection.proxyPassword = "";
  // Saved connection profiles carry the same write-only secret. The redacted
  // client never sees a profile's proxy password, so a blank incoming value
  // means "keep the stored one" — matched by profile id. New profiles (no id
  // match) keep whatever they came with (normally blank).
  if (partial.connectionProfiles) {
    const prior = new Map(current.connectionProfiles.map((p) => [p.id, p]));
    next.connectionProfiles = next.connectionProfiles.map((p) => {
      const conn = { ...p.connection };
      const incoming = conn.proxyPassword;
      if (incoming === undefined || incoming === "") {
        conn.proxyPassword = prior.get(p.id)?.connection.proxyPassword ?? "";
      }
      if (!conn.reverseProxy?.trim()) conn.proxyPassword = "";
      return { ...p, connection: conn };
    });
  }
  // Defensive bounds.
  next.connection.temperature = clamp(next.connection.temperature, 0, 2, 0.9);
  next.connection.topP = clamp(next.connection.topP, 0, 1, 1);
  next.connection.frequencyPenalty = clamp(next.connection.frequencyPenalty, -2, 2, 0);
  next.connection.presencePenalty = clamp(next.connection.presencePenalty, -2, 2, 0);
  next.connection.maxTokens = Math.max(1, Math.floor(next.connection.maxTokens || 1));
  next.maxContextTokens = Math.max(1024, Math.floor(next.maxContextTokens || DEFAULT_SETTINGS.maxContextTokens));
  next.vectorQueryMessageCount = Math.max(1, Math.floor(next.vectorQueryMessageCount || 3));
  next.vectorRetrieveTopK = Math.max(0, Math.floor(next.vectorRetrieveTopK ?? 4));
  next.vectorScoreThreshold = clamp(next.vectorScoreThreshold, 0, 1, 0.3);
  next.vectorProtectRecent = Math.max(0, Math.floor(next.vectorProtectRecent ?? 6));
  next.worldInfoBudgetTokens = Math.max(0, Math.floor(next.worldInfoBudgetTokens ?? 0));
  next.summaryThreshold = Math.max(4, Math.floor(next.summaryThreshold || 0));
  next.summaryKeepRecent = Math.max(2, Math.min(next.summaryThreshold - 2, Math.floor(next.summaryKeepRecent || 0)));
  next.authorsNoteDepth = Math.max(0, Math.floor(next.authorsNoteDepth || 0));
  await ensureDir(userId);
  const target = settingsPath(userId);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2), "utf-8");
  await fs.rename(tmp, target);
  return next;
}
