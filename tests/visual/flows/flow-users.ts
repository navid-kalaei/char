// Shared setup for the flow specs' throwaway users (scripts/lib/visual-flow.ts
// creates, funds and deletes them): signing a page in as one, and the
// character + chat a room state needs, made through the real routes.

import type { Page } from "@playwright/test";
import sharp from "sharp";

import { characterChatsApi, CHARACTERS_API } from "../../../src/lib/api-urls.ts";
import { PRIVACY_PASSPHRASE_PATH, PRIVACY_SETTINGS_PATH, chatUrl } from "../../../src/lib/app-urls.ts";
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
const ART_VARIANT: Record<string, number> = { chatzero: 0, chatfund: 1, panfund: 2, studzero: 3, studfund: 4, commfund: 5, privchat: 6, privsec: 7, privlock: 8, privcross: 9, privpass: 10 };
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
 *  "new" reuses an untouched draft chat rather than opening a second one.
 *  NORMAL chats only: a private chat needs a browser-wrapped key, so it is made
 *  through the real UI (`newPrivateChatInBrowser`). */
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

/** The one fixed, strong passphrase every flow user enrols with. */
export const FLOW_PASSPHRASE = "visual flow passphrase 2026";

/**
 * Enrol IN THE BROWSER through the real setup page, as a user does: type the
 * passphrase twice, tick "I saved this", Continue. Once per flow user. Afterwards
 * the session is unlocked and the page is the Privacy tab. The recovery key on
 * step 2 is random; it carries data-visual="volatile", so a shot there masks it.
 * `beforeKey` runs while step 2 is on screen (for a masked shot).
 */
export async function enrolInBrowser(page: Page, opts: { beforeKey?: () => Promise<void> } = {}): Promise<void> {
  await page.goto(PRIVACY_PASSPHRASE_PATH);
  await page.getByLabel("Passphrase", { exact: true }).fill(FLOW_PASSPHRASE);
  await page.getByLabel("Confirm passphrase", { exact: true }).fill(FLOW_PASSPHRASE);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("recovery-key").waitFor();
  await opts.beforeKey?.();
  await page.getByLabel("I saved this. Char cannot recover it.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(`**${PRIVACY_SETTINGS_PATH}`);
}

/**
 * A private chat through the real control: open an existing normal chat with
 * the character, then history menu -> "New private chat". Needs an UNLOCKED
 * session (call `enrolInBrowser` first). Returns the new chat's ref.
 */
export async function newPrivateChatInBrowser(
  page: Page,
  characterRef: string,
  existingChatRef: string,
): Promise<string> {
  await page.goto(chatUrl(characterRef, existingChatRef));
  await page.getByTestId("history-dropdown-trigger").filter({ visible: true }).click();
  await page.getByTestId("history-new-private-chat").click();
  await page.waitForURL((url) => {
    const parts = url.pathname.split("/");
    return parts[1] === "chats" && parts.length === 4 && parts[3] !== existingChatRef;
  });
  const ref = new URL(page.url()).pathname.split("/")[3];
  if (!ref) throw new Error("flow: new private chat landed on no ref");
  return decodeURIComponent(ref);
}
