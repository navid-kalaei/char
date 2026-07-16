import type { Metadata } from "next";
import Link from "next/link";
import { readAdminSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Terms of Service — Char",
  description: "Terms of Service for Char, an 18+ AI character chat platform.",
};

/**
 * Terms of Service. Proxy-public and exempt from the consent modal — a visitor
 * must be able to read what they're consenting to before accepting. The
 * helpline reference is instance-configurable (jurisdiction-dependent).
 *
 * NOTE: this is an operator-reviewed legal skeleton, not counsel-approved
 * boilerplate — the operator owns the final text.
 */
export default async function TermsPage() {
  const settings = await readAdminSettings();

  return (
    <main className="container mx-auto max-w-3xl px-4 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">Terms of Service</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Char — AI character chat for adults. Last updated July 2026.
      </p>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="text-lg font-semibold text-foreground">1. 18+ eligibility</h2>
          <p className="mt-2">
            Char is an adult platform. You must be at least 18 years old (or the age of
            majority in your jurisdiction, if higher) to create an account or use Char in
            any way. We ask for your date of birth at registration and refuse accounts
            below this age; providing a false date of birth is a violation of these terms
            and grounds for termination.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">
            2. AI-generated fiction
          </h2>
          <p className="mt-2">
            All characters and conversations on Char are AI-generated fiction. Characters
            are not real people, do not have feelings or knowledge, and can produce
            incorrect or inconsistent output. Nothing on Char is professional advice of
            any kind — it is not a substitute for medical, psychological, legal, or
            financial counsel, therapy, or human relationships. If you need real help,
            seek a qualified professional.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">3. Your wellbeing</h2>
          <p className="mt-2">
            Char is entertainment, and it should stay that way. If you are in emotional
            distress, at risk of harming yourself, or not in a state of mind to engage
            with fictional adult content, step away from the platform. Support is
            available at{" "}
            <a
              href={settings.helplineUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-foreground underline underline-offset-4"
            >
              {settings.helplineText}
            </a>
            . Talking to a real person helps.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">
            4. Acceptable use and the law
          </h2>
          <p className="mt-2">
            You agree to comply with the laws of your government and jurisdiction while
            using Char, and Char operates in respect of applicable law. Illegal content
            and conduct are prohibited. Without limiting that, you may not use Char to
            create, request, or share content that sexualizes minors in any form (real,
            fictional, or AI-generated), content that depicts or promotes non-consensual
            acts against real people, or content that harasses, defames, or impersonates
            real individuals. Char is not a haven for illegal or abusive content, and we
            act on reports.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">5. Your account</h2>
          <p className="mt-2">
            You are responsible for your account and for keeping your credentials safe.
            Accounts determined to belong to users under 18 are locked out of the
            platform. We may suspend or terminate accounts that violate these terms.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">6. Reporting</h2>
          <p className="mt-2">
            To report content or conduct that violates these terms, contact the operators
            through the support channel linked in the footer. Reports are reviewed and
            acted upon.
          </p>
        </section>
      </div>

      <p className="mt-10 text-xs text-muted-foreground">
        <Link href="/" className="underline underline-offset-4 hover:text-foreground">
          ← Back to Char
        </Link>
      </p>
    </main>
  );
}
