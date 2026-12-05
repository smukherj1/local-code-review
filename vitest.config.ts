import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// Bundles the CLI once for the real-socket integration tests.
		globalSetup: ["tests/helpers/build-cli.ts"],
		testTimeout: 30000,
		projects: [
			{
				test: {
					name: "node",
					environment: "node",
					include: [
						"src/**/*.test.ts",
						"!src/ui/**",
						"tests/integration/**/*.test.ts",
					],
				},
			},
			{
				plugins: [react()],
				test: {
					name: "ui",
					environment: "happy-dom",
					include: ["src/ui/**/*.test.{ts,tsx}"],
				},
			},
		],
	},
});
