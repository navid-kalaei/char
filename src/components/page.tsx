import * as React from "react";
import { cn } from "@/lib/utils";

// THE page shell. Every standard page (lists, forms, settings, admin) opens
// with <Page> and titles itself with <PageTitle>, so the space above a title,
// the side gutters and the title size are declared ONCE — here.
//
// Before this, 41 pages each spelled their own
// `<main className="container mx-auto max-w-list py-10">` and 23 hand-wrote
// the title's classes. The copies drifted (40 / 32 / 24px above the title) and
// none had a phone step, so a phone got desktop air under a 56px app header
// (mobile finding M-7). `page.test.ts` fails if a copy comes back.
//
// Not for the art-directed public detail pages (`/c`, `/s/<id>`, `/u`, `/p`,
// `/i/<id>`) or Discover: those own their widths and bottom clearances.

const WIDTH = {
  /** Lists and most pages: fills the column, capped for ultrawide. */
  list: "max-w-list",
  /** Single-column forms and editors. */
  form: "max-w-form",
  /** Reading width: settings, terms. */
  "3xl": "max-w-3xl",
  /** No cap beyond the container's own. */
  full: "",
} as const;

export function Page({
  width = "list",
  className,
  ...props
}: React.ComponentProps<"main"> & { width?: keyof typeof WIDTH }) {
  return (
    <main
      // `container` owns the side gutters (1rem, 2rem from lg). Vertical: 24px
      // on a phone, 40px from sm.
      className={cn("container mx-auto py-6 sm:py-10", WIDTH[width], className)}
      {...props}
    />
  );
}

export function PageTitle({ className, ...props }: React.ComponentProps<"h1">) {
  return (
    <h1
      className={cn("text-2xl font-semibold tracking-tight sm:text-3xl", className)}
      {...props}
    />
  );
}
