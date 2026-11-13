import type { Metadata } from "next";
import { Page, PageTitle } from "@/components/page";
import { PublicShell } from "@/components/public-shell";

export const metadata: Metadata = {
  title: "Privacy — Char",
  description: "What Char keeps, and what a private chat doesn’t.",
};

/**
 * The privacy page: what a private chat encrypts, what it doesn't, and what a
 * lost passphrase means. The one-line promise is the spec's truthful sentence
 * (private-encrypted-chats.md §7.4) — keep them in step. Static copy, so no
 * `force-dynamic`. Deliberately NOT in sitemap.ts yet (decided at close-out).
 */
export default function PrivacyPage() {
  return (
    <PublicShell>
      <Page width="3xl" className="px-4 sm:py-12">
        <PageTitle>Privacy</PageTitle>
        <div className="mt-8 space-y-8 text-sm leading-relaxed text-muted-foreground">
          {/* #memory: every "Why?" in a private chat links here
              (PRIVACY_MEMORY_PATH, lib/app-urls.ts) — keep the id if this moves. */}
          <section id="memory" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">
              Private chats and long-term memory
            </h2>
            <p className="mt-2">
              Private chats don’t use long-term memory. Your character follows the recent
              conversation as usual, but in a very long chat it will stop remembering the
              earliest parts.
            </p>
            <p className="mt-2">
              Memory works by keeping summaries and searchable copies of a chat on our servers.
              A private chat keeps none of those.
            </p>
          </section>

          <section id="encrypted" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">What a private chat encrypts</h2>
            <p className="mt-2">
              Your private chats are stored encrypted with a key only you hold. We cannot read them,
              recover them, or hand them over. While a reply is being generated, the model and its
              host see that conversation’s text in memory and nothing is written. We keep only billing
              metadata.
            </p>
            <p className="mt-2">
              “Only you hold” has limits, covered below. Char’s own server also holds the
              conversation in memory for the duration of each reply, because it has to pass the text
              to the model. It is not written to storage, logs or traces.
            </p>
            <p className="mt-2">
              Message text, alternative replies (swipes), chat titles and chat notes are encrypted in
              your browser with AES-256-GCM before they are sent to us. The key that does it is itself
              locked by a key derived from your passphrase (PBKDF2-SHA-256, 600,000 rounds) and, as a
              backup, by your recovery key. Your passphrase and recovery key never leave your
              browser, so Char never has the key.
            </p>
          </section>

          <section id="not-hidden" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">What is not hidden</h2>
            <p className="mt-2">Encryption covers what was said, not the fact that a chat exists. We can still see:</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>which character a private chat is with, and when it was created and last used;</li>
              <li>how many messages it has, when each was sent, and who sent it (you or the character);</li>
              <li>how long each message is (the size of the encrypted text), and a little about it from reply length and timing;</li>
              <li>which model replied, and what each reply cost;</li>
              <li>your IP address, as with any request;</li>
              <li>
                your character card, persona and lorebook themselves. They are ordinary records, not
                part of the encrypted chat, and what a card or persona says reaches the model along
                with the conversation.
              </li>
            </ul>
          </section>

          <section id="web-app" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">The limits of doing this in a web page</h2>
            <p className="mt-2">
              The encryption runs in your browser as code that Char serves. That means you are trusting
              that code each time you load it. A compromised or malicious update to Char, a hostile
              browser extension, or any third-party script running on the site could read a chat while
              it is unlocked, and could take your passphrase as you type it.
            </p>
            <p className="mt-2">
              Your keys stay in this browser, in memory and in browser storage, until it locks (you
              choose how long under Settings → Privacy, or lock it yourself). Anyone using your
              unlocked browser can read your private chats.
            </p>
          </section>

          <section id="passphrase" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">Lose both, lose the chats</h2>
            <p className="mt-2">
              Because we never hold your key, we cannot reset your passphrase. If you forget your
              passphrase, your recovery key unlocks your chats so you can set a new one. If you lose
              both, your private chats cannot be recovered by anyone, including us.
            </p>
          </section>

          <section id="make-private" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">Making an existing chat private</h2>
            <p className="mt-2">
              A chat that started as a normal chat was readable on our servers until you made it
              private. Making it private stores an encrypted copy and then deletes the readable
              original, along with the memory we built from it. Some earlier traces of it remain:
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>diagnostic records of earlier replies, for up to 30 days;</li>
              <li>backups made before that day, until they are rotated;</li>
              <li>
                if you had published the chat, the published copy is taken down but a hidden copy of
                what was published is kept, as with any removed publication;
              </li>
              <li>
                images made in the chat and the prompts used to make them, unless you choose to delete
                them too. Image requests that were blocked are kept as a moderation record.
              </li>
            </ul>
          </section>

          <section id="pass" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">When your Private pass ends</h2>
            <p className="mt-2">
              Nothing is deleted and nothing is decrypted. Your private chats stay encrypted and you
              can still read them, copy one to a normal chat, publish a copy or delete them. You
              can’t continue them or start new ones until you renew.
            </p>
            <p className="mt-2">
              Deleting a private chat removes it from your account. Its encrypted contents, which we
              cannot read, are not erased from our database at that moment.
            </p>
          </section>

          <section id="own-key" className="scroll-mt-20">
            <h2 className="text-lg font-semibold text-foreground">If you use your own provider key</h2>
            <p className="mt-2">
              With your own API key, the reply is generated by the provider you chose, under that
              provider’s own retention rules, not ours. Private chats can’t promise anything about
              what your provider keeps.
            </p>
          </section>
        </div>
      </Page>
    </PublicShell>
  );
}
