"use client";

// The admin's "Price & sale" for a published character: the list price (a
// ladder rung, or Free), a timed sale, and the sales so far. One PATCH to the
// catalog entry; every rule — who else holds a copy, the 30-day sale rule, a
// running sale being end-only — lives in the server's ONE price writer
// (`setCharacterPrice`), whose refusal is shown here verbatim. This component
// only keeps the form honest about what it can send.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { apiSend } from "@/lib/api-client";
import { adminCommunityCharacterApi } from "@/lib/api-urls";
import {
  CatalogPriceStateSchema,
  MAX_SALE_DAYS,
  UNLOCK_PRICE_POINTS_MICRO,
  formatPriceUsd,
  type CatalogPriceState,
} from "@/lib/community/character-pricing";
import { useApiQuery } from "@/lib/hooks/use-api-query";

const FREE = "free";
const DAY_MS = 86_400_000;
const SELECT_CLASS =
  // 16px on phones (a smaller field makes iOS zoom the page on focus).
  "h-9 rounded-md border border-input bg-background px-2 text-base sm:text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";

/** `YYYY-MM-DD` in the browser's zone — what `<input type="date">` speaks. */
function dateInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function CharacterPriceDialog(props: { open: boolean; publicId: string; name: string; onClose: () => void }) {
  // Mount-per-open: a fresh read and a fresh form every time.
  return props.open ? <Open {...props} /> : null;
}

function Open({ publicId, name, onClose }: { publicId: string; name: string; onClose: () => void }) {
  const url = adminCommunityCharacterApi(publicId);
  const { data, error: loadError } = useApiQuery(url, CatalogPriceStateSchema, { revalidateOnFocus: false });
  return (
    <>
      {data ? (
        <Form url={url} name={name} state={data} onClose={onClose} />
      ) : (
        <ConfirmDialog
          open
          title={`Price & sale: ${name}`}
          description={loadError ? "Couldn’t load this character’s price. Close and try again." : "Loading…"}
          confirmLabel="Save"
          confirmDisabled
          onConfirm={() => {}}
          onCancel={onClose}
        />
      )}
    </>
  );
}

function Form({ url, name, state, onClose }: { url: string; name: string; state: CatalogPriceState; onClose: () => void }) {
  const router = useRouter();
  const [now] = useState(() => Date.now());
  const saleActive = state.saleEndsAt !== null && state.saleEndsAt > now;

  const [list, setList] = useState(state.priceMicro === null ? FREE : String(state.priceMicro));
  const [endSale, setEndSale] = useState(false);
  const [salePrice, setSalePrice] = useState("");
  const [saleEnd, setSaleEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const listMicro = list === FREE ? null : Number(list);
  const listChanged = listMicro !== state.priceMicro;
  // A sale can be offered only on the price as it stands: changing the list
  // price restarts the 30-day clock, so the two never go in one save.
  const canStartSale = !saleActive && !listChanged && state.priceMicro !== null;
  const lowerRungs = UNLOCK_PRICE_POINTS_MICRO.filter((p) => state.priceMicro !== null && p < state.priceMicro);
  const startingSale = canStartSale && salePrice !== "" && saleEnd !== "";
  const dirty = listChanged || (saleActive && endSale) || startingSale;

  async function save() {
    setBusy(true);
    setError(null);
    try {
      await apiSend("PATCH", url, {
        ...(listChanged ? { priceMicro: listMicro } : {}),
        // Changing the list price while a sale runs must end that sale too.
        ...(saleActive && (endSale || listChanged) ? { sale: null } : {}),
        ...(startingSale
          ? { sale: { priceMicro: Number(salePrice), endsAt: new Date(`${saleEnd}T23:59:59`).getTime() } }
          : {}),
      });
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn’t save. Try again.");
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open
      size="lg"
      title={`Price & sale: ${name}`}
      description={`${state.unlockCount} unlocked · ${formatPriceUsd(state.revenueMicro)} from unlocks`}
      confirmLabel="Save"
      confirmDisabled={!dirty}
      busy={busy}
      onConfirm={() => void save()}
      onCancel={onClose}
    >
      <div className="space-y-4 text-sm">
        <label className="flex items-center justify-between gap-3">
          <span className="font-medium">List price</span>
          <select value={list} onChange={(e) => setList(e.target.value)} className={SELECT_CLASS}>
            <option value={FREE}>Free</option>
            {UNLOCK_PRICE_POINTS_MICRO.map((p) => (
              <option key={p} value={p}>
                {formatPriceUsd(p)}
              </option>
            ))}
          </select>
        </label>
        {state.priceMicro === null ? (
          <p className="text-xs text-muted-foreground">
            A free character can get a price only while nobody else holds a copy of it.
          </p>
        ) : null}

        {saleActive && state.salePriceMicro !== null && state.saleEndsAt !== null ? (
          <div className="rounded-lg border bg-muted/20 p-3">
            <p>
              On sale at <strong>{formatPriceUsd(state.salePriceMicro)}</strong> until{" "}
              {new Date(state.saleEndsAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}.
            </p>
            <label className="mt-2 flex items-center gap-2">
              <input
                type="checkbox"
                checked={endSale || listChanged}
                disabled={listChanged}
                onChange={(e) => setEndSale(e.target.checked)}
                className="size-4"
              />
              <span>End the sale now</span>
            </label>
          </div>
        ) : canStartSale ? (
          <fieldset className="rounded-lg border bg-muted/20 p-3">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Timed sale (optional)</legend>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2">
                <span>Sale price</span>
                <select value={salePrice} onChange={(e) => setSalePrice(e.target.value)} className={SELECT_CLASS}>
                  <option value="">No sale</option>
                  {lowerRungs.map((p) => (
                    <option key={p} value={p}>
                      {formatPriceUsd(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <span>Ends</span>
                <input
                  type="date"
                  value={saleEnd}
                  min={dateInputValue(now + DAY_MS)}
                  max={dateInputValue(now + (MAX_SALE_DAYS - 1) * DAY_MS)}
                  onChange={(e) => setSaleEnd(e.target.value)}
                  className={SELECT_CLASS}
                />
              </label>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              The list price is shown crossed out during the sale. A sale can start only when the list price has been
              unchanged, and no other sale has run, for 30 days.
            </p>
          </fieldset>
        ) : null}

        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
