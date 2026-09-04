import { readDoc, mutateDoc } from "@/lib/db/doc-store";
import { parseOrDefault } from "@/lib/validation";
import { defaultCatalogModel, defaultCatalogModelId } from "@/lib/billing/char-catalog";
import { hasAnySecret } from "@/lib/connection/secrets";
import { seedManagedSampling } from "@/lib/inference/sampling";
import { isManagedSource, MANAGED_SOURCE } from "@/lib/connection/providers";
import { DEFAULT_REPLY_TOKENS, REPLY_TOKENS_CEILING } from "@/lib/prompts/context-budget";
import {
  AppSettingsSchema,
  DEFAULT_CONNECTION,
  DEFAULT_SETTINGS,
  MAX_RECENT_MODELS,
  ROUTING_FIELDS,
  sameModelRef,
  type AppSettings,
  type ConnectionSettings,
  type ConnectionProfile,
  type ModelRef,
  type RecentModel,
} from "@/lib/settings/settings-schema";

// Schema-derived types + defaults are the single source of truth — re-exported
// here so existing `import { … } from "@/lib/settings/settings"` call sites are unchanged.
export {
  DEFAULT_CONNECTION,
  ROUTING_FIELDS,
  type AppSettings,
  type ConnectionSettings,
  type ConnectionProfile,
  type ModelRef,
  type RecentModel,
};

// Postgres doc tables: per-user settings + the admin-settings singleton.
const USER_SETTINGS_TABLE = "user_settings";
const APP_SETTINGS_TABLE = "app_settings";
const APP_SETTINGS_KEY = "global";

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
  "maxContextTokens",
  "commissionPercent",
  "managedInferenceEnabled",
  // Memory-extraction operator knobs (Phase 4): the shared-pass rollout gate and
  // the per-chat failure breaker are instance-wide cost/behaviour decisions, not
  // user preferences — an admin default that overrides every user at read time.
  "memoryCombinedPass",
  "extractionFailureBreaker",
  // Public 18+ platform copy (consent modal / footer / exit page). Instance-wide
  // and admin-EDITED, but user-VISIBLE — deliberately absent from
  // redactAdminFieldsForUser (it blanks operator prompt texts, not public copy).
  "helplineText",
  "helplineUrl",
  "safeExitUrl",
] as const;
type AdminSettingKey = (typeof ADMIN_SETTING_KEYS)[number];
export type AdminSettings = Pick<AppSettings, AdminSettingKey>;

// The app_settings doc holds ONLY the admin keys — validate it with a picked
// subset of the full schema (zod strips any stray non-admin keys, fills defaults).
// Derived from ADMIN_SETTING_KEYS so a new admin knob can't be added to the list
// but silently dropped by the schema (it would stop persisting).
const AdminSettingsSchema = AppSettingsSchema.pick(
  Object.fromEntries(ADMIN_SETTING_KEYS.map((k) => [k, true])) as { [K in AdminSettingKey]: true }
);

function pickAdminKeys(source: Partial<AppSettings>): Partial<AdminSettings> {
  const out: Partial<AdminSettings> = {};
  for (const key of ADMIN_SETTING_KEYS) {
    const value = source[key];
    if (value !== undefined) (out as Record<string, unknown>)[key] = value;
  }
  return out;
}

const DEFAULT_ADMIN_SETTINGS: AdminSettings = pickAdminKeys(
  DEFAULT_SETTINGS
) as AdminSettings;

export async function readAdminSettings(): Promise<AdminSettings> {
  const parsed = await readDoc(APP_SETTINGS_TABLE, APP_SETTINGS_KEY, AdminSettingsSchema);
  return { ...DEFAULT_ADMIN_SETTINGS, ...(parsed ?? {}) };
}

