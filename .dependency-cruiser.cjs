/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
	forbidden: [
		{
			name: "no-circular",
			severity: "error",
			comment: "Circular dependencies are not allowed in src/.",
			from: { path: "^src/" },
			to: { circular: true },
		},
		{
			name: "main-boundaries",
			severity: "error",
			comment: "src/main.ts may only import src/cli.",
			from: { path: "^src/main\\.ts$" },
			to: {
				path: "^src/",
				pathNot: "^src/cli/",
			},
		},
		{
			name: "store-boundaries",
			severity: "error",
			comment: "src/store may only import src/store.",
			from: { path: "^src/store/" },
			to: {
				path: "^src/",
				pathNot: "^src/store/",
			},
		},
		{
			name: "cli-boundaries",
			severity: "error",
			comment: "src/cli may only import src/cli or src/store.",
			from: { path: "^src/cli/" },
			to: {
				path: "^src/",
				pathNot: "^src/(cli|store)/",
			},
		},
		{
			name: "extension-boundaries",
			severity: "error",
			comment: "src/extension may only import src/extension or src/store.",
			from: { path: "^src/extension/" },
			to: {
				path: "^src/",
				pathNot: "^src/(extension|store)/",
			},
		},
		{
			name: "extension-pure-no-vscode",
			severity: "error",
			comment:
				"Pure extension mapping and reconciliation modules must not depend on vscode.",
			from: { path: "^src/extension/(mapping|reconcile)\\.ts$" },
			to: { path: "^vscode$" },
		},
	],
	options: {
		doNotFollow: {
			path: "node_modules",
		},
		tsPreCompilationDeps: true,
		tsConfig: {
			fileName: "tsconfig.json",
		},
	},
};
