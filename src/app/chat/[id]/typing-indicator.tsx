import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

/** The character's avatar + an animated three-dot bubble shown while a reply streams. */
export function TypingIndicator({ avatarPath, name }: { avatarPath: string; name: string }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar className="h-8 w-8">
        <AvatarImage src={avatarPath} alt={name} />
        <AvatarFallback>{name.slice(0, 2).toUpperCase()}</AvatarFallback>
      </Avatar>
      <div className="flex items-center gap-1 rounded-2xl border border-border/60 bg-chat-char-bg px-4 py-2.5 text-sm text-muted-foreground shadow-xs">
        <span className="sr-only">{name} is typing</span>
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-200ms]" />
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em [animation-delay:-100ms]" />
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-chat-em" />
      </div>
    </div>
  );
}
