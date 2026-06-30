/**
 * Plain-language explainer for the THREE ways a lorebook reaches a chat's
 * prompt. The app explained none of these before (roadmap memory doc §7.0 #2);
 * it's reused on the character Lore section, the /lorebooks manager, and the
 * lorebook editor so the vocabulary stays consistent. Pure presentational —
 * a native <details> so it works without any client JS.
 */
export function LorebookBindingPaths({ className }: { className?: string }) {
  return (
    <details className={`rounded-lg border bg-muted/30 px-4 py-3 text-sm ${className ?? ""}`}>
      <summary className="cursor-pointer font-medium text-muted-foreground">
        How does lore get into a chat?
      </summary>
      <ul className="mt-3 space-y-2 text-muted-foreground">
        <li>
          <span className="font-medium text-foreground">🌐 Global</span> — injected into{" "}
          <em>every</em> chat you have. Good for house rules or a shared universe.
        </li>
        <li>
          <span className="font-medium text-foreground">👤 This character</span> — injected only in
          chats with the character it&apos;s attached to. The usual choice — attach it right from the
          character.
        </li>
        <li>
          <span className="font-medium text-foreground">🎭 This persona</span> — injected only when
          a persona that points to it is active, whoever you&apos;re talking to.
        </li>
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">
        In every case, a book&apos;s entries only enter the prompt when their keywords come up in the
        conversation (or if the entry is marked &ldquo;always include&rdquo;).
      </p>
    </details>
  );
}
