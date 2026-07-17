// Per-user rate limit for LLM task generation (R12). "Regenerate" is a button that
// spends money per click, so the metered wallet is the hard cost bound but nothing
// caps the request RATE — this is the abuse/infra brake alongside the entitlement +
// wallet gates. Reuses the app's one shared limiter on its OWN bucket, so task
// generations never eat into (or borrow from) the chat allowance.
//
// numEnv (not Number(x)): a typo'd value would be NaN and `> 0` would read the
// window as OFF — the brake silently disabled. A deliberate <= 0 still disables.

import { numEnv } from "@/lib/env-flags";
import { checkRateLimit, type RateResult } from "@/lib/rate-limit";

const PER_MIN = numEnv(process.env.CHAR_LLM_TASK_RATE_PER_MIN, 10);
const PER_DAY = numEnv(process.env.CHAR_LLM_TASK_RATE_PER_DAY, 200);

/** Record-and-check one task generation for `userId`. ok:false (naming the window
 *  that tripped) when the per-minute or per-day budget is exhausted. Fails OPEN. */
export function checkTaskRateLimit(userId: string): Promise<RateResult> {
  return checkRateLimit({ bucket: "llm_task", subject: userId, perMin: PER_MIN, perDay: PER_DAY });
}
