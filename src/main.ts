#!/usr/bin/env node
import { runCli } from "./cli/index.js";
import { findRunningServer, startServer } from "./server/main.js";

process.exitCode = await runCli(process.argv, {
	startServer,
	findRunningServer,
	stdout: process.stdout,
	stderr: process.stderr,
	stdin: process.stdin,
	env: process.env,
	cwd: process.cwd(),
});
