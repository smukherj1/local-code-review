import { execFile } from "node:child_process";
import {
	access,
	constants,
	mkdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Command } from "commander";
import skillMarkdown from "../../skill/SKILL.md" with { type: "text" };
import type { TextSink } from "../shared/index.js";

/** Subset of CLI dependencies needed by `lcr skill *` subcommands. */
export type SkillCliDeps = {
	/** Standard output: printed skill content or installed path confirmations. */
	readonly stdout: TextSink;
	/** Standard error: diagnostic notices when no agents are detected. */
	readonly stderr: TextSink;
	/** Process environment (`HOME`, `USERPROFILE`, `PATH`). */
	readonly env: Readonly<Record<string, string | undefined>>;
	/** Current working directory, used by `--project` to locate the git repo root. */
	readonly cwd: string;
};

/** Supported coding agents for `lcr skill install` (PRD A2, §13.2). */
export type Agent = "claude-code" | "codex" | "antigravity" | "pi";

/** Detection criteria and provisional skill install directories for one agent (DESIGN §8). */
export type AgentSkillPaths = {
	/** Config directory names (relative to `HOME`) and executable names on `PATH` that indicate the agent is installed. */
	readonly detect: {
		/** Directories under `HOME` whose presence indicates the agent is installed. */
		readonly configDirs: readonly string[];
		/** Binary names on `PATH` whose presence indicates the agent is installed. */
		readonly binaries: readonly string[];
	};
	/** User-wide skills directory relative to `HOME` (provisional until M17 verification). */
	readonly userDir: string;
	/** Project-wide skills directory relative to the repository root (provisional until M17 verification). */
	readonly projectDir: string;
};

/**
 * HTML comment marker embedded in `skill/SKILL.md`.
 * `lcr skill install` only overwrites an existing `SKILL.md` if it carries this marker (DESIGN §8).
 */
export const SKILL_MARKER = "<!-- lcr-managed-skill -->";

/**
 * Bundled text of `skill/SKILL.md`, shared by `lcr skill print` and `lcr skill install`
 * so the two outputs can never drift apart (PRD A1–A3, DESIGN §8).
 */
export const SKILL_CONTENT: string = skillMarkdown;

/**
 * Provisional per-agent detection rules and skills directories (PRD §13.2, DESIGN §8).
 * Paths are relative to `HOME` (`userDir`) or the repository root (`projectDir`).
 */
export const AGENT_SKILL_DIRS: Readonly<Record<Agent, AgentSkillPaths>> = {
	"claude-code": {
		detect: {
			configDirs: [".claude"],
			binaries: ["claude"],
		},
		userDir: ".claude/skills",
		projectDir: ".claude/skills",
	},
	codex: {
		detect: {
			configDirs: [".codex"],
			binaries: ["codex"],
		},
		userDir: ".codex/skills",
		projectDir: ".agents/skills",
	},
	antigravity: {
		detect: {
			configDirs: [".gemini"],
			binaries: ["agy", "antigravity"],
		},
		userDir: ".gemini/config/skills",
		projectDir: ".agents/skills",
	},
	pi: {
		detect: {
			configDirs: [".pi"],
			binaries: ["pi"],
		},
		userDir: ".pi/agent/skills",
		projectDir: ".agents/skills",
	},
};

/** Ordered list of all supported agent identifiers. */
const SUPPORTED_AGENTS: readonly Agent[] = [
	"claude-code",
	"codex",
	"antigravity",
	"pi",
];

/** Relative path appended to each agent's skills directory when installing the lcr skill. */
const SKILL_RELATIVE_FILE = path.join("lcr", "SKILL.md");

const execFileAsync = promisify(execFile);

/**
 * Registers the `lcr skill` subcommands (`print` and `install`) on the root commander program.
 *
 * @param program - Root commander `Command` instance.
 * @param deps - Injected CLI dependencies (streams, env, cwd).
 * @param setExitCode - Callback recording the command's numeric exit status.
 */
