import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

export type Scope = "session" | "project" | "all";
export const SCOPES: readonly Scope[] = ["session", "project", "all"];

export interface Draft {
	id: string;
	text: string;
	label?: string;
	/** `stash`: put aside on purpose. `cleared`: captured when Ctrl+C cleared the input box. */
	origin: "stash" | "cleared";
	cwd: string;
	sessionId: string;
	createdAt: number;
	/** Restore this draft automatically after the next message is sent. */
	autoRestore?: boolean;
}

/** A saved prompt kept in the shelf file (not yet published as a /command). */
export interface SavedPrompt {
	id: string;
	name: string;
	text: string;
	/** Project folder for project prompts; absent for global ones. */
	cwd?: string;
	createdAt: number;
	/** Frontmatter kept from a template that was unpublished, restored when it is published again. */
	frontmatter?: string;
}

export interface ShelfData {
	version: 1;
	drafts: Draft[];
	prompts: SavedPrompt[];
}

/** Where the user is: drafts and prompts are scoped against it. */
export interface Here {
	cwd: string;
	sessionId: string;
}

export const emptyShelf = (): ShelfData => ({ version: 1, drafts: [], prompts: [] });

// omp's extension API reads the input box as display text: chips arrive as their labels (any symbol preset).
const SKILL_CHIP = /(?:✦|\uF0EB|(?<![A-Za-z])SK) ((?:[\w-]+\/)?[\w-]+(?:\.[\w-]+)*)(?![\w-])/gu;
const ATTACHMENT_CHIP = /(?:📷|🎬|🎵|📄|🔒|[\uF03E\uF008\uF001\uF15C\uF023]|\b(?:img|vid|aud|txt|sec)) #\w/u;

/**
 * Input-box text that survives a restore: skill chips become `/skill:name`, which omp turns back into a
 * chip when the prompt is sent. Undefined when it holds pastes, images, audio or secrets, whose content
 * the extension API does not expose.
 */
export function portableText(text: string): string | undefined {
	return ATTACHMENT_CHIP.test(text) ? undefined : text.replace(SKILL_CHIP, "/skill:$1");
}

export function draftInScope(draft: Draft, scope: Scope, here: Here): boolean {
	if (scope === "all") return true;
	if (scope === "project") return draft.cwd === here.cwd;
	return draft.sessionId === here.sessionId;
}

/** Global prompts show in every scope; project prompts only in their project (or `all`). */
export function promptInScope(prompt: { cwd?: string }, scope: Scope, here: Here): boolean {
	return scope === "all" || prompt.cwd === undefined || prompt.cwd === here.cwd;
}

/** Every whitespace-separated term of `query` appears (case-insensitive) in one of `fields`. */
export function matches(query: string, ...fields: (string | undefined)[]): boolean {
	const haystack = fields.filter(Boolean).join("\n").toLowerCase();
	return query
		.toLowerCase()
		.split(/\s+/)
		.filter(Boolean)
		.every(term => haystack.includes(term));
}

export function listDrafts(data: ShelfData, scope: Scope, here: Here, query = ""): Draft[] {
	return data.drafts
		.filter(d => draftInScope(d, scope, here) && matches(query, d.text, d.label, basename(d.cwd)))
		.sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Adds a draft. The same text already shelved for the same project is replaced (keeping its label),
 * so Ctrl+C on a recalled draft does not pile up copies. Oldest drafts beyond `max` are dropped.
 */
export function addDraft(
	data: ShelfData,
	draft: Omit<Draft, "id" | "createdAt"> & Partial<Pick<Draft, "id" | "createdAt">>,
	max: number,
): Draft {
	const previous = data.drafts.find(d => d.text === draft.text && d.cwd === draft.cwd);
	const added: Draft = {
		...draft,
		id: draft.id ?? randomUUID(),
		createdAt: draft.createdAt ?? Date.now(),
		label: draft.label ?? previous?.label,
		// A deliberate stash wins over a cleared capture of the same text.
		origin: previous?.origin === "stash" ? "stash" : draft.origin,
	};
	data.drafts = data.drafts.filter(d => d !== previous);
	data.drafts.push(added);
	data.drafts.sort((a, b) => a.createdAt - b.createdAt);
	if (data.drafts.length > max) data.drafts.splice(0, data.drafts.length - max);
	return added;
}

export function removeDraft(data: ShelfData, id: string): Draft | undefined {
	const index = data.drafts.findIndex(d => d.id === id);
	return index === -1 ? undefined : data.drafts.splice(index, 1)[0];
}

/** The draft to auto-restore after a send in this session; clears the flag on every draft of the session. */
export function takeAutoRestore(data: ShelfData, here: Here): Draft | undefined {
	const mine = data.drafts.filter(d => d.sessionId === here.sessionId && d.autoRestore);
	for (const d of mine) d.autoRestore = undefined;
	const newest = mine.sort((a, b) => b.createdAt - a.createdAt)[0];
	if (newest) removeDraft(data, newest.id);
	return newest;
}

/** JSON file store. Every mutation re-reads the file, so several omp windows share one shelf. */
export class ShelfStore {
	constructor(readonly file: string) {}

	read(): ShelfData {
		let raw: string;
		try {
			raw = readFileSync(this.file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyShelf();
			throw error;
		}
		// A corrupt file throws instead of being replaced, so a bad write never wipes the shelf.
		const data = JSON.parse(raw) as Partial<ShelfData>;
		return { version: 1, drafts: data.drafts ?? [], prompts: data.prompts ?? [] };
	}

	// ponytail: last writer wins if two windows mutate in the same millisecond; add a lock file if that shows up.
	update<T>(change: (data: ShelfData) => T): T {
		const data = this.read();
		const result = change(data);
		mkdirSync(dirname(this.file), { recursive: true });
		const tmp = `${this.file}.${process.pid}.tmp`;
		writeFileSync(tmp, `${JSON.stringify(data, null, "\t")}\n`, { mode: 0o600 });
		renameSync(tmp, this.file);
		return result;
	}
}
