"use client";

// Fragility rule 7, the dashboard half: a failed aggregate must read as "couldn't
// load", never as a wall of zeros. No analytics query is try/caught — a broken
// one throws and lands here, so an outage can't be mistaken for "no activity".

import { Button } from "@/components/ui/button";

export default function AnalyticsError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="container mx-auto max-w-list py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Couldn&apos;t load analytics</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        A query failed — these numbers are missing, not zero. Details are in the error report.
      </p>
      <Button className="mt-4" size="sm" onClick={reset}>
        Try again
      </Button>
    </main>
  );
}
