import { defineConfig } from "vitest/config";

// Journeys drive the real app with real accounts, one at a time. The global setup checks the dev build carries package.json's version (a packaged pass names its own).
export default defineConfig({ test: { include: ["quality/**/*.quality.ts"], globalSetup: process.env.RESSAC_QUALITY_BUILD === "packaged" ? [] : ["e2e/global-setup.ts"], maxWorkers: 1, testTimeout: 15 * 60_000, hookTimeout: 5 * 60_000 } });
