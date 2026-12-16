import { defineConfig } from "vitest/config";

// `quality:login` alone (quality/claude-login.setup.ts): never part of a quality run's journeys.
export default defineConfig({ test: { include: ["quality/claude-login.setup.ts"], globalSetup: ["e2e/global-setup.ts"], maxWorkers: 1, hookTimeout: 5 * 60_000 } });
