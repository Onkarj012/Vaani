import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// SPEED_SOURCE is the checkout to measure, so one copy of this test can time both a PR and main.
const source = resolve(process.env.SPEED_SOURCE ?? ".");

export default defineConfig({
  resolve: {
    alias: {
      "@shared": resolve(source, "src/shared"),
      "@main": resolve(source, "src/main"),
      electron: resolve("tests/__mocks__/electron.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/speed/*.speed.ts"],
    testTimeout: 60_000,
    // In test mode Vaani skips its own waits, which would hide them from the number.
    env: { NODE_ENV: "production" },
  },
});
