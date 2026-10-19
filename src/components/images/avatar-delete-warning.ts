// The ONE warning every generated-image delete confirm adds when an image is a
// character's current portrait. A §10.3 portrait is a COPY, so it keeps
// rendering after the delete — but the delete drops the `generated_image` row
// the §10.2 publish gate looks the hash up in, so that character can no longer
// be published with that portrait. Four doors delete images (studio canvas,
// studio library batch, image library viewer, chat gallery); they share this
// sentence instead of each wording it.

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** The warning for deleting `images`, or null when none is anyone's portrait. */
export function avatarDeleteWarning(images: readonly { avatarFor: readonly string[] }[]): string | null {
  const names = [...new Set(images.flatMap((i) => i.avatarFor))];
  if (names.length === 0) return null;
  const who = joinNames(names);
  const portrait = names.length === 1 ? `${who}’s portrait` : `the portrait of ${who}`;
  const lead = images.length === 1 ? `This image is ${portrait}` : `These include ${portrait}`;
  const subject = names.length === 1 ? who : "they";
  return `${lead}. It keeps showing, but ${subject} can’t be published with it once the original is deleted.`;
}
