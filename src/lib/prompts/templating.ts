/**
 * Substitute the SillyTavern-style macros `{{char}}` and `{{user}}` in a
 * string. Safe to call on undefined/empty input.
 */
export function applyTemplating(
  text: string | null | undefined,
  charName: string,
  userName: string
): string {
  if (!text) return "";
  return text.replaceAll("{{char}}", charName).replaceAll("{{user}}", userName);
}
