/**
 * What happens to the code of a run that was not kept.
 *
 * Every discard, crash and failed check ends on the last kept code, so the next
 * run measures only its own change. The attempt is saved first, as a commit under
 * `refs/autoresearch/attempts/<run>` that holds code only, so nothing is lost and
 * one command brings it back.
 */

import { AUTO_DIR } from "./paths.ts";

export type Exec = (
	cmd: string,
	args: string[],
	opts: { cwd: string; timeout: number },
) => Promise<{ code: number; stdout: string; stderr: string }>;

type Git = (...args: string[]) => ReturnType<Exec>;

/** Session files are never part of an experiment's code: not committed with it, not saved with it, not reverted. */
export const SESSION_FILE_EXCLUDES = [
	`:(exclude,glob)**/${AUTO_DIR}`,
	`:(exclude,glob)**/${AUTO_DIR}/**`,
	`:(exclude,glob)**/autoresearch.*`,
	`:(exclude,glob)**/autoresearch.*/**`,
];
const SESSION_FILE_CLEAN_EXCLUDES = [
	"-e",
	AUTO_DIR,
	"-e",
	`**/${AUTO_DIR}/**`,
	"-e",
	"autoresearch.*",
	"-e",
	"**/autoresearch.*/**",
];
const CODE = ["--", ".", ...SESSION_FILE_EXCLUDES];
export const ATTEMPT_REF_PREFIX = "refs/autoresearch/attempts";
const GIT_STEP_TIMEOUT_MS = 10000;

export function restoreAttemptCommand(sha: string): string {
	return `git cherry-pick -n ${sha}`;
}

/**
 * Options of a non-keep revert. `clean` deletes untracked code files as upstream does; Pi Roam leaves it off by
 * default so an experiment never removes a person's untracked work (see `engine/NOTICE.md`).
 */
export interface RestoreOptions {
	clean?: boolean;
	/** The caller already confirmed `workDir` is a git work tree, so the check is not spawned a second time. */
	repoChecked?: boolean;
	/** HEAD's tree as the caller already read it: a saved tree equal to it means there is nothing to save. */
	headTree?: string;
}

/** Leaves the working tree on the last kept code. Returns the line that tells the agent so, and how to get the attempt back. */
export async function restoreLastKeptCode(
	exec: Exec,
	workDir: string,
	run: number,
	status: string,
	options: RestoreOptions = {},
): Promise<string> {
	const git: Git = (...args) => exec("git", args, { cwd: workDir, timeout: GIT_STEP_TIMEOUT_MS });
	try {
		if (options.repoChecked !== true && !(await isGitWorkTree(git))) return "";
		const attempt = await saveAttempt(git, run, status, options.headTree);
		const failure = await discardUncommittedCode(git, options.clean === true);
		if (failure) return `\n⚠️ Git revert failed: ${failure}`;
		return attempt
			? `\n📝 Git: reverted to the last kept code (${status}). Attempt saved: \`${restoreAttemptCommand(attempt)}\` brings it back.`
			: `\n📝 Git: reverted to the last kept code (${status}).`;
	} catch (e) {
		return `\n⚠️ Git revert failed: ${e instanceof Error ? e.message : String(e)}`;
	}
}

async function isGitWorkTree(git: Git): Promise<boolean> {
	return (await git("rev-parse", "--is-inside-work-tree")).code === 0;
}

/** Commits the uncommitted code (new files included) under a ref without moving HEAD. Returns its short sha, or "" when there is nothing to save. */
async function saveAttempt(git: Git, run: number, status: string, headTree?: string): Promise<string> {
	await git("add", "-A", ...CODE);
	// With HEAD's tree in hand the saved tree answers "is there anything to save" by itself; without it the index is
	// compared to HEAD first, as before.
	if (headTree === undefined) {
		const nothingStaged = (await git("diff", "--cached", "--quiet", ...CODE)).code === 0;
		if (nothingStaged) return "";
	}
	const tree = await git("write-tree");
	if (tree.code !== 0) return "";
	if (headTree !== undefined && tree.stdout.trim() === headTree) return "";
	const commit = await git(
		"commit-tree",
		tree.stdout.trim(),
		"-p",
		"HEAD",
		"-m",
		`autoresearch #${run} ${status} (not kept)`,
	);
	const sha = commit.code === 0 ? commit.stdout.trim() : "";
	if (!sha) return "";
	await git("update-ref", `${ATTEMPT_REF_PREFIX}/${run}`, sha);
	return sha.slice(0, 7);
}

/** Returns the failure text, or "" when the code tree matches HEAD again. */
async function discardUncommittedCode(git: Git, clean: boolean): Promise<string> {
	const steps: string[][] = [
		["reset", "-q", "HEAD", ...CODE],
		["checkout", ...CODE],
	];
	if (clean) steps.push(["clean", "-fdq", ...SESSION_FILE_CLEAN_EXCLUDES]);
	for (const step of steps) {
		const result = await git(...step);
		if (result.code !== 0) return `git ${step[0]}: ${(result.stdout + result.stderr).trim().slice(0, 200)}`;
	}
	return "";
}