export function registerSkillCommands(
	program: Command,
	deps: SkillCliDeps,
	setExitCode: (code: number) => void,
): void {
	const skill = program
		.command("skill")
		.description("Print or install the lcr Agent Skill");

	skill
		.command("print")
		.description(
			"Print the Agent Skill Markdown to stdout (for pasting into AGENTS.md or CLAUDE.md)",
		)
		.action(() => {
			deps.stdout.write(SKILL_CONTENT);
			setExitCode(0);
		});

	skill
		.command("install")
		.description("Install the Agent Skill for detected or selected agents")
		.option(
			"--project",
			"Install into the current repository (.claude/skills/ and .agents/skills/)",
			false,
		)
		.option(
			"--agent <name>",
			`Install only for one agent (${SUPPORTED_AGENTS.join(", ")})`,
		)
		.action(async (opts: { project: boolean; agent?: string }) => {
			setExitCode(await runSkillInstall(deps, opts));
		});
}

/**
 * Executes `lcr skill install [--project] [--agent <name>]`.
 *
 * Resolves the target `lcr/SKILL.md` paths, verifies every existing target carries
 * `SKILL_MARKER` before modifying any file, and writes `SKILL_CONTENT`.
 *
 * @param deps - Injected CLI dependencies.
 * @param opts - Parsed `--project` and `--agent` flags.
 * @returns Exit code `0` on success.
 * @throws {Error} On unknown agent name, `--project` outside a git repo, or an unmanaged existing file.
 */
async function runSkillInstall(
	deps: SkillCliDeps,
	opts: { project: boolean; agent?: string },
): Promise<number> {
	const selectedAgent =
		opts.agent !== undefined ? parseAgentName(opts.agent) : null;

	const targetFiles = opts.project
		? await resolveProjectTargets(deps.cwd, deps.env, selectedAgent)
		: await resolveUserTargets(deps.env, selectedAgent);

	if (targetFiles.length === 0) {
		deps.stderr.write(
			"lcr: no supported agents detected. Use --agent <name>, --project, or `lcr skill print`.\n",
		);
		return 0;
	}

	// Verify all targets before writing so an unmanaged file aborts cleanly without partial writes.
	for (const filePath of targetFiles) {
		await assertSafeToWrite(filePath);
	}

	for (const filePath of targetFiles) {
		try {
			await mkdir(path.dirname(filePath), { recursive: true });
			await writeFile(filePath, SKILL_CONTENT, "utf8");
		} catch (error) {
			throw new Error(`failed to write skill file ${filePath}`, {
				cause: error,
			});
		}
		deps.stdout.write(`Installed skill: ${filePath}\n`);
	}

	return 0;
}

/** Validates `--agent <name>` against `SUPPORTED_AGENTS`. */
function parseAgentName(raw: string): Agent {
	if ((SUPPORTED_AGENTS as readonly string[]).includes(raw)) {
		return raw as Agent;
	}
	throw new Error(
		`unknown agent "${raw}". Supported agents: ${SUPPORTED_AGENTS.join(", ")}.`,
	);
}

/** Resolves deduplicated project-level `lcr/SKILL.md` paths inside the current git repo. */
async function resolveProjectTargets(
	cwd: string,
	env: Readonly<Record<string, string | undefined>>,
	agent: Agent | null,
): Promise<string[]> {
	const repoRoot = await resolveGitTopLevel(cwd, env);
	const agents = agent !== null ? [agent] : SUPPORTED_AGENTS;
	const uniqueDirs = new Set<string>();
	for (const name of agents) {
		uniqueDirs.add(AGENT_SKILL_DIRS[name].projectDir);
	}
	return [...uniqueDirs].map((dir) =>
		path.join(repoRoot, dir, SKILL_RELATIVE_FILE),
	);
}

