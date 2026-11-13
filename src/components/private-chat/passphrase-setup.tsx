"use client";

// Passphrase setup, a FULL PAGE (it must survive a phone keyboard and a stray
// tap). Order is the point:
//   step 1  passphrase + confirmation (strength enforced)  → derive IN THE BROWSER
//   step 2  show the recovery key ONCE; Continue needs "I saved this"
//   Continue → PUT the wrapped record → 201 → unlock the session → `next`.
// Nothing reaches the server before Continue, so abandoning step 2 enrols
// nothing. The passphrase and recovery key stay in this component's state; the
// only thing sent is the `record` `enrol()` returned (serialised, it holds
// neither).

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { NewPassphraseFields, newPassphraseState } from "@/components/private-chat/new-passphrase-fields";
import { PassphraseUsername } from "@/components/private-chat/secret-field";
import { RecoveryKeyCard } from "@/components/private-chat/recovery-key-card";
import { PRIVACY_SETTINGS_PATH } from "@/lib/app-urls";
import { safeNextPath } from "@/lib/auth/safe-redirect";
import { enrol } from "@/lib/private-chat/crypto";
import { setLastUnlockedVersion } from "@/lib/private-chat/unlocked-version";
import { unlock } from "@/lib/private-chat/key-session";
import type { UserCryptoEnrol } from "@/lib/private-chat/user-crypto-schema";
import { putUserCrypto } from "@/lib/private-chat/user-crypto-client";

type Derived = { record: UserCryptoEnrol; recoveryKey: string; masterKey: CryptoKey };
type Step = { name: "passphrase" } | { name: "key"; derived: Derived } | { name: "done" };
type SaveError = { kind: "already_enrolled" | "unavailable" | "rate_limited" | "failed"; message: string };

export const LEAVE_COPY = {
  title: "Leave without finishing?",
  body: "You haven’t finished setting up private chats. The recovery key shown here will be discarded.",
} as const;

/** Where to go once enrolled: a sanitised `next`, else the Privacy tab. */
export function setupDestination(next: string | undefined): string {
  const dest = safeNextPath(next);
  return dest === "/" ? PRIVACY_SETTINGS_PATH : dest;
}

export function PassphraseSetup({ available, next }: { available: boolean; next?: string }) {
  const router = useRouter();
  const [step, setStep] = React.useState<Step>({ name: "passphrase" });
  const [passphrase, setPassphrase] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [deriveError, setDeriveError] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<SaveError | null>(null);
  // Where a guarded leave was headed (a clicked link), or "back".
  const [leaveTo, setLeaveTo] = React.useState<string | null>(null);
  const alive = React.useRef(true);
  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const guarding = step.name === "key";
  // Leaving step 2 discards the key: ask first — for the tab closing, and for
  // any in-app link (the sidebar, the tab bar) via a capture-phase click.
  React.useEffect(() => {
    if (!guarding) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveTo(url.pathname + url.search + url.hash);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [guarding]);

  if (!available) {
    return (
      <p className="text-sm text-muted-foreground">
        Private chats aren’t available yet, so there’s nothing to set up. Nothing was changed on your
        account.{" "}
        <Link href={PRIVACY_SETTINGS_PATH} className="font-medium text-primary underline-offset-2 hover:underline">
          Back to Privacy
        </Link>
      </p>
    );
  }

  const form = newPassphraseState(passphrase, confirm);

  async function derive(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !form.valid) return;
    setBusy(true);
    setDeriveError(null);
    try {
      const derived = await enrol(passphrase);
      if (!alive.current) return;
      setSaved(false);
      setSaveError(null);
      setStep({ name: "key", derived });
    } catch {
      if (alive.current) setDeriveError("Couldn’t set up the key on this device. Try again.");
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function save(derived: Derived) {
    if (busy || !saved) return;
    setBusy(true);
    setSaveError(null);
    const result = await putUserCrypto(derived.record);
    if (!alive.current) return;
    if (!result.ok) {
      // The SAME key stays on screen: the user may already have written it down.
      setSaveError({ kind: result.kind, message: result.message });
      setBusy(false);
      return;
    }
    setLastUnlockedVersion(result.record.version);
    try {
      unlock(derived.masterKey);
    } catch {
      // Enrolled either way; an unbound session just means the lock panel asks once.
    }
    setStep({ name: "done" });
    router.replace(setupDestination(next));
  }

  function leave() {
    const to = leaveTo === "back" ? null : leaveTo;
    setLeaveTo(null);
    setStep({ name: "passphrase" });
    setPassphrase("");
    setConfirm("");
    // Guard listeners drop with the step; navigate on the next tick.
    if (to) router.push(to);
    else router.push(PRIVACY_SETTINGS_PATH);
  }

  if (step.name === "key") {
    const derived = step.derived;
    return (
      <div className="space-y-5">
        <RecoveryKeyCard recoveryKey={derived.recoveryKey} saved={saved} onSavedChange={setSaved} />
        {saveError ? (
          <div role="alert" className="space-y-1 text-sm text-destructive">
            {saveError.kind === "already_enrolled" ? (
              <p>
                Private chats are already set up on this account, so nothing was changed.{" "}
                <Link href={PRIVACY_SETTINGS_PATH} className="font-medium underline">
                  Go to Privacy settings
                </Link>
              </p>
            ) : saveError.kind === "unavailable" ? (
              <p>Private chats aren’t available yet. Nothing was saved.</p>
            ) : saveError.kind === "rate_limited" ? (
              <p>{saveError.message} Your key above is unchanged — try again shortly.</p>
            ) : (
              <p>Couldn’t save to your account: {saveError.message} Your key above is unchanged — try again.</p>
            )}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" disabled={!saved || busy} onClick={() => void save(derived)}>
            {busy ? "Saving…" : saveError && saveError.kind !== "already_enrolled" ? "Retry" : "Continue"}
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setLeaveTo("back")}>
            Back
          </Button>
        </div>
        <ConfirmDialog
          open={leaveTo !== null}
          title={LEAVE_COPY.title}
          description={LEAVE_COPY.body}
          confirmLabel="Leave"
          cancelLabel="Stay"
          destructive
          onConfirm={leave}
          onCancel={() => setLeaveTo(null)}
        />
      </div>
    );
  }

  if (step.name === "done") return <p role="status" className="text-sm text-muted-foreground">Private chats are set up. Taking you on…</p>;

  return (
    <form onSubmit={(e) => void derive(e)} className="space-y-4">
      <PassphraseUsername />
      <p className="text-sm text-muted-foreground">
        Your passphrase locks your private chats. It is turned into a key in this browser and never
        sent to Char. <strong className="font-medium text-foreground">Char cannot see, reset or recover it.</strong>{" "}
        Next you’ll get a recovery key as the only backup. Don’t reuse your Char login password.
      </p>
      <NewPassphraseFields passphrase={passphrase} confirm={confirm} onPassphrase={setPassphrase} onConfirm={setConfirm} />
      {deriveError ? (
        <p role="alert" className="text-sm text-destructive">
          {deriveError}
        </p>
      ) : null}
      <Button type="submit" disabled={busy || !form.valid}>
        {busy ? "Setting up…" : "Continue"}
      </Button>
    </form>
  );
}
