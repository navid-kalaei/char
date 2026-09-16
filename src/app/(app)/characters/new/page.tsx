import { BlankCharacterEditor } from "./character-creator";
import { CreatorChrome } from "../creator-chrome";

export const dynamic = "force-dynamic";

// Auth/18+/onboarding inherited from the (app) layout — no new gating decision.
//
// The BLANK full editor — Spark's "Write it yourself" peer door: every field by hand,
// nothing generated. The editor component keeps the wide two-column form it
// has always been.
export default function BlankCharacterPage() {
  return (
    <CreatorChrome wide>
      <BlankCharacterEditor />
    </CreatorChrome>
  );
}
