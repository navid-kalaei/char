/** A cast's stacked thumbnails (first three). A member whose portrait is still
 *  rendering contributes a null, so the strip and the count agree. Takes
 *  ready-made `/api/avatars/<cardId>` paths from the wire — see `castAvatars`
 *  in creator-schema for why these are not hashes. No hooks: the /ideas shelf
 *  (client) and the /characters casts preview (server) both mount it. */
export function CastAvatars({ paths }: { paths: (string | null)[] }) {
  if (!paths.length) return null;
  return (
    <span className="flex shrink-0 -space-x-2.5">
      {paths.map((path, i) =>
        path ? (
          // eslint-disable-next-line @next/next/no-img-element -- /api/avatars/<cardId> is a withUser-gated route
          <img
            key={`${i}-${path}`}
            src={path}
            alt=""
            width={26}
            height={26}
            className="size-[26px] rounded-full border-[1.5px] border-card object-cover"
          />
        ) : (
          <span
            key={`pending-${i}`}
            aria-hidden
            className="size-[26px] rounded-full border-[1.5px] border-card bg-muted"
          />
        ),
      )}
    </span>
  );
}