/** Resolves deduplicated user-level `lcr/SKILL.md` paths under `HOME`. */
async function resolveUserTargets(
	env: Readonly<Record<string, string | undefined>>,
	agent: Agent | null,
): Promise<string[]> {
	const homeDir = resolveHomeDir(env);
	const agents =
		agent !== null ? [agent] : await detectInstalledAgents(homeDir, env);
	const uniqueDirs = new Set<string>();
	for (const name of agents) {
		uniqueDirs.add(AGENT_SKILL_DIRS[name].userDir);
	}
	return [...uniqueDirs].map((dir) =>
		path.join(homeDir, dir, SKILL_RELATIVE_FILE),
	);
}

/** Returns all supported agents detected via `HOME` config directories or `PATH` binaries. */
async function detectInstalledAgents(
	homeDir: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<Agent[]> {
	const pathDirs = splitPathEnv(env.PATH);
	const detected: Agent[] = [];
	for (const agent of SUPPORTED_AGENTS) {
		const rules = AGENT_SKILL_DIRS[agent].detect;
		const hasConfig = await anyPathExists(
			rules.configDirs.map((dir) => path.join(homeDir, dir)),
		);
		if (hasConfig) {
			detected.push(agent);
			continue;
		}
		const hasBinary = await anyBinaryOnPath(rules.binaries, pathDirs);
		if (hasBinary) {
			detected.push(agent);
		}
	}
	return detected;
}

/**
 * Verifies that `filePath` either does not exist or contains `SKILL_MARKER`.
 * Throws an Error naming `filePath` if an unmanaged file already exists there.
 */
async function assertSafeToWrite(filePath: string): Promise<void> {
	let existing: string;
	try {
		existing = await readFile(filePath, "utf8");
	} catch (error) {
		if (isNotFoundError(error)) {
			return;
		}
		throw new Error(`failed to inspect existing skill file ${filePath}`, {
			cause: error,
		});
	}

	if (!existing.includes(SKILL_MARKER)) {
		throw new Error(
			`refusing to overwrite existing unmanaged skill file: ${filePath} (missing marker ${SKILL_MARKER})`,
		);
	}
}

/** Resolves the git top-level directory for `--project`, using `GIT_OPTIONAL_LOCKS=0` (C1). */
async function resolveGitTopLevel(
	cwd: string,
	env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
	try {
		const { stdout } = await execFileAsync(
			"git",
			["rev-parse", "--show-toplevel"],
			{
				cwd,
				env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
			},
		);
		const topLevel = stdout.trim();
		if (topLevel.length === 0) {
			throw new Error("git returned an empty repository root");
		}
		return topLevel;
	} catch (error) {
		throw new Error("not inside a git repository (required for --project)", {
			cause: error,
		});
	}
}

/** Resolves the user's home directory from `env.HOME` / `env.USERPROFILE` or `os.homedir()`. */
function resolveHomeDir(
	env: Readonly<Record<string, string | undefined>>,
): string {
	const fromEnv = env.HOME ?? env.USERPROFILE;
	return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : os.homedir();
}

/** Splits a `PATH` environment variable into non-empty directory entries. */
function splitPathEnv(rawPath: string | undefined): string[] {
	if (rawPath === undefined || rawPath.length === 0) {
		return [];
	}
	return rawPath.split(path.delimiter).filter((entry) => entry.length > 0);
}

/** Returns `true` if any of `paths` exists on disk. */
async function anyPathExists(paths: readonly string[]): Promise<boolean> {
	for (const candidate of paths) {
		try {
			await access(candidate, constants.F_OK);
			return true;
		} catch {
			// Ignore missing entries.
		}
	}
	return false;
}

/** Returns `true` if any executable in `binaries` is found in `pathDirs`. */
async function anyBinaryOnPath(
	binaries: readonly string[],
	pathDirs: readonly string[],
): Promise<boolean> {
	for (const dir of pathDirs) {
		for (const binary of binaries) {
			try {
				await access(path.join(dir, binary), constants.X_OK);
				return true;
			} catch {
				// Continue scanning PATH.
			}
		}
	}
	return false;
}

/** Reports whether an fs error is `ENOENT`. */
function isNotFoundError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		(error as { code?: unknown }).code === "ENOENT"
	);
}
