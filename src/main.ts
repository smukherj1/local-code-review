#!/usr/bin/env node
import { runCli } from "./cli/index.js";

process.exitCode = await runCli(process.argv, {
	stdout: process.stdout,
	stderr: process.stderr,
	cwd: process.cwd(),
});
