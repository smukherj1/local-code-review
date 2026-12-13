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
			name: "ui-shell-boundaries",
			severity: "error",
			comment:
				"src/ui/shell may only import UI feature folders, UI leaf utilities, or shared.",
			from: { path: "^src/ui/shell/" },
			to: {
				path: "^src/",
				pathNot:
					"^src/(ui/(shell|header|navigation|workspace|file-review|threads|api|highlight|markdown)/|shared/)",
			},
		},
		{
			name: "ui-header-boundaries",
			severity: "error",
			comment:
				"src/ui/header may only import its own folder, UI leaf utilities (api, highlight, markdown), or shared.",
			from: { path: "^src/ui/header/" },
			to: {
				path: "^src/",
				pathNot: "^src/(ui/(header|api|highlight|markdown)/|shared/)",
			},
		},
		{
			name: "ui-navigation-boundaries",
			severity: "error",
			comment:
				"src/ui/navigation may only import its own folder, UI leaf utilities (api, highlight, markdown), or shared.",
			from: { path: "^src/ui/navigation/" },
			to: {
				path: "^src/",
				pathNot: "^src/(ui/(navigation|api|highlight|markdown)/|shared/)",
			},
		},
		{
			name: "ui-threads-boundaries",
			severity: "error",
			comment:
				"src/ui/threads may only import its own folder, UI leaf utilities (api, highlight, markdown), or shared.",
			from: { path: "^src/ui/threads/" },
			to: {
				path: "^src/",
				pathNot: "^src/(ui/(threads|api|highlight|markdown)/|shared/)",
			},
		},
		{
			name: "ui-workspace-boundaries",
			severity: "error",
			comment:
				"src/ui/workspace may only import its own folder, src/ui/threads, UI leaf utilities (api, highlight, markdown), or shared.",
			from: { path: "^src/ui/workspace/" },
			to: {
				path: "^src/",
				pathNot:
					"^src/(ui/(workspace|threads|api|highlight|markdown)/|shared/)",
			},
		},
		{
			name: "ui-file-review-boundaries",
			severity: "error",
			comment:
				"src/ui/file-review may only import its own folder, src/ui/threads, UI leaf utilities (api, highlight, markdown), or shared.",
			from: { path: "^src/ui/file-review/" },
			to: {
				path: "^src/",
				pathNot:
					"^src/(ui/(file-review|threads|api|highlight|markdown)/|shared/)",
			},
		},
		{
			name: "ui-leaf-utilities-boundaries",
			severity: "error",
			comment:
				"UI leaf utilities (api, highlight, markdown) may not import UI feature folders.",
			from: { path: "^src/ui/(api|highlight|markdown)/" },
			to: {
				path: "^src/ui/(shell|header|navigation|workspace|file-review|threads)/",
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
