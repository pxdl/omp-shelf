# omp-shelf

Drafts and saved prompts for [oh-my-pi](https://github.com/can1357/oh-my-pi) (omp). Put a half-written prompt on the shelf, send something else, and bring the draft back later. Keep reusable prompts next to your drafts, and publish the ones you use often as `/commands`.

## Install

```sh
omp plugin install omp-shelf
```

Requires omp 19.2 or later. Restart omp (or run `/reload`) afterwards.

## Drafts

| Key / command | What it does |
| --- | --- |
| `Ctrl+Shift+S` or `/stash` | Moves the input box to the shelf and clears it. `/stash some text` shelves that text instead. |
| `Ctrl+Shift+R` | Restores the only draft in scope, or opens the shelf when there are several. |
| `/shelf` | Opens the shelf. `/shelf prompts` opens it on the Prompts tab. |

- When you send a message, the draft you stashed in that session comes back into the input box (like Claude Code's stash).
- Drafts you clear with `Ctrl+C` are also saved, marked `cleared`, so a cleared prompt is never lost.
- Restoring into a non-empty input box swaps: what you had typed goes on the shelf.
- A line above the input box shows the newest draft and how many are shelved for this project.
- Drafts are saved on disk and survive restarts. The same text is kept once per project, and the oldest are dropped past `maxDrafts`.

Only text is shelved: omp's extension API reads the input box as plain text. Skill chips are kept as `/skill:name` and turn back into chips once you edit or send the draft. Mention chips (`pr://`, `agent://` and the like) keep only their label, so the link is lost. A draft with a pasted block, image, audio or secret chip is not stashed; the input box is left as is, and omp's own `Ctrl+C` then `Up` recall still keeps it whole.

## Saved prompts

The Prompts tab lists two kinds of prompt:

- **Saved prompts**, kept in the shelf file. Insert them with Enter.
- **Published prompts**: omp prompt templates (`prompts/*.md` in your agent folder, or `.omp/prompts/*.md` in a project). These are real `/commands`. Your existing templates show up here too.

`Ctrl+S` on a saved prompt publishes it as a `/command`, and on a published one turns it back into a saved prompt. `Ctrl+G` moves a prompt between global and the current project. Run `/reload` after publishing or renaming so omp picks up the change.

## The shelf picker

Type to search. `Tab` cycles the scope: this session, this project, everywhere. `←`/`→` switches between Drafts and Prompts.

| Key | Drafts | Prompts |
| --- | --- | --- |
| `Enter` | Restore (removes it from the shelf) | Insert into the input box |
| `Ctrl+Y` | Restore a copy, keep it shelved | |
| `Ctrl+E` | Edit | Edit |
| `Ctrl+R` | Label | Rename |
| `Ctrl+S` | Save as a prompt | Publish / unpublish |
| `Ctrl+G` | | Global / project |
| `Ctrl+N` | | New prompt from the input box |
| `Delete` | Delete | Delete |
| `Ctrl+X` | Delete every draft in view | |
| `Esc` | Close | Close |

## Settings

Change them in `/settings` (plugins) or with `omp plugin config omp-shelf --set key=value`. Restart omp after changing keys.

| Setting | Default | |
| --- | --- | --- |
| `stashKey` | `ctrl+shift+s` | Stash shortcut |
| `restoreKey` | `ctrl+shift+r` | Restore / open shortcut |
| `layout` | `tabs` | `tabs`: one picker with both tabs. `separate`: `/shelf` shows drafts, `/prompts` shows prompts |
| `defaultScope` | `project` | `session`, `project` or `all` |
| `autoRestore` | `true` | Restore the stashed draft after you send a message |
| `captureCleared` | `true` | Save drafts cleared with `Ctrl+C` |
| `widget` | `true` | Show the draft line above the input box |
| `maxDrafts` | `50` | Drafts kept |

`Ctrl+Shift+S` and `Ctrl+Shift+R` need a terminal that reports Shift with Ctrl (kitty keyboard protocol: Ghostty, kitty, WezTerm, iTerm2, recent Windows Terminal). Elsewhere, pick other keys.

## Storage

Drafts and saved prompts live in `shelf.json` in your omp agent folder (per omp profile). Published prompts are plain Markdown files where omp looks for prompt templates.

## License

MIT
