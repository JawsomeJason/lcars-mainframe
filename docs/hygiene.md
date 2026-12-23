# Check the vault's health

`lcars hygiene` reads every note outside `Machine/Work/` and writes a short report to `Machine/Outputs/vault-hygiene.md`. It uses no AI and no network. `lcars doctor` checks the install and the connectors. `lcars hygiene` checks the notes.

## Run it

```sh
lcars hygiene --dry-run      # print the report, write nothing
lcars hygiene                # write the report
lcars hygiene --fix          # list the safe repairs, write nothing
lcars hygiene --fix --yes    # make them
```

The report compares its totals with the last run on an earlier day. The history table in the report is the only record of earlier runs, so keep it. `bin/daily-log.js` also reads it, and logs each run in that day's note.

## What it counts

| Check | Counted | Left out |
|---|---|---|
| Broken links | A `[[link]]` that no visible file answers to, by name or by the end of its path | Code, HTML comments, placeholders such as `{{title}}`, template folders, links into `Machine/Work/` |
| Orphans | A note that no other note links to, with a `[[link]]` or a Markdown link | `Machine/Outputs/`, daily notes |
| Duplicate titles | Notes that share a title. The title is the `title` property, else the first heading, else the file name | |
| No type | A note with no value in `type` | |

Every check except broken links also leaves out `AGENTS.md`, `CLAUDE.md`, `SKILL.md`, `FINDINGS.md`, everything in `Machine/Workflows/` and `local/`, and notes at the top of the vault. No check reads a `_versions/` folder, which holds old copies of mirrored notes.

A link that names only a note inside a compartment, with no path, looks like any other broken link. The report then prints that name.

**Top fixes** and the lists below it also cover the jobs that feed the vault:

- **Missed days.** A past day has no daily note, or its note has no reading for any tracked number.
- **Numbers that stopped.** A tracked number has had no reading for 3 days or more. The `vault_*` numbers are left out, because `bin/daily-log.js` fills them. The report separates a number whose connector fails from a number that no connector fills.
- **False zeros.** A number reads `0`, but its other readings are all 10 or more, and there are at least 5 of them. A number that is often small, such as a count of meetings, is never flagged.
- **Quiet jobs.** An `## Activity` tag appears on at least 5 days, and on at least 60% of the days between its first line and its last, but missed some of the last 7. A tag that has been silent for 30 days counts as retired.
- **Workflows with no recorded run.** `FINDINGS.md` has no dated entry, and no Activity line carries the workflow's name.
- **Sync conflict copies.** Syncthing kept a `.sync-conflict-` file, so two devices edited one note.

## What `--fix` changes

`--fix` changes notes under `Machine/` only. It makes two repairs:

- **A broken link**, when its text matches the name, title or alias of exactly one note. The comparison ignores case and treats punctuation as a space. The link keeps the text that it showed before.
- **A missing `type`**, when the folder decides it: `output` in `Machine/Outputs/`, and `adr`, `runbook` or `reference` in the matching `Machine/Home/` folder. A note named `index` or `README` gets `index`.

Before it changes a note, it copies the note to `.lcars/hygiene-undo/`. The last line of output is the command that puts every copy back. That command also discards any edit made to those notes after the repair.

A program that rewrites its own notes drops the added `type`. Fix the program too.

## Run it every week

`launchd/vault-hygiene.plist` runs the report on Sunday at 08:00. It never passes `--fix`. Nothing installs it for you. To install it:

```sh
f=~/Library/LaunchAgents/lcars.vault-hygiene.plist && sed -e "s|@REPO@|$HOME/code/lcars-mainframe|g" -e "s|@VAULT@|$HOME/Sync/memory-alpha|g" -e "s|@HOME@|$HOME|g" ~/code/lcars-mainframe/launchd/vault-hygiene.plist > "$f" && launchctl bootstrap gui/$(id -u) "$f"
```

Install it on one machine only, because two machines would write the same report through Syncthing.
