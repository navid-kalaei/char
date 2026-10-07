import type { ConnectionSettings } from "@/lib/settings/settings-schema";
import { assertByokUrl } from "@/lib/ssrf";

/**
 * The connection fields a USER can point at an arbitrary host. Each one is a
 * server-side fetch target (the /models probe, the chat completion), i.e. an
 * SSRF surface — so each is vetted on save (PUT /api/settings, the connection
 * test) AND again at the inference seam before every BYOK call. ONE list.
 */
export const BYOK_URL_FIELDS = ["reverseProxy", "customUrl", "azureBaseUrl"] as const satisfies readonly (keyof ConnectionSettings)[];
export type ByokUrlField = (typeof BYOK_URL_FIELDS)[number];

/** The first BYOK URL field that fails the SSRF check, or null when every one is blank or public. */
export async function rejectedByokUrl(
  c: Partial<Pick<ConnectionSettings, ByokUrlField>>,
): Promise<{ field: ByokUrlField; error: string } | null> {
  for (const field of BYOK_URL_FIELDS) {
    const raw = c[field]?.trim();
    if (!raw) continue;
    const checked = await assertByokUrl(raw);
    if ("error" in checked) return { field, error: checked.error };
  }
  return null;
}
