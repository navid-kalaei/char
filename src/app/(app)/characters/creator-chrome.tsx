import { WalletChip } from "@/components/wallet-chip";

/**
 * The one page shell every creator screen mounts (Spark, blank editor, ideas
 * index, idea, cast, sheet): wallet chip row + centred column. Extracted so the
 * six pages can't drift — a chrome change made on one screen used to have to be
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
      <div className="mb-3 flex items-center gap-3 px-1">
        <WalletChip />
      </div>
      <div className={wide ? "mx-auto w-full max-w-[1000px]" : "mx-auto w-full max-w-[760px]"}>
        {children}
      </div>
    </main>
  );
}

/** The narrow screens' card face — Spark, the idea page and the ideas index
 *  share it; the wide surfaces (cast, sheet) own their card chrome instead. */
export function CreatorCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border bg-card p-6 shadow-lg sm:px-10 sm:py-9">{children}</div>
  );
}
