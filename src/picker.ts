import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
// Plain .ts with jsx() calls: omp 19.2.1 does not rewrite host imports in .tsx extension files.
import { computed, jsx, type KeyEvent, signal } from "@oh-my-pi/pi-tui";
import { SCOPES, type Scope } from "./store.ts";

export type Tab = "drafts" | "prompts";

export interface Entry {
	id: string;
	title: string;
	meta: string;
	text: string;
}

export type Action =
	| "take" // drafts: restore and remove; prompts: insert
	| "copy" // drafts: restore and keep
	| "delete"
	| "clear"
	| "rename"
	| "edit"
	| "promote" // drafts: save as prompt; prompts: publish / unpublish
	| "move" // prompts: global <-> project
	| "new"; // prompts: new prompt from the input box

export interface PickerState {
	tab: Tab;
	scope: Scope;
	query: string;
	cursor: number;
}

export interface PickerResult {
	action: Action;
	entry?: Entry;
	state: PickerState;
}

const KEYS: Record<string, Action> = {
	enter: "take",
	"ctrl+y": "copy",
	delete: "delete",
	"ctrl+x": "clear",
	"ctrl+r": "rename",
	"ctrl+e": "edit",
	"ctrl+s": "promote",
	"ctrl+g": "move",
	"ctrl+n": "new",
};

const HINTS: Record<Tab, string> = {
	drafts: "enter restore · ^y copy · ^e edit · ^r label · ^s save as prompt · del delete · ^x clear · esc close",
	prompts: "enter insert · ^e edit · ^r rename · ^s publish/unpublish · ^g global/project · ^n new · del delete · esc close",
};

const ACTIONS_WITHOUT_ENTRY: Partial<Record<Action, true>> = { new: true, clear: true };
const TAB_ACTIONS: Record<Tab, Partial<Record<Action, true>>> = {
	drafts: { take: true, copy: true, delete: true, clear: true, rename: true, edit: true, promote: true },
	prompts: { take: true, delete: true, rename: true, edit: true, promote: true, move: true, new: true },
};

const ROWS = 10;

/** The shelf picker. Resolves with the chosen action (or undefined on Esc) and the state to reopen it in. */
export function openPicker(
	ctx: ExtensionContext,
	tabs: readonly Tab[],
	initial: PickerState,
	load: (tab: Tab, scope: Scope, query: string) => Entry[],
): Promise<PickerResult | undefined> {
	return ctx.ui.custom<PickerResult | undefined>(
		(_ui, _theme, _keybindings, done) => {
			const tab = signal(initial.tab);
			const scope = signal(initial.scope);
			const query = signal(initial.query);
			const cursor = signal(initial.cursor);
			const entries = computed(() => load(tab(), scope(), query()));
			const index = computed(() => Math.max(0, Math.min(cursor(), entries().length - 1)));
			const selected = computed(() => entries()[index()]);
			// First visible row keeps the cursor inside a ROWS-tall window.
			const top = computed(() => Math.max(0, Math.min(index() - ROWS + 1, entries().length - ROWS, index())));
			const visible = computed(() => entries().slice(top(), top() + ROWS));

			const move = (delta: number) => cursor.set(Math.max(0, Math.min(entries().length - 1, index() + delta)));
			const resetCursor = () => cursor.set(0);

			const onKey = (key: KeyEvent): boolean => {
				if (key.kind === "release") return false;
				const action = KEYS[key.id];
				if (action) {
					const entry = selected();
					if (TAB_ACTIONS[tab()][action] && (entry || ACTIONS_WITHOUT_ENTRY[action])) {
						done({
							action,
							entry,
							state: { tab: tab(), scope: scope(), query: query(), cursor: index() },
						});
					}
					return true;
				}
				switch (key.id) {
					case "escape":
						done(undefined);
						return true;
					case "up":
						move(-1);
						return true;
					case "down":
						move(1);
						return true;
					case "pageup":
						move(-ROWS);
						return true;
					case "pagedown":
						move(ROWS);
						return true;
					case "tab":
					case "shift+tab": {
						const step = key.id === "tab" ? 1 : SCOPES.length - 1;
						scope.set(SCOPES[(SCOPES.indexOf(scope()) + step) % SCOPES.length]!);
						resetCursor();
						return true;
					}
					case "left":
					case "right":
						if (tabs.length > 1) {
							tab.set(tabs[(tabs.indexOf(tab()) + 1) % tabs.length]!);
							resetCursor();
						}
						return true;
					case "backspace":
						query.set(query().slice(0, -1));
						resetCursor();
						return true;
					case "ctrl+u":
						query.set("");
						resetCursor();
						return true;
				}
				if (key.text && !key.id.startsWith("ctrl+") && !key.id.startsWith("alt+")) {
					query.set(query() + key.text);
					resetCursor();
				}
				return true;
			};

			const line = (spans: () => { t: string; s?: string }[], props: object = {}) => jsx("text", { spans, ...props });
			return jsx("col", {
				onKey,
				children: [
					line(() => [
						...tabs.flatMap(t => [
							{ t: t === "drafts" ? "Drafts" : "Prompts", s: t === tab() ? "accent strong" : "muted" },
							{ t: "   " },
						]),
						{ t: "scope: ", s: "muted" },
						{ t: scope(), s: "strong" },
						{ t: tabs.length > 1 ? "   tab scope · ←/→ switch" : "   tab scope", s: "dim" },
					]),
					line(() => [
						{ t: "search: ", s: "muted" },
						{ t: query() || "type to filter", s: query() ? undefined : "dim" },
					]),
					() =>
						entries().length === 0
							? line(() => [{ t: tab() === "drafts" ? "No drafts here." : "No prompts here.", s: "muted" }])
							: visible().map((entry, row) => {
									const on = top() + row === index();
									return line(
										() => [
											{ t: on ? "› " : "  ", s: "accent" },
											{ t: entry.title || entry.text.trim().split("\n")[0] || "(empty)", s: on ? "strong mark" : undefined },
											{ t: `  ${entry.meta}`, s: "dim" },
										],
										{ truncate: "end", wrap: "none" },
									);
								}),
					line(() => [{ t: entries().length > ROWS ? `${index() + 1}/${entries().length}` : "", s: "dim" }]),
					() => {
						const entry = selected();
						return entry ? jsx("text", { text: entry.text, wrap: "word", lines: 8, truncate: "end" }) : undefined;
					},
					line(() => [{ t: HINTS[tab()], s: "muted" }]),
				],
			});
		},
		{ overlay: true },
	);
}
