import * as React from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { blurOnEnter, cn } from "@/lib/utils";

/**
 * The search + sort + time bar shared by every list page that has one —
 * `/chats` (client-filtered) and `/s` (server-filtered) today. It is
 * PRESENTATION ONLY: no state, no handlers of its own. Each page owns what a
 * keystroke or a pick DOES (an in-memory filter vs a URL replace); this file
 * owns what the controls LOOK like, so the two pages cannot drift apart.
 *
 * Built from the same primitives Discover's toolbar uses (`Input` with a
 * leading magnifier and a trailing clear ✕, native `Select`) — a native select
 * is the right control for 4-6 options plus a time window: the platform picker
 * on a phone, a real `<label>` for screen readers, nothing to hydrate.
 */

/** The row every list toolbar sits in. Search takes the width; the selects and
 *  extras wrap under it on a phone. */
export function ToolbarRow({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("flex flex-wrap items-center gap-3", className)} {...props} />;
}

/** The trailing ✕ inside the search box. One class so the button variant
 *  (client filter) and the link variant (server filter) are the same pixels. */
export const searchClearClass =
  "flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-8";

export function SearchClearIcon() {
  return <X className="h-4 w-4" aria-hidden />;
}

/**
 * The search box. `type="search"` for the phone keyboard's Search key and the
 * search landmark semantics; the browser's own cancel button is hidden because
 * the `clear` slot draws the platform's one ✕ (and Firefox has no native one).
 * Pass `clear` only while there is text to clear.
 */
export function SearchField({
  clear,
  className,
  ...inputProps
}: React.ComponentProps<typeof Input> & { clear?: React.ReactNode }) {
  return (
    <div className="relative w-full min-w-0 sm:w-auto sm:min-w-[240px] sm:flex-1">
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        enterKeyHint="search"
        onKeyDown={blurOnEnter}
        autoComplete="off"
        spellCheck={false}
        {...inputProps}
        className={cn(
          // 44px on touch, like ToolbarSelect beside it (M-26).
          "pl-9 pr-10 pointer-coarse:h-11 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none",
          className,
        )}
      />
      {clear ? <div className="absolute right-2 top-1/2 -translate-y-1/2">{clear}</div> : null}
    </div>
  );
}

/**
 * A labelled native select over a closed union: `values` is the ordered list
 * and `labels` the exhaustive `Record` for it, so an option can only ever be a
 * member of the union the page parses back with. `label` is VISIBLE ("Sort",
 * "Published", "Active") — "Past week" alone does not say what it filters.
 * Everything else (value/defaultValue/onChange/name/data-attr) is a plain
 * `<select>` prop.
 */
export function ToolbarSelect<T extends string>({
  label,
  values,
  labels,
  className,
  ...selectProps
}: Omit<React.ComponentProps<"select">, "children"> & {
  label: string;
  values: readonly T[];
  labels: Record<T, string>;
}) {
  return (
    // Phone: label ABOVE and the pair splits one row half-and-half; sm+: label
    // beside a content-width select. Either way the label stays visible.
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted-foreground sm:flex-none sm:flex-row sm:items-center sm:gap-2">
      <span className="shrink-0">{label}</span>
      <Select
        // 44px on touch (Apple's minimum; it was 40px on a phone, M-25).
        className={cn("h-10 w-full min-w-0 text-foreground pointer-coarse:h-11 sm:w-auto", className)}
        {...selectProps}
      >
        {values.map((v) => (
          <option key={v} value={v}>
            {labels[v]}
          </option>
        ))}
      </Select>
    </label>
  );
}
