// The ONE price mark for a paid character on a list surface (profile grid, tag
// page, …): the price, with the list price crossed out beside it during a
// sale. Always visible — a paid character must never read as free until
// someone opens it. Pure markup (no hooks), so server components render it.
// Discover's card draws the same content inside its own action pill.

import { cn } from "@/lib/utils";
import { formatPriceUsd, type PriceView } from "@/lib/community/character-pricing";

export function PriceTag({ price, className }: { price: PriceView; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10.5px] font-semibold tabular-nums text-primary-foreground shadow-sm",
        className,
      )}
    >
      {price.saleEndsAt !== null ? (
        <s className="font-normal opacity-70">{formatPriceUsd(price.listPriceMicro)}</s>
      ) : null}
      {formatPriceUsd(price.priceMicro)}
    </span>
  );
}
