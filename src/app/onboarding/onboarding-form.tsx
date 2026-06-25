"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { ButtonSpinner, ErrorBanner } from "@/components/auth/auth-ui";
import { GENDER_OPTIONS } from "@/lib/auth/demographics";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// Days in a given 1-based month of a given year (day 0 of the next month).
function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * The demographics form. Posts to /api/onboarding, which re-validates the date
 * server-side — the constraints here are just fast feedback. Signup is open to
 * all ages; age is collected, not blocked on (it gates mature content later).
 * On success we hard-navigate to `next` so the (app) layout re-reads the
 * now-complete session and stops redirecting back here.
 */
export function OnboardingForm({ next }: { next: string }) {
  const router = useRouter();
  // Date of birth as three independent selects — far better UX than a native
  // date picker (which opens on the current month, so a DOB means scrolling back
  // decades, and whose calendar icon is easy to miss on a dark theme).
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [day, setDay] = useState("");
  const [gender, setGender] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Year list: this year back 120 years, newest first.
  const currentYear = new Date().getFullYear();
  const years = useMemo(
    () => Array.from({ length: 121 }, (_, i) => currentYear - i),
    [currentYear]
  );

  // Valid day count for the chosen month/year (handles 28/29/30/31). Defaults to
  // 31 until month+year are picked so the day list isn't empty.
  const maxDay =
    month && year ? daysInMonth(Number(year), Number(month)) : 31;
  const days = useMemo(
    () => Array.from({ length: maxDay }, (_, i) => i + 1),
    [maxDay]
  );

  // If the selected day no longer exists after a month/year change (e.g. 31 → Feb),
  // clear it so we never submit an impossible date or show a stale value. Adjusted
  // during render (the derived-state alternative to a sync effect) when the valid
  // day count shrinks below the current selection.
  const [prevMaxDay, setPrevMaxDay] = useState(maxDay);
  if (prevMaxDay !== maxDay) {
    setPrevMaxDay(maxDay);
    if (day && Number(day) > maxDay) setDay("");
  }

  // Compose the ISO YYYY-MM-DD the API expects; empty until all three are set.
  const birthdate =
    year && month && day
      ? `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
      : "";

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);

    if (!birthdate) return setError("Enter your date of birth.");
    if (!gender) return setError("Select an option for gender.");

    setBusy(true);
    try {
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ birthdate, gender }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setError(j.error ?? "Couldn't save. Try again.");
        return;
      }
      // Full navigation so the server layout re-reads the updated session.
      router.refresh();
      router.replace(next);
    } catch {
      setError("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {error ? <ErrorBanner>{error}</ErrorBanner> : null}

      <div className="space-y-1.5">
        <Label htmlFor="dob-month">Date of birth</Label>
        <div className="grid grid-cols-[1.4fr_0.8fr_1fr] gap-2">
          <Select
            id="dob-month"
            aria-label="Month of birth"
            required
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          >
            <option value="" disabled>
              Month
            </option>
            {MONTHS.map((name, i) => (
              <option key={name} value={i + 1}>
                {name}
              </option>
            ))}
          </Select>
          <Select
            id="dob-day"
            aria-label="Day of birth"
            required
            value={day}
            onChange={(e) => setDay(e.target.value)}
          >
            <option value="" disabled>
              Day
            </option>
            {days.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
          <Select
            id="dob-year"
            aria-label="Year of birth"
            required
            value={year}
            onChange={(e) => setYear(e.target.value)}
          >
            <option value="" disabled>
              Year
            </option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          Used to keep mature content age-appropriate. Stays private.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="gender">Gender</Label>
        <Select
          id="gender"
          required
          value={gender}
          onChange={(e) => setGender(e.target.value)}
        >
          <option value="" disabled>
            Select…
          </option>
          {GENDER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </div>

      <Button type="submit" className="w-full" disabled={busy}>
        {busy ? <ButtonSpinner label="Saving…" /> : "Continue"}
      </Button>
    </form>
  );
}
