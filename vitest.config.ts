import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/src/**/*.test.ts",
      "apps/**/src/**/*.test.ts",
      "servers/**/src/**/*.test.ts",
    ],
    environment: "node",
    // Never hit the network in tests. A provider that tries to fetch will fail
    // loudly rather than silently consuming quota and making the suite flaky.
    env: { AI_AGENT_TEST: "1" },
  },
});
