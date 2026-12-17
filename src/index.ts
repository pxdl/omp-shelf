import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@oh-my-pi/pi-coding-agent";
import pkg from "../package.json" with { type: "json" };
import { type Action, type Entry, openPicker, type PickerResult, type PickerState, type Tab } from "./picker.ts";
import {
	deletePromptFile,
	globalPromptsDir,
	listPromptFiles,
	type PromptFile,
	projectPromptsDir,
	renamePromptFile,
	updatePromptFile,
	writePromptFile,
} from "./prompts.ts";
import {
	addDraft,
	type Draft,
	type Here,
	listDrafts,
	matches,
	portableText,
	promptInScope,
	removeDraft,
	type Scope,
	ShelfStore,
	takeAutoRestore,
} from "./store.ts";

interface Settings {
	stashKey: string;
	restoreKey: string;
	layout: "tabs" | "separate";
	defaultScope: Scope;
	autoRestore: boolean;
	captureCleared: boolean;
	widget: boolean;
	maxDrafts: number;
}

const DEFAULTS = Object.fromEntries(
	Object.entries(pkg.omp.settings).map(([key, schema]) => [key, schema.default]),
) as unknown as Settings;

const readSettings = (file: string): Partial<Settings> => {
	try {
		return JSON.parse(readFileSync(file, "utf8")).settings?.[pkg.name] ?? {};
	} catch {
		return {};
	}
};

/**
 * omp stores plugin settings (edited in /settings or `omp plugin config`) in the plugins lockfile, with
 * project overrides in `.omp/plugin-overrides.json`, but has no public reader for extensions, so read them here.
 * ponytail: assumes the plugins folder sits next to the agent folder (true unless XDG data dirs are set up).
 */
function loadSettings(agentDir: string, cwd: string): Settings {
	return {
		...DEFAULTS,
		...readSettings(join(dirname(agentDir), "plugins", "omp-plugins.lock.json")),
		...readSettings(join(cwd, ".omp", "plugin-overrides.json")),
	};
}

