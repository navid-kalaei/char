import { st } from "./st";

export interface Character {
  id: string;
  avatarFile: string;
  name: string;
  description: string;
  shortDescription: string;
  personality?: string;
  scenario?: string;
  firstMessage?: string;
  messageExample?: string;
  avatarPath: string;
}

interface StCharacterEntry {
  name: string;
  avatar: string;
  description?: string;
  personality?: string;
  first_mes?: string;
  scenario?: string;
  mes_example?: string;
  data?: {
    description?: string;
    personality?: string;
    first_mes?: string;
    scenario?: string;
    mes_example?: string;
  };
}

function shorten(text: string, n = 180): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  if (flat.length <= n) return flat;
  return flat.slice(0, n - 1).trimEnd() + "…";
}

function idFromAvatar(avatar: string): string {
  return avatar.replace(/\.png$/i, "");
}

function toCharacter(entry: StCharacterEntry): Character {
  const d = entry.data ?? {};
  const description = d.description ?? entry.description ?? "";
  const id = idFromAvatar(entry.avatar);
  return {
    id,
    avatarFile: entry.avatar,
    name: entry.name,
    description,
    shortDescription: shorten(description) || "No description provided.",
    personality: d.personality ?? entry.personality,
    scenario: d.scenario ?? entry.scenario,
    firstMessage: d.first_mes ?? entry.first_mes,
    messageExample: d.mes_example ?? entry.mes_example,
    avatarPath: `/api/avatar/${encodeURIComponent(id)}`,
  };
}

export async function listCharacters(): Promise<Character[]> {
  const entries = await st.postJson<StCharacterEntry[]>("/api/characters/all", {});
  return entries
    .filter((c) => c?.avatar && c?.name)
    .map(toCharacter)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getCharacter(id: string): Promise<Character | null> {
  const avatarFile = `${id}.png`;
  try {
    const entry = await st.postJson<StCharacterEntry>("/api/characters/get", {
      avatar_url: avatarFile,
    });
    if (!entry?.name) return null;
    return toCharacter(entry);
  } catch {
    return null;
  }
}

export async function fetchAvatarFromSt(id: string): Promise<Response | null> {
  if (id.includes("/") || id.includes("\\") || id.includes("..")) return null;
  const res = await st.getRaw(`/characters/${encodeURIComponent(`${id}.png`)}`);
  if (!res.ok) return null;
  return res;
}
