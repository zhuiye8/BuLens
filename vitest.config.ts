import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@buylens/core": path.resolve(import.meta.dirname, "packages/core/src/index.ts"),
      "@buylens/browser-cdp": path.resolve(import.meta.dirname, "packages/browser-cdp/src/index.ts"),
    },
  },
  test: {
    include: [
      "evals/**/*.test.ts",
      "packages/**/src/**/*.test.ts",
      "packages/**/test/**/*.test.ts",
    ],
    environment: "node",
  },
});
