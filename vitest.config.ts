import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["src/**/*.test.{ts,tsx}", "tests/integration/**/*.test.ts"],
		// Bundles the CLI once for the real-socket integration tests.
		globalSetup: ["tests/helpers/build-cli.ts"],
		testTimeout: 30000,
	},
});
