import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { splitFrontmatter, writePromptFile } from "../src/prompts.ts";
import { addDraft, emptyShelf, listDrafts, portableText, ShelfStore, takeAutoRestore } from "../src/store.ts";

const here = { cwd: "/p/a", sessionId: "s1" };
const draft = (text: string, extra: object = {}) => ({ text, origin: "stash" as const, ...here, ...extra });

test("scopes, search, newest first", () => {
	const data = emptyShelf();
	addDraft(data, draft("fix the login bug", { createdAt: 1 }), 50);
	addDraft(data, draft("other session", { sessionId: "s2", createdAt: 2 }), 50);
	addDraft(data, draft("other project", { cwd: "/p/b", sessionId: "s3", createdAt: 3 }), 50);
	expect(listDrafts(data, "session", here).map(d => d.text)).toEqual(["fix the login bug"]);
	expect(listDrafts(data, "project", here).map(d => d.text)).toEqual(["other session", "fix the login bug"]);
	expect(listDrafts(data, "all", here)).toHaveLength(3);
	expect(listDrafts(data, "all", here, "LOGIN fix").map(d => d.text)).toEqual(["fix the login bug"]);
});

test("same text replaces the old copy, keeps label and stash origin; cap drops oldest", () => {
	const data = emptyShelf();
	addDraft(data, draft("a", { createdAt: 1, label: "keep" }), 2);
	addDraft(data, draft("a", { createdAt: 2, origin: "cleared" }), 2);
	expect(data.drafts).toHaveLength(1);
	expect(data.drafts[0]).toMatchObject({ label: "keep", origin: "stash", createdAt: 2 });
	addDraft(data, draft("b", { createdAt: 3 }), 2);
	addDraft(data, draft("c", { createdAt: 4 }), 2);
	expect(data.drafts.map(d => d.text)).toEqual(["b", "c"]);
});

test("auto-restore takes this session's newest flagged draft once", () => {
	const data = emptyShelf();
	addDraft(data, draft("old", { createdAt: 1, autoRestore: true }), 50);
	addDraft(data, draft("new", { createdAt: 2, autoRestore: true }), 50);
	addDraft(data, draft("theirs", { createdAt: 3, autoRestore: true, sessionId: "s2" }), 50);
	expect(takeAutoRestore(data, here)?.text).toBe("new");
	expect(takeAutoRestore(data, here)).toBeUndefined();
	expect(data.drafts.map(d => d.text)).toEqual(["old", "theirs"]);
});

test("skill chips become /skill: tokens; attachment chips are refused", () => {
	expect(portableText("use ✦ humanizer and \uF0EB team/review-pr.v2 then SK ponytail")).toBe(
		"use /skill:humanizer and /skill:team/review-pr.v2 then /skill:ponytail",
	);
	expect(portableText("TASK done, plain #3 text")).toBe("TASK done, plain #3 text");
	for (const chip of ["📄 #1", "📷 #2", "\uF15C #1", "img #1", "🔒 #token"]) {
		expect(portableText(`look at ${chip} please`)).toBeUndefined();
	}
});

test("store refuses to overwrite a corrupt file", () => {
	const file = join(mkdtempSync(join(tmpdir(), "shelf-")), "shelf.json");
	const store = new ShelfStore(file);
	store.update(data => addDraft(data, draft("x"), 50));
	expect(store.read().drafts[0]?.text).toBe("x");
	writeFileSync(file, "{oops");
	expect(() => store.update(() => {})).toThrow();
	expect(readFileSync(file, "utf8")).toBe("{oops");
});

test("prompt files round-trip frontmatter and refuse clashes", () => {
	const dir = mkdtempSync(join(tmpdir(), "prompts-"));
	const path = writePromptFile(dir, "Bug Report!", "Line one\nmore");
	expect(path.endsWith("bug-report.md")).toBe(true);
	const parsed = splitFrontmatter(readFileSync(path, "utf8"));
	expect(parsed).toMatchObject({ body: "Line one\nmore", description: "Line one" });
	expect(() => writePromptFile(dir, "bug report", "x")).toThrow("already exists");
});
