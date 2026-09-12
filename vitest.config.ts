import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // The bridge tests bind real ports; running files in parallel would race for them
    // and for the shared-bridge owner/client handoff.
    fileParallelism: false,
    testTimeout: 15_000,
    // CI runs this tag and its complement on separate machines; local npm test
    // still runs everything, with bridge/port isolation unchanged.
    tags: [{ name: "director-capture" }],
  },
});
