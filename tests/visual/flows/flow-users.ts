// Shared setup for the flow specs' throwaway users (scripts/lib/visual-flow.ts
// creates, funds and deletes them): signing a page in as one, and the
// character + chat a room state needs, made through the real routes.

import type { Page } from "@playwright/test";
import sharp from "sharp";

import { characterChatsApi, CHARACTERS_API } from "../../../src/lib/api-urls.ts";
import type { FlowUser } from "../../../scripts/lib/visual-flow.ts";

/** The page's context signs in as `u` (plus the consent cookie every visual
 *  context carries, D8). */
export async function signInAs(page: Page, u: FlowUser): Promise<void> {
  const cookies = u
    .cookieHeader()
    .split("; ")
    .filter(Boolean)
    .map((c) => {
      const i = c.indexOf("=");
      return { name: c.slice(0, i), value: c.slice(i + 1), domain: "localhost", path: "/" };
    });
  await page.context().addCookies([...cookies, { name: "char_consent", value: "1", domain: "localhost", path: "/" }]);
}

export async function ok(res: Response, what: string): Promise<Response> {
  if (!res.ok) throw new Error(`flow: ${what} failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res;
}

/** The card art's colour, DISTINCT per flow user (9a). Cards and avatars are
 *  content-addressed and shared (no user_id), and `deleteFlowUser` drops the
 *  ones nothing references — so two flow users with identical bytes, running
 *  at different viewports in parallel workers, raced: one's teardown could
 *  delete the avatar or the card between the other's three inserts (avatar,
 *  card, lineage — no transaction). The tag is folded into two channels,
 *  at most 5/255 each: invisible, and constant per viewport, so a baseline is
 *  as stable as before. A new flow's prefix registers here, or this throws. */
const ART_VARIANT: Record<string, number> = { chatzero: 0, chatfund: 1, panfund: 2, studzero: 3, studfund: 4, commfund: 5, privchat: 6 };
function artColour(tag: string): { r: number; g: number; b: number } {
  const m = /^([a-z]+)(\d)$/.exec(tag);
  const variant = m ? ART_VARIANT[m[1] ?? ""] : undefined;
  if (!m || variant === undefined) throw new Error(`flow: tag "${tag}" has no ART_VARIANT entry (flow-users.ts)`);
  return { r: 0x5d, g: 0x7f + variant, b: 0x8f + Number(m[2]) };
}

/** A character owned by the flow user; returns its ref. It carries a portrait
 *  (a flat-colour card-art PNG, the same bytes every run for one tag): without
 *  one the room's portrait is a 404 and a broken image (VT-120), not the state
 *  a flow is for. */
export async function createCharacter(
  u: FlowUser,
  alternateGreetings: string[] = [],
  { avatar = true }: { avatar?: boolean } = {},
): Promise<string> {
  const form = new FormData();
  // `avatar: false` is a card created with no portrait at all (VT-120) — the
  // API accepts one, and the room must show a placeholder, not a broken image.
  if (avatar) {
    const art = await sharp({ create: { width: 832, height: 1216, channels: 3, background: artColour(u.tag) } })
      .png()
      .toBuffer();
    form.set("avatar", new File([new Uint8Array(art)], "avatar.png", { type: "image/png" }));
  }
  form.set(
    "payload",
    JSON.stringify({
      name: "Ines Calder of the Salt Road",
      description: "A tide-surveyor who keeps the only honest chart of a coast that keeps moving.",
      firstMessage:
        "*Ines looks up from a chart weighted flat with river stones.* You're late, and the tide isn't. Sit — tell me which part of the coast you came to argue about.",
      alternateGreetings,
    }),
  );
  const res = await ok(await u.fetch(CHARACTERS_API, { method: "POST", body: form }), "create character");
  const body = (await res.json()) as { ref?: unknown };
  if (typeof body.ref !== "string") throw new Error("flow: create character returned no ref");
  return body.ref;
}

/** A fresh chat (greeting seeded, alternates included); returns its ref.
 *  "new" reuses an untouched draft chat rather than opening a second one. */
export async function newChat(
  u: FlowUser,
  characterRef: string,
  { private: isPrivate = false }: { private?: boolean } = {},
): Promise<string> {
  const res = await ok(
    await u.fetch(characterChatsApi(characterRef), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(isPrivate ? { action: "new", private: true } : { action: "new" }),
    }),
    // A 403 here is the launch switch: the visual server must boot with
    // CHAR_PRIVATE_CHATS=on (scripts/lib/visual-server.ts).
    isPrivate ? "new private chat (visual server needs CHAR_PRIVATE_CHATS=on)" : "new chat",
  );
  const body = (await res.json()) as { chat?: { id?: unknown } };
  if (typeof body.chat?.id !== "string") throw new Error("flow: new chat returned no id");
  return body.chat.id;
}
