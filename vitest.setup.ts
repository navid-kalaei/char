// Global test setup: jest-dom matchers + auto-cleanup between tests. Imported via
// vitest.config.ts `setupFiles`. We don't enable vitest globals, so RTL's cleanup
// (normally hung off a global afterEach) is wired explicitly here.
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom ships no matchMedia, and `useCoarsePointer` reads it through
// useSyncExternalStore on the FIRST render — so any component test that mounts
// a surface with a touch branch dies before its first assertion. Stubbed once,
// here, rather than re-typed per suite: "no coarse pointer" is the desktop
// default every one of those suites wants anyway.
if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList;
}

afterEach(() => {
  cleanup();
});
