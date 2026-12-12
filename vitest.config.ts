import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "jsdom",
    setupFiles: ["tests/setup.ts"],
    include: ["tests/**/*.test.ts"],
    // Each test file still gets its own jsdom, but only one document per
    // worker is created instead of one per file-module load. The default pool
    // was re-creating jsdom for every file and spending most of the run there.
    pool: "vmThreads",
  },
});
