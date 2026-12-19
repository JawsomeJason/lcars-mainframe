# Machine: your side

This is where agents and scripts work. Write and edit freely: drafts, research, logs, intermediate files, finished outputs. The owner does not need this side to be tidy, but they need to be able to find what you made.

| Folder | What goes here |
|---|---|
| `Workflows/` | Repeatable jobs, one folder each. Read `Workflows/AGENTS.md` before running or adding one. |
| `Outputs/` | Deliverables and drafts. One folder per job: `YYYY-MM-DD <short name>/`. |
| `Work/` | Walled compartments, one folder per account: `Work/<codename>/`. Read `Work/AGENTS.md` first; a hook refuses any other account. |
| `_templates/` | Note properties and one template per note type. Read `_templates/AGENTS.md` before writing a note. |

## Rules

- Link anything you make from today's daily note `## Activity` line, so the owner can find it.
- Do not move your output into `00 Human/`. The owner promotes what they want to keep as their own.
- No secrets in files. Scripts read keys from environment variables.
- Daily numbers come from connectors in `local/connectors/`, run by `lcars collect`. Do not write numbers into notes yourself.

> **Owner overrides:** if an `AGENTS.local.md` sits beside this file, read it next. Where the two disagree, `AGENTS.local.md` wins.
