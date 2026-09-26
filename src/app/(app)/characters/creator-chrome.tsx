/**
 * The one page shell every creator screen mounts (Spark, blank editor, idea,
 * cast, sheet): the centred column. Extracted so the
 * five pages can't drift — a chrome change made on one screen used to have to be
 * re-made on each.
 *
 * `wide` is the cast/sheet surface (main column + 270px portrait rail); the
 * narrow screens are one 760px card in the design.
 */
export function CreatorChrome({
  wide = false,
  children,
}: {
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <main className="container mx-auto max-w-form py-6 sm:py-10">
      <div className={wide ? "mx-auto w-full max-w-[1000px]" : "mx-auto w-full max-w-[760px]"}>
        {children}
      </div>
    </main>
  );
}

/** The narrow screens' card face — Spark and the blank editor share it
 *  (the ideas index is a LIST page and wears the list chrome instead); the wide surfaces (cast, sheet) own their card chrome instead. */
export function CreatorCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border bg-card p-6 shadow-lg sm:px-10 sm:py-9">{children}</div>
  );
}
