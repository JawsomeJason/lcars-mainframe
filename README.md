# lcars-mainframe

**[Read the docs](https://jawsomejason.github.io/lcars-mainframe/)**

LCARS installs, upgrades and runs a **Memory Alpha vault**: an Obsidian folder that works as a backend. You write in `00 Human/`. Scripts and any AI tool work in `Machine/`, following the `AGENTS.md` in each folder. Your daily numbers are filled by small programs called connectors, not typed by an AI.

Everything is plain Markdown and plain scripts. No AI is needed for the core: collecting numbers, scheduling, daily notes, dashboards and upgrades all run without one.

## Install

Needs Node 22 or later. Git is optional; with it, upgrades merge your edits automatically.

```sh
npm i -g github:JawsomeJason/lcars-mainframe
lcars init ~/Notes          # shows every file it will add, then asks
```

Open `~/Notes` in Obsidian, then run the onboarding workflow with your AI tool: `Machine/Workflows/onboarding/`.

## Use

```sh
lcars status                # version, core files you changed, connector health
lcars collect --dry-run     # read every tracked number, write nothing
lcars collect               # write them into today's daily note
lcars doctor                # health check: vault, schedule, last run, connectors; exit 1 on a failure
lcars hygiene               # report on the notes: broken links, orphans, missing types, stopped numbers (docs/hygiene.md)
lcars start --at 07:00 --env-file ~/.env.lcars   # collect every day (launchd on macOS)
lcars restart               # after a Node upgrade: keeps time and env file, re-pins node and PATH
lcars stop                  # turn the daily run off
lcars upgrade               # after reinstalling a newer lcars-mainframe
```

## Connectors

A connector is a folder in `local/connectors/` with a `connector.json` and any program that prints numbers:

```json
{
  "description": "Open pull requests assigned to me.",
  "properties": ["open_prs"],
  "run": ["node", "open-prs.cjs"],
  "env": ["GITHUB_TOKEN"],
  "bin": []
}
```

The program prints a JSON object (`{"open_prs": 3}`), `key=value` lines, or one bare number. A connector runs when its property is listed, empty, in the frontmatter of `00 Human/80 Templates/Daily.md`. A failure is written as `unknown`, never `0`. See `local/AGENTS.md` in a vault for the full rules, and `connectors/youtube/` here for an example.

A **journal connector** writes what happened into the daily notes' `## Activity` log instead of a number. Its `connector.json` has `"journal": "github"` in place of `properties`, and its program prints one JSON event per line: `{"at": "2026-11-18T14:30:00Z", "text": "Opened PR: Fix login (app#12)", "link": "https://github.com/..."}`. `lcars collect` runs it after the numbers and adds `- 14:30 [github] Opened PR: Fix login (app#12) [link](https://github.com/...)` to the note of the event's local day, once: a line already in the note (or, for an event with a link, one with the same time, tag and link) is skipped, so a rerun adds nothing. Events older than 31 days are skipped, at most 200 lines per connector are added per run, and outside text is made safe in Obsidian.

## Keep accounts apart

`Machine/Work/<codename>/` holds one compartment per Claude account, such as a work account, walled off from the rest of the vault. `hooks/vault-boundary.js` is a Claude Code `PreToolUse` hook that enforces it on every tool call:

- A compartment's account may reach only that compartment.
- The personal accounts may reach the vault outside `Machine/Work/*/`, and no compartment.
- A search rooted at `Machine/Work/` or any folder above it is refused for every account.
- Any other account, or a signed-out session, is refused anywhere in the vault.
- No session may touch the hook's own folder or its per-session cache, so a session cannot rewrite its config or forge its account.

The hook reads every string in the tool input, not only known path fields, so it also covers MCP tools. It resolves `~`, `$HOME`, relative paths, chained `cd`, `pushd` and `git -C` targets, quoted and escaped spaces, shell globs and symlinks, and compares paths without case. It skips text the tool writes, such as `content`, `new_string`, `new_source` and the body of each `cat > path <<'EOF'` heredoc that opens a Bash command. Before each `cat`, only `mkdir`, `cd`, `touch` and `chmod` steps and one-letter variables may come, and their words may hold only plain path characters and simple variables. It checks the account with `claude auth status` once per session, only when a call reaches the vault.

Install it once per machine, from a terminal, since the hook refuses any session that edits its folder:

```sh
mkdir -m 700 -p ~/.claude/hooks/vault-boundary
cp hooks/vault-boundary.js ~/.claude/hooks/vault-boundary/
cat > ~/.claude/hooks/vault-boundary/config.json <<'JSON'
{"vault": "/Users/you/memory-alpha", "personal": ["you@example.com"], "compartments": {"harbor": ["you@work.example"]}}
JSON
```

Then add `node "$HOME/.claude/hooks/vault-boundary/vault-boundary.js" "$HOME/.claude/hooks/vault-boundary/config.json"` as a `PreToolUse` hook with matcher `*` in `~/.claude/settings.json`. The hook also keeps `~/.local/state/lcars`, where `vault-search` stores its index, for personal accounts. Decisions go to `vault-boundary.log` beside the config, with roles and codenames, never emails.

The hook has four limits. A script can still read what it opens itself, such as `node script.js` with no vault path on its command line. A search rooted at `/` is not refused, so that code which splits on a slash is not mistaken for one. The hook does not see a hard link. Files that sync to another machine are outside its reach.

The hook does not parse the shell, so a lone `~` counts as the home folder, even as bash's `=~` or awk's `~` operator. The text of an `orca orchestration send`, `reply` or `ask` is not read as a path when that message is the whole command.

## Ask the vault

`vault-search` tells a bot what the vault already knows, and `daily-log` fills in yesterday's daily note. Neither uses an AI model. See [docs/vault-search.md](docs/vault-search.md).

## Make it yours without forking

- **Rules:** put an `AGENTS.local.md` next to any `AGENTS.md`. Your file wins.
- **Workflows and connectors:** put them in `local/workflows/<name>/` and `local/connectors/<name>/`. One with the same name as a core one replaces it.
- **Core files:** edit them if you want. `lcars upgrade` merges your edit with the new version. When both changed the same lines, your file stays as it is and the new version is written beside it as `<file>.new`.

`lcars` tracks what it installed in `.lcars/` inside the vault. Keep that folder; sync it with the rest of the vault.

## Theme

New vaults use the LCARS theme, generated from [lcars-design-system](https://github.com/JawsomeJason/lcars-design-system) tokens: the LCARS palette, headings in the accent colors, properties and tags as pills. Pick the era (TNG, VOY, FC, NEM, PIC or LD) in Settings › Style Settings › LCARS. To change the theme, change the design system or `theme/build.mjs`, then `npm run build:theme`; never edit the generated CSS.

## Credits

The vault layout, workflows and the Human vs Machine split come from Eric Michaud's EMAI (Easy Machine AI) Starter Vault, shown in his video [Build an Obsidian BACKEND Not a Second Brain!](https://youtu.be/4z2i6UsQG1k). Community: <https://www.skool.com/easymachineai>.

Design notes: [docs/design.md](docs/design.md).

LCARS was designed by Michael Okuda for *Star Trek: The Next Generation* and belongs to Paramount. This is a fan project, not affiliated with or endorsed by Paramount.
