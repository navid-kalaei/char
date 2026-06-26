// Global test setup: jest-dom matchers + auto-cleanup between tests. Imported via
// vitest.config.ts `setupFiles`. We don't enable vitest globals, so RTL's cleanup
// (normally hung off a global afterEach) is wired explicitly here.
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});
