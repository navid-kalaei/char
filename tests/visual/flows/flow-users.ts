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

/** A character owned by the flow user; returns its ref. It carries a portrait
 *  (a flat-colour card-art PNG, same bytes every run): without one the room's
 *  portrait is a 404 and a broken image (VT-120), not the state a flow is for. */
export async function createCharacter(u: FlowUser, alternateGreetings: string[] = []): Promise<string> {
  const art = await sharp({ create: { width: 832, height: 1216, channels: 3, background: "#5d7f8f" } })
    .png()
    .toBuffer();
  const form = new FormData();
  form.set("avatar", new File([new Uint8Array(art)], "avatar.png", { type: "image/png" }));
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
export async function newChat(u: FlowUser, characterRef: string): Promise<string> {
  const res = await ok(
    await u.fetch(characterChatsApi(characterRef), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "new" }),
    }),
    "new chat",
  );
  const body = (await res.json()) as { chat?: { id?: unknown } };
  if (typeof body.chat?.id !== "string") throw new Error("flow: new chat returned no id");
  return body.chat.id;
}