export async function writeAdminSettings(
  partial: Partial<AppSettings>
): Promise<AdminSettings> {
  // Atomic read-merge-write so two admins (or two tabs) saving instance
  // settings can't clobber each other's keys.
  return mutateDoc<AdminSettings>(APP_SETTINGS_TABLE, APP_SETTINGS_KEY, (cur) => {
    const next: AdminSettings = {
      ...DEFAULT_ADMIN_SETTINGS,
      ...pickAdminKeys(cur ?? {}),
      ...pickAdminKeys(partial),
    };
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
    // Breaker: a positive integer in [1,20]; blank/NaN falls back to the default.
    next.extractionFailureBreaker = Math.min(
      20,
      Math.max(1, Math.floor(Number(next.extractionFailureBreaker) || DEFAULT_SETTINGS.extractionFailureBreaker))
    );
    return next;
  }, AdminSettingsSchema); // validates the admin subset before persisting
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
  // auto-flip): when ON, force every non-Char connection onto the Char catalog's
  // DEFAULT branded model — read-time only, never persisted, so a user who later
  // picks a specific branded model (source already "char") is left untouched.
  // Inert without a catalog to bill against (defaultCatalogModelId() is null), so
  // existing setups stay on BYOK until the operator authors data/char-models.yaml.
  // Clone the connection so we never mutate a shared default object.
  if (effective.managedInferenceEnabled && !isManagedSource(effective.connection.source)) {
    const defaultId = await defaultCatalogModelId();
    if (defaultId) {
      effective.connection = { ...effective.connection, source: MANAGED_SOURCE, model: defaultId };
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

/** A human label for a connection when the user hasn't named it: "source · model". */
function deriveProfileName(c: ConnectionSettings): string {
  const model = c.model?.trim() || "default";
  return c.source ? `${c.source} · ${model}` : model;
}

const SEED_PROFILE_ID = "default";

/** Build the fixed-sentinel mirror profile for a connection (see seedProfilesForRead). */
function mirrorProfile(connection: ConnectionSettings): ConnectionProfile {
  return { id: SEED_PROFILE_ID, name: deriveProfileName(connection), connection: { ...connection } };
}

/**
 * Is this connection still the untouched factory default? A brand-new user who
 * has configured nothing has source/model equal to the schema defaults and no
 * routing overrides. An existing user is distinguished by a deliberately-picked
 * source/model or saved routing — API keys live in the secrets store, NOT here,
 * so a configured BYOK user is detected by those, never by a stored key.
 */
function isUnconfiguredConnection(c: ConnectionSettings): boolean {
  return (
    c.source === DEFAULT_CONNECTION.source &&
    c.model === DEFAULT_CONNECTION.model &&
    !c.reverseProxy.trim() &&
    !c.customUrl.trim() &&
    !c.azureBaseUrl.trim()
  );
}

/** defaultCatalogModel() that never throws — a malformed catalog must not break
 *  every settings read; on any failure treat it as "no managed catalog". */
async function safeDefaultCatalogModel(): Promise<Awaited<ReturnType<typeof defaultCatalogModel>>> {
  try {
    return await defaultCatalogModel();
  } catch {
    return null;
  }
}

/**
 * Give the chat-header switcher a sensible profile to show — WITHOUT fabricating a
 * dead placeholder. When the user has no saved profiles yet:
 *
 *  1. Brand-new user (untouched default connection AND no saved provider key)
 *     AND a managed Char catalog exists → steer them onto our managed default
 *     model (source "char"), labelled with the model's branded catalog name (e.g.
 *     "Char Prime"). They can chat on managed inference immediately, and the
 *     picker never surfaces a BYOK provider (e.g. OpenRouter) they have no key for.
 *  2. Brand-new user AND no managed catalog → seed NOTHING. The picker shows its
 *     "bring your own key" empty state instead of a hollow OpenRouter profile
 *     that looks ready but can't actually send a message.
 *  3. A configured connection (deliberate source/model, saved routing, OR any
 *     saved provider key) → mirror the current connection into a profile so
 *     nothing about their setup is lost and we never silently re-route a BYOK
 *     user onto managed billing.
 *
 * The seed id is a fixed sentinel, not a uuid: seeding is recomputed on every
 * read (writeSettings never persists it), and a fresh id each time would make the
 * chat page's id disagree with the one /api/connection/active re-derives.
 */
async function seedProfilesForRead(userId: string, s: AppSettings): Promise<AppSettings> {
  if (s.connectionProfiles.length > 0) return s;
  // Only a user with the factory-default connection AND no saved key anywhere is
  // a true first-run user we may steer; anyone else gets their connection mirrored.
  if (isUnconfiguredConnection(s.connection) && !(await hasAnySecret(userId))) {
    const managed = await safeDefaultCatalogModel();
    if (!managed) return s; // case 2 — nothing managed to offer, no phantom seed
    // Seed the model's tuned default sampling into the connection (temp/topP),
    // so a brand-new managed user runs at the model's intended defaults until
    // they (or a character) override it.
    const seededSampling = seedManagedSampling(s.connection, managed.defaultSampling, DEFAULT_CONNECTION);
    const connection: ConnectionSettings = {
      ...s.connection,
      ...seededSampling,
      source: MANAGED_SOURCE,
      model: managed.id,
    };
    // Label the seed with the model's BRANDED catalog name (e.g. "Char Prime"),
    // not the mechanical "char · <id>" deriveProfileName would produce.
    const seed: ConnectionProfile = { id: SEED_PROFILE_ID, name: managed.name, connection };
    return { ...s, connection, connectionProfiles: [seed], activeProfileId: seed.id };
  }
  const seed = mirrorProfile(s.connection); // case 3
  return { ...s, connectionProfiles: [seed], activeProfileId: seed.id };
}

/**
 * Turn a raw stored value (or null) into a complete, clean AppSettings.
 * AppSettingsSchema fills missing fields with defaults and sanitises the
 * recents/favorites arrays (z.preprocess); a wholly-unparseable value falls back
 * to DEFAULT_SETTINGS. Profile seeding is deliberately NOT done here — it is a
 * read-time presentation concern (seedProfilesForRead) and must never be
 * persisted by writeSettings.
 */
function parseSettings(parsed: unknown): AppSettings {
  return parseOrDefault(AppSettingsSchema, parsed ?? {}, { ...DEFAULT_SETTINGS }, "user_settings");
}

export async function readSettings(userId: string): Promise<AppSettings> {
  return seedProfilesForRead(userId, parseSettings(await readDoc(USER_SETTINGS_TABLE, userId)));
}

/**
 * What writeSettings actually accepts. `connection` is merged field-by-field
 * below (`{...current.connection, ...partial.connection}`), so a caller may send
 * just the fields it is changing — but the old `Partial<AppSettings>` said
 * `connection?: ConnectionSettings`, i.e. all-or-nothing. Derived from
 * AppSettings so it can't drift from the merge it describes.
 */
export type SettingsPatch = Partial<Omit<AppSettings, "connection">> & {
  connection?: Partial<ConnectionSettings>;
};

export async function writeSettings(
  userId: string,
  partial: SettingsPatch
): Promise<AppSettings> {
  // Atomic read-merge-write: the advisory lock in mutateDoc serializes
  // concurrent writers (a settings save racing a recents/favorites update from
  // a model switch) so neither silently clobbers the other's partial.
  const saved = await mutateDoc<AppSettings>(USER_SETTINGS_TABLE, userId, (cur) => {
    const current = parseSettings(cur);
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
  // 0 is a real value here ("model max") — clamp to [0, ceiling], never coerce it up.
  next.connection.maxTokens = Number.isFinite(next.connection.maxTokens)
    ? clamp(Math.floor(next.connection.maxTokens), 0, REPLY_TOKENS_CEILING, DEFAULT_REPLY_TOKENS)
    : DEFAULT_REPLY_TOKENS;
  next.maxContextTokens = Math.max(1024, Math.floor(next.maxContextTokens || DEFAULT_SETTINGS.maxContextTokens));
  next.vectorQueryMessageCount = Math.max(1, Math.floor(next.vectorQueryMessageCount || 3));
  next.vectorRetrieveTopK = Math.max(0, Math.floor(next.vectorRetrieveTopK ?? 4));
  next.vectorScoreThreshold = clamp(next.vectorScoreThreshold, 0, 1, 0.3);
  next.vectorProtectRecent = Math.max(0, Math.floor(next.vectorProtectRecent ?? 6));
  next.worldInfoBudgetTokens = Math.max(0, Math.floor(next.worldInfoBudgetTokens ?? 0));
  next.summaryThreshold = Math.max(4, Math.floor(next.summaryThreshold || 0));
  next.summaryKeepRecent = Math.max(2, Math.min(next.summaryThreshold - 2, Math.floor(next.summaryKeepRecent || 0)));
  // 1 = per-turn (default); cap so a typo can't starve extraction. 200 ≈ never.
  next.memoryExtractionEveryNTurns = Math.max(1, Math.min(200, Math.floor(next.memoryExtractionEveryNTurns || 1)));
    next.authorsNoteDepth = Math.max(0, Math.floor(next.authorsNoteDepth || 0));
    return next;
  }, AppSettingsSchema); // validates the result before persisting (throws on malformed)
  // Seed the RETURNED value (never the persisted doc) so callers rendering the
  // result still see at least the mirror/managed profile — same shape as a read.
  return seedProfilesForRead(userId, saved);
}
