import { Page, PageTitle } from "@/components/page";
import type { Metadata } from "next";
import Link from "next/link";
import { readAdminSettings } from "@/lib/settings/settings";
import { MICRO_PER_USD } from "@/lib/billing/usage-pricing";
import { REFUND_FLOOR_MICRO, REFUND_WINDOW_DAYS } from "@/lib/billing/refund-policy";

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
    <Page width="3xl" className="px-4 sm:py-12">
      <PageTitle>Terms of Service</PageTitle>
      <p className="mt-2 text-sm text-muted-foreground">
        Char — AI character chat for adults. Last updated October 2026.
      </p>

      <div className="mt-8 space-y-8 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="text-lg font-semibold text-foreground">1. 18+ eligibility</h2>
          <p className="mt-2">
            Char is an adults-only platform. You must be at least 18 years old (or the age of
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

        {/* #safety: the chat room's AI-disclosure line links here (SAFETY_HREF,
            components/ai-disclosure.tsx) — keep the id if this section moves.
            scroll-mt clears the 56px app header on a hash jump. */}
        <section id="safety" className="scroll-mt-20">
          <h2 className="text-lg font-semibold text-foreground">3. Your wellbeing</h2>
          <p className="mt-2">
            Char is entertainment, and it should stay that way. If you are in emotional
            distress, at risk of harming yourself, or not in the right headspace, step
            away from the platform. Support is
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

        {/* ── Community additions (slice 3, 2026-07-27). Drafted in-house and
            shipped WITHOUT counsel review — an owner-accepted risk recorded in
            docs/architecture/community.md §11; revisit when revenue
            justifies counsel. Four things a user must be told BEFORE they can
            publish: what license they grant, that published work is remixable
            forever, that deletion leaves an attributed record, and that
            anonymity is public-facing only (3c — the 4a anonymous toggle's
            inline copy must match that paragraph). ── */}
        <section>
          <h2 className="text-lg font-semibold text-foreground">
            5. Publishing to the community
          </h2>
          <p className="mt-2">
            Char is private by default. Nothing you write, generate, or upload becomes
            public unless you explicitly publish it, and every publish is confirmed
            through a dialog that shows exactly what will be visible.
          </p>
          <p className="mt-2">
            <strong className="font-medium text-foreground">The license you grant.</strong>{" "}
            You keep ownership of what you create. When you publish something, you grant
            Char a worldwide, non-exclusive, royalty-free licence to host, store, copy,
            display, and distribute it as part of operating the platform, and you grant
            other users the right to view it and to use the features Char offers on it —
            copying a published persona into their own, forking a published chat,
            remixing a published character. This licence exists so the product can
            function; it does not transfer ownership and does not permit Char to sell
            your work as a standalone product.
          </p>
          <p className="mt-2">
            <strong className="font-medium text-foreground">
              Published work is remixable, and derivatives are permanent.
            </strong>{" "}
            Copies, forks, and remixes that other users make are theirs. They do not
            disappear when you delete the original, and you cannot revoke them. If you
            are not comfortable with that, do not publish.
          </p>
          <p className="mt-2">
            <strong className="font-medium text-foreground">
              Deletion leaves a record.
            </strong>{" "}
            Deleting published content removes the content itself, but its public page
            remains as a marker showing that something was there, who published it, and
            that it was removed — so conversations, forks, and lineage that depend on it
            keep working. Deleting your account removes your content the same way and
            drops your name from those markers. Published version history is never
            rewritten: a version someone else is using stays available to them.
          </p>
          <p className="mt-2">
            <strong className="font-medium text-foreground">
              Anonymous means anonymous to the public, not to Char.
            </strong>{" "}
            Where Char offers the option to publish without attribution, that hides your
            identity from other users only. Anonymous publications remain linked to your
            account on our side, go through the same automated screening and human
            moderation as attributed content, and we can identify the publisher when
            moderating or when the law requires it — for example in response to a valid
            legal request.
          </p>
          <p className="mt-2">
            Public content is screened automatically before it is published, and
            published images must have been generated on Char. A screen that refuses your
            content is not a judgement about you, and you can edit and try again.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">6. Your account</h2>
          <p className="mt-2">
            You are responsible for your account and for keeping your credentials safe.
            Accounts determined to belong to users under 18 are locked out of the
            platform. We may suspend or terminate accounts that violate these terms.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">7. Prepaid credit</h2>
          <p className="mt-2">
            Char is prepaid: you top up a balance and it is metered down as you use the
            service. There is no subscription. Credit you purchased can be refunded, on
            request, to the payment method you bought it with — never to a different card
            or account. Bonus credit, promotional credit and credit granted as a courtesy
            is not refundable. Refunds are limited to what you purchased minus what you
            have used, to purchases made within the last {REFUND_WINDOW_DAYS} days, and to
            amounts of at least ${REFUND_FLOOR_MICRO / MICRO_PER_USD} (the card network
            keeps its fee on a refund). Crypto top-ups are refunded case by case. You can
            request a refund when you delete your account, or by replying to any receipt
            email; a person handles each request.
          </p>
          <p id="unlocks" className="mt-2 scroll-mt-20">
            Some characters are paid. Unlocking one is a single charge taken from the
            credit you purchased (bonus and promotional credit cannot be used), and it
            gives you a personal, non-transferable licence to use that character on Char,
            in every version, for as long as it is offered; it is not a sale, and the
            character stays the property of its creator. Messages with an unlocked
            character are metered like any other. You may edit or remix an unlocked
            character for your own use, but not publish or redistribute it. Because access
            starts at once, you are asked to agree that your 14-day right of withdrawal
            ends when you unlock. A refund of an unlock is returned to your Char balance
            and removes the unlock; if the payment that funded an unlock is refunded to
            your card or disputed, the unlock is removed as well.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">8. Reporting</h2>
          <p className="mt-2">
            Every piece of public content carries a report control in its ⋯ menu. Reports
            are reviewed by a person: content reported as involving a minor or as
            non-consensual is reviewed within 24 hours, everything else within 72. You
            can also contact the operators through the support channel linked in the
            footer. We remove content that violates these terms and may suspend or
            terminate the accounts responsible.
          </p>
        </section>
      </div>

      <p className="mt-10 text-xs text-muted-foreground">
        <Link href="/" className="underline underline-offset-4 hover:text-foreground">
          ← Back to Char
        </Link>
      </p>
    </Page>
  );
}
