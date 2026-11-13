"use client";

// Settings → Privacy. One section for now: "Private chat security". The record
// is loaded here (a failed load is its own state with Retry — never "not set
// up"). The pass/status card of the next slice goes in the slot above.

import * as React from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Section } from "@/app/(app)/settings/billing/billing-ui";
import { PassCard } from "@/components/private-chat/pass-card";
import { RecordChangedNotice } from "@/components/private-chat/record-changed-notice";
import { ChangePassphraseForm } from "./change-passphrase-form";
import { PRIVACY_PATH, PRIVACY_PASSPHRASE_PATH } from "@/lib/app-urls";
import {
  getLockMinutes,
  LOCK_MINUTES_DEFAULT,
  LOCK_MINUTES_STORAGE_KEY,
  setLockMinutes,
  usePrivateKeys,
} from "@/lib/private-chat/key-session";
import { fetchUserCrypto, type UserCryptoLoad } from "@/lib/private-chat/user-crypto-client";
import type { UserCryptoRecord } from "@/lib/private-chat/user-crypto-schema";

export const LOCK_AFTER_OPTIONS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 5, label: "5 minutes" },
  { minutes: 15, label: "15 minutes" },
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 240, label: "4 hours" },
  { minutes: 0, label: "Never" },
];

function subscribeLockMinutes(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === LOCK_MINUTES_STORAGE_KEY || e.key === null) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

function LockAfter() {
  const stored = React.useSyncExternalStore(subscribeLockMinutes, getLockMinutes, () => LOCK_MINUTES_DEFAULT);
  const [picked, setPicked] = React.useState<number | null>(null);
  const value = picked ?? stored;
  const id = React.useId();
  const options = LOCK_AFTER_OPTIONS.some((o) => o.minutes === value)
    ? LOCK_AFTER_OPTIONS
    : [...LOCK_AFTER_OPTIONS, { minutes: value, label: `${value} minutes` }];
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        Lock after
      </label>
      <Select
        id={id}
        value={value}
        onChange={(e) => {
          const minutes = Number(e.target.value);
          setLockMinutes(minutes);
          setPicked(minutes);
        }}
        className="max-w-48"
      >
        {options.map((o) => (
          <option key={o.minutes} value={o.minutes}>
            {o.label}
          </option>
        ))}
      </Select>
      <p className="text-xs text-muted-foreground">
        How long this browser stays unlocked without you using a private chat. Saved on this device only.
      </p>
    </div>
  );
}

function EnrolledSection({
  record,
  onChanged,
  onReload,
}: {
  record: UserCryptoRecord;
  onChanged: (r: UserCryptoRecord) => void;
  onReload: () => void;
}) {
  const { status, lockNow } = usePrivateKeys();
  return (
    <>
      <RecordChangedNotice version={record.version} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {status === "unlocked"
            ? "Unlocked on this device."
            : status === "locked"
              ? "Locked on this device."
              : "Checking this device…"}
        </p>
        {status === "unlocked" ? (
          <Button type="button" variant="outline" size="sm" onClick={lockNow}>
            Lock now
          </Button>
        ) : null}
      </div>
      <LockAfter />
      <div id="change-passphrase" className="scroll-mt-20 space-y-3 border-t pt-4">
        <h3 className="text-sm font-semibold">Change passphrase</h3>
        <ChangePassphraseForm record={record} onChanged={onChanged} onStale={onReload} />
      </div>
    </>
  );
}

export function PrivacySettings({ available }: { available: boolean }) {
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState<{ attempt: number; load: UserCryptoLoad } | null>(null);
  React.useEffect(() => {
    const ctrl = new AbortController();
    void fetchUserCrypto(ctrl.signal).then((load) => {
      if (!ctrl.signal.aborted) setLoaded({ attempt, load });
    });
    return () => ctrl.abort();
  }, [attempt]);

  const reload = () => setAttempt((a) => a + 1);
  const current = loaded?.load;
  const description = (
    <>
      Private chats are encrypted in your browser with a passphrase only you know.{" "}
      <Link href={PRIVACY_PATH} className="text-primary underline-offset-2 hover:underline">
        What that does and doesn’t hide
      </Link>
    </>
  );

  let body: React.ReactNode;
  if (!current) {
    body = <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  } else if (!current.ok) {
    body = (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load your private-chat security settings. That doesn’t mean private chats aren’t set up.
        </p>
        <Button type="button" variant="outline" onClick={reload}>
          Retry
        </Button>
      </div>
    );
  } else if (current.record) {
    body = (
      <EnrolledSection
        record={current.record}
        onChanged={(record) => setLoaded({ attempt, load: { ok: true, record } })}
        onReload={reload}
      />
    );
  } else if (!available) {
    body = <p className="text-sm text-muted-foreground">Private chats aren’t available yet.</p>;
  } else {
    body = (
      <>
        <p className="text-sm text-muted-foreground">
          Set a passphrase to start private chats. Char can’t see, reset or recover it — you’ll also get a
          recovery key to keep.
        </p>
        <Link
          href={PRIVACY_PASSPHRASE_PATH}
          className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Set passphrase
        </Link>
      </>
    );
  }

  return (
    <div className="space-y-6">
      <PassCard needsPassphrase={Boolean(current?.ok && !current.record)} />
      <Section title="Private chat security">
        <p className="text-sm text-muted-foreground">{description}</p>
        {body}
      </Section>
    </div>
  );
}
