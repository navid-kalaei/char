/** "● ● ● {name} is writing…" shown while a reply streams, aligned with the
 * character turns' thread column. */
export function TypingIndicator({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-3 pl-11 text-xs italic text-muted-foreground">
      <span className="flex items-center gap-1" aria-hidden>
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-200ms]" />
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-100ms]" />
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em" />
      </span>
      {name} is writing…
    </div>
  );
}
