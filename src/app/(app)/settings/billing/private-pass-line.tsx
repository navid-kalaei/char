"use client";

// Billing tab: one line for the Private pass (state + next renewal), linking
// to the Privacy tab where it is managed. Silent while loading or when the
// feature is off; a failed read says so instead of implying "no pass".

import Link from "next/link";
import { formatDate, usePass } from "@/components/private-chat/pass-client";
import { PRIVACY_SETTINGS_PATH } from "@/lib/app-urls";
import type { PassView } from "@/lib/privacy/pass-schema";
import { assertNever } from "@/lib/utils";
import { Section } from "./billing-ui";

function line(v: PassView): string {
  switch (v.state) {
    case "none":
      return "No Private pass.";
    case "active":
      return v.autoRenew
        ? `Active. Renews ${formatDate(v.periodEnd ?? 0)}.`
        : `Active. Ends ${formatDate(v.periodEnd ?? 0)}.`;
    case "grace":
      return `Renewal failed. Keeps working until ${formatDate(v.graceEnd ?? v.periodEnd ?? 0)}.`;
    case "lapsed":
      return "Ended.";
    default:
      return assertNever(v.state);
  }
}

export function PrivatePassLine() {
  const { data, error } = usePass();
  if (!data && !error) return null;
  if (data && !data.available && data.state === "none") return null;
  return (
    <Section title="Private">
      <p className="text-sm text-muted-foreground">
        {data ? line(data) : "Couldn’t load your Private pass."}{" "}
        <Link href={PRIVACY_SETTINGS_PATH} className="text-primary hover:underline">
          Manage
        </Link>
      </p>
    </Section>
  );
}
