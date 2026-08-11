// Route-level skeleton: near-black stage + the 350px rail, so the studio's
// silhouette paints before the data lands.

export default function StudioLoading() {
  return (
    <div className="flex h-dvh w-full flex-col">
      <div className="h-12 flex-none animate-pulse border-b bg-card/40" />
      <div className="flex min-h-0 flex-1">
        <div className="hidden min-w-0 flex-1 animate-pulse bg-black/80 lg:block" />
        <div className="w-full animate-pulse border-l bg-card/30 lg:w-[350px]" />
      </div>
    </div>
  );
}
