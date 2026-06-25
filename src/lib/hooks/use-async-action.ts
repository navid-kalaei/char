"use client";

// The write counterpart to useApiQuery: wraps a mutation in the busy/error/
// try-finally boilerplate that ~26 call sites hand-roll. `run` flips `busy`,
// clears prior `error`, awaits the action, captures any thrown Error's message
// (ApiError carries the server's `{ error }` text), and always clears `busy`.
//
//   const save = useAsyncAction(async () => { await apiSend("PUT", url, body); });
//   <Button onClick={() => save.run()} disabled={save.busy}>Save</Button>
//   {save.error && <p className="text-destructive">{save.error}</p>}
//
// For a component with several independent actions sharing one disabled control
// (e.g. save + delete), use one instance each and OR their `busy` flags — keeps
// each action's label/error distinct without a busy-key union.

import { useCallback, useState } from "react";

export interface AsyncAction<A extends unknown[]> {
  /** Invoke the wrapped action. Never rejects — failures land in `error`. */
  run: (...args: A) => Promise<void>;
  busy: boolean;
  error: string | null;
  /** Clear the current error (e.g. when re-opening a form). */
  reset: () => void;
}

export function useAsyncAction<A extends unknown[] = []>(
  fn: (...args: A) => Promise<unknown>,
): AsyncAction<A> {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (...args: A) => {
      setBusy(true);
      setError(null);
      try {
        await fn(...args);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      } finally {
        setBusy(false);
      }
    },
    [fn],
  );

  const reset = useCallback(() => setError(null), []);

  return { run, busy, error, reset };
}
