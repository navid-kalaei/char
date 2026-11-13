"use client";

// Change passphrase: unlock the master key with the CURRENT passphrase or the
// recovery key, re-wrap it under a new passphrase, PATCH the re-wrap. Optionally
// issue a new recovery key — then, as in setup step 2, the key is shown first
// and the PATCH happens only once the user confirms they saved it, so a new
// recovery wrap is never stored for a key nobody has seen. Secrets stay in this
// component's state; only the `rewrap` the crypto module returns is sent.

import * as React from "react";
import { Button } from "@/components/ui/button";
import { NewPassphraseFields, newPassphraseState } from "@/components/private-chat/new-passphrase-fields";
import { RecoveryKeyCard } from "@/components/private-chat/recovery-key-card";
import { PassphraseUsername, SecretField } from "@/components/private-chat/secret-field";
import { rewrapMasterKey, WrongSecretError } from "@/lib/private-chat/crypto";
import { MalformedRecoveryKeyError } from "@/lib/private-chat/recovery-key";
import { setLastUnlockedVersion } from "@/lib/private-chat/unlocked-version";
import { patchUserCrypto } from "@/lib/private-chat/user-crypto-client";
import type { UserCryptoRecord, UserCryptoRewrap } from "@/lib/private-chat/user-crypto-schema";

type Via = "passphrase" | "recovery";
type Pending = { rewrap: UserCryptoRewrap; recoveryKey: string };

/** What a change does and doesn’t do. The master key is re-wrapped, not replaced,
 *  so this is NOT re-encryption: a copy of the old record plus the old passphrase
 *  (or old recovery key) still opens the chats. */
export const CHANGE_NOTE =
  "This stops your old passphrase working on Char. It does not re-encrypt your chats: anyone who kept a copy of your old key record and knows your old passphrase could still open them.";
export const REISSUE_NOTE =
  "A new recovery key stops the old one working on Char. As above, it does not re-encrypt your chats.";

export const STALE_COPY = "Your key was changed on another device. We reloaded it — enter your details again to retry.";

export function ChangePassphraseForm({
  record,
  onChanged,
  onStale,
}: {
  record: UserCryptoRecord;
  onChanged: (record: UserCryptoRecord) => void;
  /** Another device changed the record: reload it. */
  onStale: () => void;
}) {
  const [via, setVia] = React.useState<Via>("passphrase");
  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [reissue, setReissue] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [currentError, setCurrentError] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [saved, setSaved] = React.useState(false);
  const alive = React.useRef(true);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const reissueId = React.useId();
  const form = newPassphraseState(next, confirm);

  function reset() {
    setCurrent("");
    setNext("");
    setConfirm("");
    setReissue(false);
    setPending(null);
    setSaved(false);
  }

  async function send(rewrap: UserCryptoRewrap) {
    const result = await patchUserCrypto(rewrap);
    if (!alive.current) return;
    if (result.ok) {
      reset();
      setDone(true);
      setLastUnlockedVersion(result.record.version);
      onChanged(result.record);
    } else if (result.kind === "stale_version") {
      setError(STALE_COPY);
      setPending(null);
      onStale();
    } else if (result.kind === "proof_mismatch") {
      setCurrentError("That passphrase or recovery key isn’t the current one.");
      setPending(null);
    } else if (result.kind === "rate_limited") {
      setError(result.message);
    } else if (result.kind === "not_enrolled") {
      setError("Private chats aren’t set up on this account.");
    } else {
      setError(`Couldn’t save the change: ${result.message} Nothing was changed — try again.`);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !current || !form.valid) return;
    setBusy(true);
    setError(null);
    setCurrentError(null);
    setDone(false);
    try {
      const unlockWith = via === "passphrase" ? { passphrase: current } : { recoveryKey: current };
      const { rewrap, recoveryKey } = await rewrapMasterKey(record, unlockWith, next, { reissueRecoveryKey: reissue });
      if (!alive.current) return;
      if (recoveryKey) {
        setSaved(false);
        setPending({ rewrap, recoveryKey });
      } else {
        await send(rewrap);
      }
    } catch (err) {
      if (!alive.current) return;
      if (err instanceof WrongSecretError) {
        setCurrentError(via === "passphrase" ? "That isn’t your current passphrase." : "That isn’t your recovery key.");
      } else if (err instanceof MalformedRecoveryKeyError) {
        setCurrentError("That doesn’t look like a recovery key. Check what you typed.");
      } else {
        setError("Couldn’t change the passphrase on this device. Try again.");
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function confirmNewKey() {
    if (!pending || !saved || busy) return;
    setBusy(true);
    setError(null);
    await send(pending.rewrap);
    if (alive.current) setBusy(false);
  }

  if (pending) {
    return (
      <div className="space-y-4">
        <RecoveryKeyCard recoveryKey={pending.recoveryKey} saved={saved} onSavedChange={setSaved} />
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex gap-3">
          <Button type="button" disabled={!saved || busy} onClick={() => void confirmNewKey()}>
            {busy ? "Saving…" : error ? "Retry" : "Save new passphrase"}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={reset}>
            Cancel
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Until you save, your old passphrase and old recovery key still work. {REISSUE_NOTE}
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <PassphraseUsername />
      <SecretField
        key={via}
        recovery={via === "recovery"}
        label={via === "passphrase" ? "Current passphrase" : "Recovery key"}
        value={current}
        onChange={setCurrent}
        autoComplete={via === "passphrase" ? "current-password" : "off"}
        error={currentError}
        hint={
          <button
            type="button"
            onClick={() => {
              setVia(via === "passphrase" ? "recovery" : "passphrase");
              setCurrent("");
              setCurrentError(null);
            }}
            className="text-xs font-medium text-primary underline-offset-2 hover:underline"
          >
            {via === "passphrase" ? "Forgot it? Use your recovery key" : "Use your current passphrase instead"}
          </button>
        }
      />
      <p className="text-xs text-muted-foreground">{CHANGE_NOTE}</p>
      <NewPassphraseFields
        passphraseLabel="New passphrase"
        passphrase={next}
        confirm={confirm}
        onPassphrase={setNext}
        onConfirm={setConfirm}
      />
      <label htmlFor={reissueId} className="flex items-start gap-2 text-sm">
        <input
          id={reissueId}
          type="checkbox"
          checked={reissue}
          onChange={(e) => setReissue(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-primary"
        />
        <span>Also issue a new recovery key</span>
      </label>
      <p className="text-xs text-muted-foreground">{REISSUE_NOTE}</p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-sm text-muted-foreground">
          Passphrase changed. Char still can’t see it.
        </p>
      ) : null}
      <Button type="submit" disabled={busy || !current || !form.valid}>
        {busy ? "Working…" : "Change passphrase"}
      </Button>
    </form>
  );
}
