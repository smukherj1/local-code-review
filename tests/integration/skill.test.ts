import { execFile } from "node:child_process";
import {
	access,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { TEST_CLI_PATH } from "../helpers/build-cli.js";
import { assertRepoUntouched, makeRepo } from "../helpers/git-repo.js";

const execFileAsync = promisify(execFile);

/** Absolute path to the single-source Agent Skill Markdown in the repo. */
const REPO_SKILL_PATH = path.resolve(
	import.meta.dirname,
	"../../skill/SKILL.md",
);

/** Runs the bundled `lcr` CLI under Node with controlled `cwd` and `env`. */
async function runLcr(
	args: readonly string[],
	options: {
		cwd: string;
		env: Readonly<Record<string, string | undefined>>;
	},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	try {
		const { stdout, stderr } = await execFileAsync(
			process.execPath,
			[TEST_CLI_PATH, ...args],
			{
				cwd: options.cwd,
				env: options.env as NodeJS.ProcessEnv,
			},
		);
		return { exitCode: 0, stdout, stderr };
	} catch (error) {
		const err = error as {
			code?: number;
			stdout?: string;
			stderr?: string;
		};
		return {
			exitCode: typeof err.code === "number" ? err.code : 1,
			stdout: err.stdout ?? "",
			stderr: err.stderr ?? "",
		};
	}
}

/** Checks whether a file exists at `filePath`. */
async function fileExists(filePath: string): Promise<boolean> {
	try {
		await access(filePath);
		return true;
	} catch {
		return false;
	}
}

describe("lcr skill print and install (A1–A3) [integration]", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("lcr skill print outputs the exact content of skill/SKILL.md", async () => {
		// Setup: read the canonical skill/SKILL.md from disk and run `lcr skill print`.
		// Expect: exit 0 and stdout equals skill/SKILL.md byte-for-byte.
		const expected = await readFile(REPO_SKILL_PATH, "utf8");
		const tmpDir = await mkdtemp(path.join(os.tmpdir(), "lcr-skill-print-"));
		tempDirs.push(tmpDir);

		const result = await runLcr(["skill", "print"], {
			cwd: tmpDir,
			env: { HOME: tmpDir, PATH: "" },
		});

		expect(result.exitCode).toBe(0);
		expect(result.stdout).toBe(expected);
	});

	it("lcr skill install detects only ~/.claude in temp HOME, and --agent pi writes only pi's file", async () => {
		// Setup: temp HOME with only ~/.claude created and empty PATH so no host binaries are detected.
		// Expect: `lcr skill install` writes only ~/.claude/skills/lcr/SKILL.md; then `--agent pi`
		// writes only ~/.pi/agent/skills/lcr/SKILL.md without touching Codex or Antigravity paths.
		const expected = await readFile(REPO_SKILL_PATH, "utf8");
		const homeDir = await mkdtemp(path.join(os.tmpdir(), "lcr-skill-home-"));
		tempDirs.push(homeDir);
		await mkdir(path.join(homeDir, ".claude"), { recursive: true });

		const baseEnv = { HOME: homeDir, PATH: "" };

		const detectResult = await runLcr(["skill", "install"], {
			cwd: homeDir,
			env: baseEnv,
		});
		expect(detectResult.exitCode).toBe(0);

		const claudeSkill = path.join(homeDir, ".claude/skills/lcr/SKILL.md");
		const codexSkill = path.join(homeDir, ".codex/skills/lcr/SKILL.md");
		const agySkill = path.join(homeDir, ".gemini/config/skills/lcr/SKILL.md");
		const piSkill = path.join(homeDir, ".pi/agent/skills/lcr/SKILL.md");

		expect(await readFile(claudeSkill, "utf8")).toBe(expected);
		expect(await fileExists(codexSkill)).toBe(false);
		expect(await fileExists(agySkill)).toBe(false);
		expect(await fileExists(piSkill)).toBe(false);

		// Now install explicitly for pi.
		const piResult = await runLcr(["skill", "install", "--agent", "pi"], {
			cwd: homeDir,
			env: baseEnv,
		});
		expect(piResult.exitCode).toBe(0);
		expect(await readFile(piSkill, "utf8")).toBe(expected);
		expect(await fileExists(codexSkill)).toBe(false);
		expect(await fileExists(agySkill)).toBe(false);
	});

	it("refuses to overwrite an existing SKILL.md without the marker, and overwrites one with the marker", async () => {
		// Setup: temp HOME with ~/.claude/skills/lcr/SKILL.md lacking the lcr marker.
		// Expect: `lcr skill install --agent claude-code` exits non-zero naming the file and leaves
		// its content untouched. After replacing it with a marker-bearing file, install succeeds
		// and overwrites it with the current SKILL.md content.
		const expected = await readFile(REPO_SKILL_PATH, "utf8");
		const homeDir = await mkdtemp(path.join(os.tmpdir(), "lcr-skill-marker-"));
		tempDirs.push(homeDir);
		const claudeSkill = path.join(homeDir, ".claude/skills/lcr/SKILL.md");
		await mkdir(path.dirname(claudeSkill), { recursive: true });
		await writeFile(claudeSkill, "# Custom user skill\n", "utf8");

		const refused = await runLcr(
			["skill", "install", "--agent", "claude-code"],
			{
				cwd: homeDir,
				env: { HOME: homeDir, PATH: "" },
			},
		);

		expect(refused.exitCode).not.toBe(0);
		expect(refused.stderr).toContain(claudeSkill);
		expect(await readFile(claudeSkill, "utf8")).toBe("# Custom user skill\n");

		// Now write an older lcr-managed file carrying the marker.
		await writeFile(
			claudeSkill,
			"<!-- lcr-managed-skill -->\n# Old version\n",
			"utf8",
		);

		const overwritten = await runLcr(
			["skill", "install", "--agent", "claude-code"],
			{
				cwd: homeDir,
				env: { HOME: homeDir, PATH: "" },
			},
		);

		expect(overwritten.exitCode).toBe(0);
		expect(await readFile(claudeSkill, "utf8")).toBe(expected);
	});

	it("lcr skill install --project writes both .claude/skills/ and .agents/skills/ inside the repo", async () => {
		// Setup: temp git repository with one commit. Run `lcr skill install --project` from a subdir.
		// Expect: both `<repo>/.claude/skills/lcr/SKILL.md` and `<repo>/.agents/skills/lcr/SKILL.md`
		// are written with `skill/SKILL.md`, and git index/refs/objects remain untouched (C1).
		const expected = await readFile(REPO_SKILL_PATH, "utf8");
		const repo = await makeRepo({
			commits: [
				{ message: "init", files: { "src/app.ts": "export const x = 1;\n" } },
			],
		});
		tempDirs.push(repo.dir);

		const subDir = path.join(repo.dir, "src");
		await assertRepoUntouched(repo, async () => {
			const result = await runLcr(["skill", "install", "--project"], {
				cwd: subDir,
				env: {
					HOME: repo.dir,
					PATH: process.env.PATH,
				},
			});
			expect(result.exitCode).toBe(0);
		});

		const claudeProjectSkill = path.join(
			repo.dir,
			".claude/skills/lcr/SKILL.md",
		);
		const agentsProjectSkill = path.join(
			repo.dir,
			".agents/skills/lcr/SKILL.md",
		);

		expect(await readFile(claudeProjectSkill, "utf8")).toBe(expected);
		expect(await readFile(agentsProjectSkill, "utf8")).toBe(expected);
	});
});
