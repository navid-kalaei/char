import { requireAdmin } from "@/lib/auth/current-user";
import { loadImageCatalog } from "@/lib/images/image-catalog";
import { listFlowRuns } from "@/lib/prompts/flow-playground";
import { FlowPlaygroundView } from "./flow-playground-view";

export const dynamic = "force-dynamic";

// /admin/prompts/flows — the flow playground (slice 2): run a real multi-stage
// pipeline on saved prompt versions, baseline (active) vs edited (latest), and
// see how a prompt edit propagates into downstream stages. Behind requireAdmin
// (admin + 2FA) here and in admin/layout.tsx; the run routes re-check.
export default async function AdminPromptFlowsPage() {
  await requireAdmin();
  const [catalog, runs] = await Promise.all([loadImageCatalog(), listFlowRuns(10)]);
  // Rule 7: null = no catalog configured, which is not "no enabled models".
  const imageModels = catalog?.catalog
    .filter((m) => m.enabled)
    .map((m) => ({
      id: m.id,
      name: m.name,
      hintTag: m.hintTag,
      costMicroPerImage: m.costMicroPerImage ?? 0,
    })) ?? null;

  return (
    <main className="container mx-auto max-w-list py-10">
      <header className="mb-8 space-y-1">
        <h1 className="text-3xl font-semibold tracking-tight">Flow playground</h1>
        <p className="text-sm text-muted-foreground">
          Run a whole multi-stage flow on the LATEST saved prompt versions and compare it
          against the ACTIVE ones — same inputs, per-stage diffs — to see how an edit to one
          stage changes everything after it. Runs use the dedicated test key; every stage
          also counts as a playground test for the activation gate.
        </p>
      </header>
      <FlowPlaygroundView imageModels={imageModels} initialRuns={runs} />
    </main>
  );
}
