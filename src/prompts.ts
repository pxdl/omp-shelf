import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/** A prompt template file omp registers as `/name`. */
export interface PromptFile {
	name: string;
	path: string;
	/** Raw frontmatter block (with its `---` fences and trailing newline), or "" when absent. */
	frontmatter: string;
	body: string;
	description?: string;
	/** Project folder for project templates; absent for global ones. */
	cwd?: string;
}

export const globalPromptsDir = (agentDir: string) => join(agentDir, "prompts");

/** omp reads project templates from `<cwd>/.omp/prompts`, except when cwd is the home folder. */
export const projectPromptsDir = (cwd: string) => (cwd === homedir() ? undefined : join(cwd, ".omp", "prompts"));

export function splitFrontmatter(content: string): { frontmatter: string; body: string; description?: string } {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
	if (!match) return { frontmatter: "", body: content };
	const description = /^description:\s*(.*)$/m.exec(match[1]!)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
	return { frontmatter: match[0], body: content.slice(match[0].length), description };
}

/** `/name`-safe file stem. */
export function slug(name: string): string {
	return name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function readDir(dir: string | undefined, cwd: string | undefined): PromptFile[] {
	if (!dir || !existsSync(dir)) return [];
	return readdirSync(dir)
		.filter(f => f.endsWith(".md"))
		.map(f => {
			const path = join(dir, f);
			return { name: basename(f, ".md"), path, cwd, ...splitFrontmatter(readFileSync(path, "utf8")) };
		});
}

/** Global templates, plus the current project's. */
export function listPromptFiles(agentDir: string, cwd: string): PromptFile[] {
	return [...readDir(projectPromptsDir(cwd), cwd), ...readDir(globalPromptsDir(agentDir), undefined)];
}

/** Writes a new template; throws when `/name` already exists there. */
export function writePromptFile(dir: string, name: string, body: string, frontmatter?: string): string {
	const stem = slug(name);
	if (!stem) throw new Error("Prompt name has no usable characters");
	const path = join(dir, `${stem}.md`);
	if (existsSync(path)) throw new Error(`/${stem} already exists`);
	mkdirSync(dir, { recursive: true });
	const description = body.trim().split("\n")[0]!.slice(0, 80).replace(/"/g, "'");
	writeFileSync(path, (frontmatter || `---\ndescription: "${description}"\n---\n`) + body);
	return path;
}

export function updatePromptFile(file: PromptFile, body: string): void {
	writeFileSync(file.path, file.frontmatter + body);
}

export function renamePromptFile(file: PromptFile, name: string): string {
	const stem = slug(name);
	if (!stem) throw new Error("Prompt name has no usable characters");
	const path = join(file.path, "..", `${stem}.md`);
	if (existsSync(path)) throw new Error(`/${stem} already exists`);
	renameSync(file.path, path);
	return path;
}

export const deletePromptFile = (file: PromptFile) => rmSync(file.path);
