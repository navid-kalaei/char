import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Behavior/unit tests for client hooks + components (jsdom). The DB-backed and
// HTTP-e2e suites stay as the standalone node scripts under scripts/ (run via the
// test:* npm scripts) — this harness only covers the React layer those can't reach.
export default defineConfig({
  plugins: [react()],
  resolve: {
    // Mirror tsconfig's `@/*` → src/* so test imports match app imports.
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    // Explicit imports from "vitest" in each test (no ambient globals) so tsc +
    // eslint stay happy without extra type/global config.
    globals: false,
  },
});
