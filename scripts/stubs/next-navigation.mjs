// Test-harness stub for `next/navigation` — same rationale as next-headers.mjs:
// importing a module that reaches it must not blow up a suite at import time.
//
// `redirect`/`permanentRedirect`/`notFound` throw here exactly as they do in
// Next (they signal by throwing), so a suite that actually hits one sees the
// control-flow it would see in the app rather than a silent fall-through. The
// read-only hooks throw too: there is no router outside a request.
const signal = (name) => () => {
  throw new Error(
    `next/navigation ${name}() was called under the script loader ` +
      `(scripts/ts-register.mjs) — there is no request to navigate. Drive the ` +
      `page over HTTP if you mean to assert its redirect/404.`,
  );
};

export const redirect = signal("redirect");
export const permanentRedirect = signal("permanentRedirect");
export const notFound = signal("notFound");
export const forbidden = signal("forbidden");
export const unauthorized = signal("unauthorized");
export const useRouter = signal("useRouter");
export const usePathname = signal("usePathname");
export const useSearchParams = signal("useSearchParams");
export const useParams = signal("useParams");
export const useSelectedLayoutSegment = signal("useSelectedLayoutSegment");
export const useSelectedLayoutSegments = signal("useSelectedLayoutSegments");
export const RedirectType = { push: "push", replace: "replace" };
