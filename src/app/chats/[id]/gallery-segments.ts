// The chat gallery's non-private segment, single-sourced (fragility rule 3):
// the header door's badge needs its size WITHOUT mounting the (lazily loaded)
// panel, so both sides derive it from here instead of the door hardcoding a
// "+1" that silently lies the day the character ships more than one image.

/** The "Card art" segment — today exactly the one card image a character ships
 *  with (frame 10's character_image plumbing hasn't shipped), or none for a
 *  character created without an avatar (VT-120). */
export function cardArtImages(cardArt: string | null): { src: string }[] {
  return cardArt ? [{ src: cardArt }] : [];
}
