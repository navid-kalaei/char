"use client";

// The unlock form both `PrivateLockPanel` (in the page) and `PrivateUnlockDialog`
// share: it loads the user's key record itself, derives in the browser, and
// hands the master key to key-session. The passphrase / recovery key stay in
// this component's state — no request, URL, storage or log ever sees them.
//
// Four states, never conflated: loading · FAILED load (own copy + Retry) ·
// not enrolled (link to setup) · ready. A wrong secret is an inline error under
// the field, which keeps its value and focus.

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Button } from "@/components/ui/button";
import { PassphraseUsername, SecretField } from "@/components/private-chat/secret-field";
import { PRIVACY_CHANGE_PASSPHRASE_PATH, privateSetupUrl } from "@/lib/app-urls";
import { unlockWithPassphrase, unlockWithRecoveryKey, WrongSecretError } from "@/lib/private-chat/crypto";
import { RecordChangedNotice } from "@/components/private-chat/record-changed-notice";
import { setLastUnlockedVersion } from "@/lib/private-chat/unlocked-version";
import { unlock } from "@/lib/private-chat/key-session";
import { MalformedRecoveryKeyError } from "@/lib/private-chat/recovery-key";
import { fetchUserCrypto, type UserCryptoLoad } from "@/lib/private-chat/user-crypto-client";

type Mode = "passphrase" | "recovery";

const ERROR_COPY = {
  wrong: {
    passphrase: "That passphrase doesn’t unlock your private chats.",
    recovery: "That recovery key doesn’t unlock your private chats.",
  },
  malformed: "That doesn’t look like a recovery key. Check what you typed.",
  other: "Couldn’t unlock on this device. Try again.",
} as const;

export function UnlockForm({ onDone }: { onDone?: () => void }) {
  const pathname = usePathname();
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState<{ attempt: number; load: UserCryptoLoad } | null>(null);
  React.useEffect(() => {
    const ctrl = new AbortController();
    void fetchUserCrypto(ctrl.signal).then((load) => {
      if (!ctrl.signal.aborted) setLoaded({ attempt, load });
    });
    return () => ctrl.abort();
  }, [attempt]);

  const [mode, setMode] = React.useState<Mode>("passphrase");
  const [secret, setSecret] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [recovered, setRecovered] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  // A derivation cannot be aborted; if the user leaves meanwhile, don't unlock.
  const alive = React.useRef(true);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (!loaded || loaded.attempt !== attempt) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  }
  const { load } = loaded;
  if (!load.ok) {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load your private-chat key from the server. That doesn’t mean anything is wrong
          with your passphrase.
        </p>
        <Button type="button" variant="outline" onClick={() => setAttempt((a) => a + 1)}>
          Retry
        </Button>
      </div>
    );
  }
  const record = load.record;
  if (!record) {
    return (
      <p className="text-sm text-muted-foreground">
        You haven’t set a passphrase for private chats yet.{" "}
        <Link href={privateSetupUrl(pathname)} className="font-medium text-primary underline-offset-2 hover:underline">
          Set one up
        </Link>
      </p>
    );
  }

  if (recovered) {
    return (
      <div className="space-y-3" role="status">
        <p className="text-sm">
          Unlocked with your recovery key. Consider setting a new passphrase you’ll remember.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link
            href={PRIVACY_CHANGE_PASSPHRASE_PATH}
            className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
          >
            Set a new passphrase
          </Link>
          {onDone ? (
            <Button type="button" variant="ghost" onClick={onDone}>
              Not now
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !secret || !record) return;
    setBusy(true);
    setError(null);
    try {
      const key =
        mode === "passphrase"
          ? await unlockWithPassphrase(record, secret)
          : await unlockWithRecoveryKey(record, secret);
      if (!alive.current) return;
      unlock(key);
      setLastUnlockedVersion(record.version);
      setSecret("");
      if (mode === "recovery") setRecovered(true);
      else onDone?.();
    } catch (err) {
      if (!alive.current) return;
      setError(
        err instanceof WrongSecretError
          ? ERROR_COPY.wrong[mode]
          : err instanceof MalformedRecoveryKeyError
            ? ERROR_COPY.malformed
            : ERROR_COPY.other,
      );
      // The value stays; focus goes back so the user can correct it.
      input.current?.focus();
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function switchMode() {
    setMode((m) => (m === "passphrase" ? "recovery" : "passphrase"));
    setSecret("");
    setError(null);
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <RecordChangedNotice version={record.version} />
      <PassphraseUsername />
      <SecretField
        recovery={mode === "recovery"}
        key={mode}
        ref={input}
        data-autofocus=""
        label={mode === "passphrase" ? "Passphrase" : "Recovery key"}
        value={secret}
        onChange={setSecret}
        autoComplete={mode === "passphrase" ? "current-password" : "off"}
        error={error}
      />
      <Button type="submit" className="w-full" disabled={busy || !secret}>
        {busy ? "Unlocking…" : "Unlock"}
      </Button>
      <button
        type="button"
        onClick={switchMode}
        disabled={busy}
        className="text-sm font-medium text-primary underline-offset-2 hover:underline disabled:opacity-50"
      >
        {mode === "passphrase" ? "Use recovery key" : "Use passphrase"}
      </button>
    </form>
  );
}