/** Ctrl+C as legacy byte, kitty keyboard protocol (`CSI 99;5u`, optional event type) or modifyOtherKeys. */
const CTRL_C = /^(?:\x03|\x1b\[99(?::\d*)*;5(?::[12])?u|\x1b\[27;5;99~)$/;

function ago(time: number): string {
	const minutes = Math.round((Date.now() - time) / 60_000);
	if (minutes < 1) return "now";
	if (minutes < 60) return `${minutes}m`;
	if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
	return `${Math.round(minutes / 60 / 24)}d`;
}

type PromptItem = { kind: "saved"; id: string; name: string; text: string; cwd?: string } | ({ kind: "file" } & PromptFile);

export default async function shelf(pi: ExtensionAPI) {
	const agentDir = getAgentDir();
	const settings = loadSettings(agentDir, process.cwd());
	const store = new ShelfStore(join(agentDir, "shelf.json"));
	const tabs: readonly Tab[] = settings.layout === "tabs" ? ["drafts", "prompts"] : ["drafts"];
	let typedPrompt = false;
	let stopCapture: (() => void) | undefined;

	const here = (ctx: ExtensionContext): Here => ({ cwd: ctx.cwd, sessionId: ctx.sessionManager.getSessionId() });

	const updateWidget = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		const drafts = settings.widget ? listDrafts(store.read(), "project", here(ctx)) : [];
		if (drafts.length === 0) return ctx.ui.setWidget(pkg.name, undefined);
		const { fg } = ctx.ui.theme;
		const preview = drafts[0]!.label ?? drafts[0]!.text.trim().split("\n")[0]!.slice(0, 60);
		const count = drafts.length === 1 ? "1 draft" : `${drafts.length} drafts`;
		ctx.ui.setWidget(pkg.name, [
			`${fg("accent", "⧉")} ${fg("muted", `${count} ·`)} ${preview} ${fg("dim", `· ${settings.restoreKey}`)}`,
		]);
	};

	/** Runs a shelf change, reporting a failure (a corrupt shelf file, a name clash) instead of throwing. */
	const attempt = <T>(ctx: ExtensionContext, change: () => T): T | undefined => {
		try {
			return change();
		} catch (error) {
			ctx.ui.notify(`Shelf: ${(error as Error).message}`, "error");
			return undefined;
		} finally {
			updateWidget(ctx);
		}
	};

	const stash = (ctx: ExtensionContext, text: string, origin: Draft["origin"], autoRestore: boolean) =>
		attempt(ctx, () =>
			store.update(data =>
				addDraft(
					data,
					{ text, origin, ...here(ctx), autoRestore: autoRestore || undefined },
					settings.maxDrafts,
				),
			),
		);

	/** The input box as storable text; undefined (after a warning unless `quiet`) when it holds attachments. */
	const readEditor = (ctx: ExtensionContext, quiet = false): string | undefined => {
		const text = portableText(ctx.ui.getEditorText());
		if (text === undefined && !quiet) {
			ctx.ui.notify(
				"Shelf: the input box has a pasted block, image, audio or secret, which can't be shelved. Left it as is.",
				"warning",
			);
		}
		return text;
	};

	/** Puts `text` in the input box; text already there goes on the shelf first. False when that text can't be shelved. */
	const restore = (ctx: ExtensionContext, text: string): boolean => {
		const current = readEditor(ctx);
		if (current === undefined) return false;
		if (current.trim()) stash(ctx, current, "stash", false);
		ctx.ui.setEditorText(text);
		return true;
	};

	const promptItems = (ctx: ExtensionContext, scope: Scope, query: string): PromptItem[] => {
		const saved: PromptItem[] = store.read().prompts.map(p => ({ kind: "saved", ...p }));
		const files: PromptItem[] = listPromptFiles(agentDir, ctx.cwd).map(f => ({ kind: "file", ...f }));
		return [...saved, ...files].filter(
			p =>
				promptInScope(p, scope, here(ctx)) &&
				matches(query, p.name, p.kind === "file" ? p.body : p.text, p.kind === "file" ? p.description : undefined),
		);
	};

	const findPrompt = (ctx: ExtensionContext, id: string) => promptItems(ctx, "all", "").find(p => promptId(p) === id);
	const promptId = (p: PromptItem) => (p.kind === "saved" ? `saved:${p.id}` : `file:${p.path}`);
	const promptText = (p: PromptItem) => (p.kind === "saved" ? p.text : p.body);

	const load = (ctx: ExtensionContext, tab: Tab, scope: Scope, query: string): Entry[] => {
		try {
			const at = here(ctx);
			if (tab === "drafts") {
				return listDrafts(store.read(), scope, at, query).map(d => ({
					id: d.id,
					title: d.label ?? "",
					text: d.text,
					meta: [
						ago(d.createdAt),
						d.origin === "cleared" ? "cleared" : "",
						d.cwd === at.cwd ? "" : basename(d.cwd),
						d.sessionId === at.sessionId ? "" : "other session",
					]
						.filter(Boolean)
						.join(" · "),
				}));
			}
			return promptItems(ctx, scope, query).map(p => ({
				id: promptId(p),
				title: p.kind === "file" ? `/${p.name}` : p.name,
				text: promptText(p),
				meta: [
					p.cwd === undefined ? "global" : `project ${basename(p.cwd)}`,
					p.kind === "file" ? (p.description ?? "") : "saved, not a /command",
				]
					.filter(Boolean)
					.join(" · "),
			}));
		} catch (error) {
			ctx.ui.notify(`Shelf: ${(error as Error).message}`, "error");
			return [];
		}
	};

	/** Applies a picker action. Returns the tab to reopen the picker on, or undefined to close it. */
	async function apply(ctx: ExtensionContext, { action, entry, state }: PickerResult): Promise<Tab | undefined> {
		const at = here(ctx);
		if (state.tab === "drafts") {
			const draft = entry && store.read().drafts.find(d => d.id === entry.id);
			if (!draft && action !== "clear") return state.tab;
			const handlers: Partial<Record<Action, () => Promise<Tab | undefined> | Tab | undefined>> = {
				take: () => {
					if (restore(ctx, draft!.text)) attempt(ctx, () => store.update(data => removeDraft(data, draft!.id)));
					return undefined;
				},
				copy: () => {
					restore(ctx, draft!.text);
					return undefined;
				},
				delete: () => {
					attempt(ctx, () => store.update(data => removeDraft(data, draft!.id)));
					return "drafts";
				},
				clear: async (): Promise<Tab> => {
					const ids = new Set(listDrafts(store.read(), state.scope, at, state.query).map(d => d.id));
					if (ids.size && (await ctx.ui.confirm("Clear drafts", `Delete the ${ids.size} drafts in this view?`))) {
						attempt(ctx, () => store.update(data => (data.drafts = data.drafts.filter(d => !ids.has(d.id)))));
					}
					return "drafts";
				},
				rename: async (): Promise<Tab> => {
					const label = await ctx.ui.input("Draft label (empty removes it)", draft!.label);
					if (label !== undefined) attempt(ctx, () => updateDraft(draft!.id, { label: label.trim() || undefined }));
					return "drafts";
				},
				edit: async (): Promise<Tab> => {
					const text = await ctx.ui.editor("Edit draft", draft!.text);
					if (text?.trim()) attempt(ctx, () => updateDraft(draft!.id, { text }));
					return "drafts";
				},
				promote: async (): Promise<Tab> => {
					const name = await ctx.ui.input("Save as prompt: name", draft!.label);
					if (!name?.trim()) return "drafts";
					attempt(ctx, () =>
						store.update(data => {
							data.prompts.push({ id: crypto.randomUUID(), name: name.trim(), text: draft!.text, createdAt: Date.now() });
							removeDraft(data, draft!.id);
						}),
					);
					return tabs.includes("prompts") ? "prompts" : "drafts";
				},
			};
			return handlers[action]?.();
		}

		if (action === "new") {
			const typed = readEditor(ctx);
			if (typed === undefined) return "prompts";
			const text = typed.trim() ? typed : await ctx.ui.editor("New prompt");
			if (!text?.trim()) return "prompts";
			const name = await ctx.ui.input("Prompt name");
			if (name?.trim()) {
				attempt(ctx, () =>
					store.update(data => data.prompts.push({ id: crypto.randomUUID(), name: name.trim(), text, createdAt: Date.now() })),
				);
			}
			return "prompts";
		}
		const prompt = entry && findPrompt(ctx, entry.id);
		if (!prompt) return "prompts";
		const projectDir = projectPromptsDir(at.cwd);
		const updateSaved = (change: Partial<PromptItem & { kind: "saved" }>) =>
			store.update(data => {
				const saved = data.prompts.find(p => `saved:${p.id}` === promptId(prompt));
				if (saved) Object.assign(saved, change);
			});

		switch (action) {
			case "take":
				if (ctx.ui.getEditorText().trim()) ctx.ui.pasteToEditor(promptText(prompt));
				else ctx.ui.setEditorText(promptText(prompt));
				return undefined;
			case "delete":
				if (await ctx.ui.confirm("Delete prompt", `Delete ${prompt.kind === "file" ? `/${prompt.name} and its file` : prompt.name}?`)) {
					attempt(ctx, () =>
						prompt.kind === "file"
							? deletePromptFile(prompt)
							: store.update(data => (data.prompts = data.prompts.filter(p => p.id !== prompt.id))),
					);
				}
				return "prompts";
			case "rename": {
				const name = (await ctx.ui.input("Prompt name", prompt.name))?.trim();
				if (name) {
					attempt(ctx, () => (prompt.kind === "file" ? renamePromptFile(prompt, name) : updateSaved({ name })));
					if (prompt.kind === "file") ctx.ui.notify(`Renamed to /${name}. Run /reload to use the new name.`, "info");
				}
				return "prompts";
			}
			case "edit": {
				const text = await ctx.ui.editor(`Edit ${prompt.name}`, promptText(prompt));
				if (text?.trim()) attempt(ctx, () => (prompt.kind === "file" ? updatePromptFile(prompt, text) : updateSaved({ text })));
				return "prompts";
			}
			case "promote":
				if (prompt.kind === "saved") {
					const dir = prompt.cwd === undefined ? globalPromptsDir(agentDir) : projectDir;
					const published = attempt(ctx, () => {
						const frontmatter = store.read().prompts.find(p => p.id === prompt.id)?.frontmatter;
						writePromptFile(dir!, prompt.name, prompt.text, frontmatter);
						return store.update(data => (data.prompts = data.prompts.filter(p => p.id !== prompt.id)));
					});
					if (published) ctx.ui.notify(`Published as a /command. Run /reload to use it.`, "info");
				} else {
					attempt(ctx, () => {
						store.update(data =>
							data.prompts.push({
								id: crypto.randomUUID(),
								name: prompt.name,
								text: prompt.body,
								cwd: prompt.cwd,
								frontmatter: prompt.frontmatter || undefined,
								createdAt: Date.now(),
							}),
						);
						deletePromptFile(prompt);
					});
				}
				return "prompts";
			case "move": {
				const cwd = prompt.cwd === undefined ? at.cwd : undefined;
				if (cwd && !projectDir) {
					ctx.ui.notify("omp has no project prompts in the home folder.", "warning");
					return "prompts";
				}
				attempt(ctx, () => {
					if (prompt.kind === "saved") return updateSaved({ cwd });
					writePromptFile(cwd ? projectDir! : globalPromptsDir(agentDir), prompt.name, prompt.body, prompt.frontmatter);
					deletePromptFile(prompt);
				});
				return "prompts";
			}
		}
		return "prompts";
	}

	const updateDraft = (id: string, change: Partial<Draft>) =>
		store.update(data => {
			const draft = data.drafts.find(d => d.id === id);
			if (draft) Object.assign(draft, change);
		});

	async function openShelf(ctx: ExtensionContext, pickerTabs: readonly Tab[], tab: Tab) {
		if (!ctx.hasUI) return;
		let state: PickerState = { tab, scope: settings.defaultScope, query: "", cursor: 0 };
		for (;;) {
			const result = await openPicker(ctx, pickerTabs, state, (t, scope, query) => load(ctx, t, scope, query));
			if (!result) return;
			const next = await apply(ctx, result);
			if (!next) return;
			state = { ...result.state, tab: next, cursor: next === result.state.tab ? result.state.cursor : 0 };
		}
	}

	type Shortcut = Parameters<ExtensionAPI["registerShortcut"]>[0];
	pi.registerShortcut(settings.stashKey as Shortcut, {
		description: "Stash the input box on the shelf",
		handler: ctx => {
			const text = readEditor(ctx);
			if (text === undefined) return;
			if (!text.trim()) return ctx.ui.notify("Nothing to stash.", "info");
			if (stash(ctx, text, "stash", true)) ctx.ui.setEditorText("");
		},
	});

	pi.registerShortcut(settings.restoreKey as Shortcut, {
		description: "Restore the only shelved draft, or open the shelf",
		handler: async ctx => {
			const drafts = listDrafts(store.read(), settings.defaultScope, here(ctx));
			if (drafts.length !== 1) return openShelf(ctx, tabs, "drafts");
			if (restore(ctx, drafts[0]!.text)) attempt(ctx, () => store.update(data => removeDraft(data, drafts[0]!.id)));
		},
	});

	pi.registerCommand("stash", {
		description: "Stash the input box (or the given text) on the shelf",
		handler: async (args, ctx) => {
			const text = args || readEditor(ctx);
			if (text === undefined) return;
			if (!text.trim()) return ctx.ui.notify("Nothing to stash.", "info");
			if (stash(ctx, text, "stash", true) && !args) ctx.ui.setEditorText("");
		},
	});

	pi.registerCommand("shelf", {
		description: settings.layout === "tabs" ? "Browse shelved drafts and saved prompts" : "Browse shelved drafts",
		handler: async (args, ctx) =>
			openShelf(ctx, tabs, settings.layout === "tabs" && args.trim() === "prompts" ? "prompts" : "drafts"),
	});

	if (settings.layout === "separate") {
		pi.registerCommand("prompts", {
			description: "Browse and manage saved prompts",
			handler: async (_args, ctx) => openShelf(ctx, ["prompts"], "prompts"),
		});
	}

	pi.on("session_start", async (_event, ctx) => {
		updateWidget(ctx);
		stopCapture?.();
		stopCapture = undefined;
		if (!ctx.hasUI || !settings.captureCleared) return;
		stopCapture = ctx.ui.onTerminalInput(data => {
			if (!CTRL_C.test(data)) return undefined;
			// omp's own Up-arrow recall keeps a cleared draft's attachments; the shelf skips those drafts.
			const text = readEditor(ctx, true);
			// Only a Ctrl+C that actually cleared the input box counts (not one that closed a dialog).
			if (text?.trim()) {
				setTimeout(() => {
					if (ctx.ui.getEditorText() === "") stash(ctx, text, "cleared", false);
				}, 50);
			}
			return undefined;
		});
	});

	pi.on("session_switch", async (_event, ctx) => updateWidget(ctx));
	pi.on("session_shutdown", async () => stopCapture?.());

	pi.on("input", async event => {
		typedPrompt = event.source === "interactive";
		return undefined;
	});

	pi.on("before_agent_start", async (_event, ctx) => {
		const typed = typedPrompt;
		typedPrompt = false;
		if (!typed || !settings.autoRestore || !ctx.hasUI) return;
		// The input box is cleared after the prompt is submitted; restore once it is.
		setTimeout(() => {
			if (ctx.ui.getEditorText().trim()) return;
			const draft = attempt(ctx, () => store.update(data => takeAutoRestore(data, here(ctx))));
			if (draft) ctx.ui.setEditorText(draft.text);
		}, 0);
	});
}
