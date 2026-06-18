import Link from "next/link";
import { Button } from "@/components/ui/button";

/**
 * Shown when a non-adult session tries to reach a character marked 18+ (the chat
 * room or the /start clone). A clear, non-alarming explanation rather than a
 * notFound (which reads as a bug) or a silent redirect.
 */
export function NsfwRestricted() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center gap-4 px-6 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-muted text-2xl">
        🔞
      </div>
      <h1 className="text-xl font-semibold">This character is 18+</h1>
      <p className="text-sm text-muted-foreground">
        Mature characters are only available to adults. Based on the date of birth on your
        account, this one isn&apos;t available to you.
      </p>
      <Link href="/">
        <Button variant="outline">Back to characters</Button>
      </Link>
    </main>
  );
}
