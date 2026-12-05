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
			comment: "src/main.ts may only import cli or server/main.ts.",
			from: { path: "^src/main\\.ts$" },
			to: {
				path: "^src/",
				pathNot: "^src/(cli/|server/main\\.ts$)",
			},
		},
		{
			name: "server-main-boundaries",
			severity: "error",
			comment: "src/server/main.ts may only import server/* or shared.",
			from: { path: "^src/server/main\\.ts$" },
			to: {
				path: "^src/",
				pathNot: "^src/(server/|shared/)",
			},
		},
		{
			name: "server-http-boundaries",
			severity: "error",
			comment: "src/server/http may only import server/services or shared.",
			from: { path: "^src/server/http/" },
			to: {
				path: "^src/",
				pathNot: "^src/(server/http/|server/services/|shared/)",
			},
		},
		{
			name: "server-services-boundaries",
			severity: "error",
			comment:
				"src/server/services may only import server/review, server/io, server/storage or shared.",
			from: { path: "^src/server/services/" },
			to: {
				path: "^src/",
				pathNot:
					"^src/(server/services/|server/review/|server/io/|server/storage/|shared/)",
			},
		},
		{
			name: "server-review-boundaries",
			severity: "error",
			comment: "src/server/review may only import shared.",
			from: { path: "^src/server/review/" },
			to: {
				path: "^src/",
				pathNot: "^src/(server/review/|shared/)",
			},
		},
		{
			name: "server-review-no-node-builtins",
			severity: "error",
			comment: "src/server/review must remain pure and never import node:*.",
			from: { path: "^src/server/review/" },
			to: { dependencyTypes: ["core"] },
		},
		{
			name: "server-io-boundaries",
			severity: "error",
			comment: "src/server/io may only import shared.",
			from: { path: "^src/server/io/" },
			to: {
				path: "^src/",
				pathNot: "^src/(server/io/|shared/)",
			},
		},
		{
			name: "server-storage-boundaries",
			severity: "error",
			comment: "src/server/storage may only import shared.",
			from: { path: "^src/server/storage/" },
			to: {
				path: "^src/",
				pathNot: "^src/(server/storage/|shared/)",
			},
		},
		{
			name: "server-process-boundaries",
			severity: "error",
			comment: "src/server/process may only import shared.",
			from: { path: "^src/server/process/" },
			to: {
				path: "^src/",
				pathNot: "^src/(server/process/|shared/)",
			},
		},
		{
			name: "cli-boundaries",
			severity: "error",
			comment: "src/cli may only import shared.",
			from: { path: "^src/cli/" },
			to: {
				path: "^src/",
				pathNot: "^src/(cli/|shared/)",
			},
		},
		{
			name: "ui-boundaries",
			severity: "error",
			comment: "src/ui may only import shared.",
			from: { path: "^src/ui/" },
			to: {
				path: "^src/",
				pathNot: "^src/(ui/|shared/)",
			},
		},
		{
			name: "shared-boundaries",
			severity: "error",
			comment: "src/shared may only import shared.",
			from: { path: "^src/shared/" },
			to: {
				path: "^src/",
				pathNot: "^src/shared/",
			},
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
