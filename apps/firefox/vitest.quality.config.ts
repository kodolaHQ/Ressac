import { defineConfig } from "vitest/config";

// Journeys drive the real app with real accounts, one at a time. The global setup checks the build carries package.json's version.
export default defineConfig({ test: { include: ["quality/**/*.quality.ts"], globalSetup: ["e2e/global-setup.ts"], maxWorkers: 1, testTimeout: 15 * 60_000, hookTimeout: 5 * 60_000 } });
