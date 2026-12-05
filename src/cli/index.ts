import { Command } from "commander";
import packageJson from "../../package.json" with { type: "json" };

/**
 * Runs the lcr CLI with the given argv vector.
 *
 * @param argv - Process argument vector (typically `process.argv`).
 * @returns Exit code (0 on success).
 */
export async function runCli(argv: string[]): Promise<number> {
	const program = buildProgram();

	// Bare `lcr` prints help and exits 0 without starting a server (W8).
	if (argv.length <= 2) {
		program.outputHelp();
		return 0;
	}

	await program.parseAsync(argv);
	return 0;
}

/**
 * Constructs the root commander program for `lcr`.
 */
function buildProgram(): Command {
	const program = new Command();

	program
		.name("lcr")
		.version(packageJson.version)
		.description("Local code review. Run `lcr server start` to begin.");

	const serverCmd = program
		.command("server")
		.description("Manage the local review server");

	serverCmd
		.command("start")
		.description("Start the review server for this Workspace")
		.option("--no-open-browser", "Do not open the browser automatically")
		.action(() => {
			throw new Error("lcr server start is not implemented yet");
		});

	return program;
}
