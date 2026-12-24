# Run a job compartment

A compartment holds one job's notes. It is its own Obsidian vault and its own Syncthing folder, outside the personal vault. Only lessons that pass `lesson-scan` move up to the personal vault.

The scripts in `bin/` need `age`, `git`, `node` 22 or later, and `syncthing`. Each script reads its secrets from `~/.config/lcars/<codename>/`, which is outside every vault and every synced folder. The names that must never move up are in `~/.config/lcars/deny-list`. To keep these files elsewhere, set `LCARS_KEYS_DIR` to the folder and `LCARS_DENY_LIST` to the list. A launchd job does not read your shell profile, so add `LCARS_KEYS_DIR` to `EnvironmentVariables` in its plist too.

Run every command in a plain terminal. A personal Claude session cannot run them, because the vault boundary hook refuses any command that reaches a compartment.

## Move a compartment out of the personal vault

1. Point the vault boundary hook at `~/Sync/harbor` first, so the hook guards the new folder before it exists. See [Update the hook](#update-the-hook).

2. Move the folder and create its Syncthing folder:

	```sh
	bin/compartment-move.sh harbor
	```

	The script copies `~/Sync/memory-alpha/Machine/Work/harbor` to `~/Sync/harbor`, checks the copy, and deletes the original. It makes `~/Sync/harbor` an Obsidian vault, plants a canary note, and saves the canary value in `~/.config/lcars/harbor/canary`. The new Syncthing folder `harbor` is shared with no device.

3. In Obsidian, open `~/Sync/harbor` as a vault.

4. Add any extra names that must never move up to `~/.config/lcars/deny-list`, one per line.

Syncthing deletes the old copy on the four other devices that share `memory-alpha`. A device with file versioning turned on keeps the deleted notes in its `.stversions` folder. Empty that folder on each device. The vault's git history on Majel also keeps any work note that was committed. The canary proof reports these leftovers by deny-list number.

## Update the hook

The hook needs its new code before its config changes, because the old code fails open on the new config shape. Run this line in a plain terminal:

```sh
cp /Users/jason/orca/workspaces/lcars-mainframe/compartment-prototypes/hooks/vault-boundary.js ~/.claude/hooks/vault-boundary/vault-boundary.js && node -e 'const os=require("os"),fs=require("fs"),f=os.homedir()+"/.claude/hooks/vault-boundary/config.json",c=JSON.parse(fs.readFileSync(f,"utf8")),a=c.compartments.harbor;c.compartments.harbor={path:os.homedir()+"/Sync/harbor",accounts:Array.isArray(a)?a:a.accounts};fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
```

After PR 3 merges, copy the hook from `/Users/jason/code/lcars-mainframe/hooks/vault-boundary.js` instead.

## Back up a compartment every week

1. Create the key pair once. Keep the private key off Majel's synced folders, and store a copy in your password manager:

	```sh
	age-keygen -o ~/.config/lcars/harbor/age.key
	age-keygen -y ~/.config/lcars/harbor/age.key > ~/.config/lcars/harbor/age.pub
	```

2. Schedule the archive weekly, Sunday at 03:00. A Claude session cannot run it, so launchd does. Install the job from `launchd/compartment-archive.plist`:

	```sh
	f=~/Library/LaunchAgents/lcars.compartment-archive.harbor.plist && sed -e "s|@REPO@|$HOME/code/lcars-mainframe|g" -e "s|@HOME@|$HOME|g" -e "s|@CODENAME@|harbor|g" ~/code/lcars-mainframe/launchd/compartment-archive.plist > "$f" && launchctl bootstrap gui/$(id -u) "$f"
	```

	The job runs this command:

	```sh
	/Users/jason/code/lcars-mainframe/bin/compartment-archive.sh harbor /Users/jason/Sync/harbor "/Users/jason/Library/CloudStorage/Dropbox/Backups/compartments" 8
	```

	The script writes `harbor-YYYY-MM-DD.tar.age` and keeps the newest 8 archives. It reads only `age.pub`, so the machine that stores the archives cannot open them.

3. To restore, decrypt with the private key:

	```sh
	age -d -i ~/.config/lcars/harbor/age.key harbor-2026-12-26.tar.age | tar -xf -
	```

## Prove the canary stays inside

Run the proof after every change to the setup:

```sh
bin/compartment-proof.js harbor --compartment ~/Sync/harbor --outside ~/Sync/memory-alpha
```

The script checks that the canary is in the compartment. It then searches each `--outside` folder for the canary and for every entry in `~/.config/lcars/deny-list`. It searches file names, file contents, and every git object, and it changes nothing. It prints counts and paths, never the matched text. It exits 0 when nothing is found outside.

## Clean a job's names out of the personal vault

Run this in a plain terminal when the proof finds names in the personal vault. Pass `--move` once for each work connector in `local/connectors`:

```sh
bin/vault-clean.js --vault ~/Sync/memory-alpha --backup ~/.local/share/vault-backup-YYYY-MM-DD --stage ~/.local/share/vault-connectors-YYYY-MM-DD --move jira --codename harbor
```

The script stops at the first failure and prints counts, never a name. It runs these steps in order:

1. Writes a tar of the vault, `.git` included, into `--backup`.
2. Moves each `--move` connector into `--stage`.
3. Replaces each name in `~/.config/lcars/deny-list` with the codename, in every file and file name outside `.git`.
4. Makes a local branch for each branch that exists only on the remote, commits the result, rewrites the history of every branch with `git filter-repo`, and runs `git gc`. When `headroom` refuses, the script prints the reason and goes on.
5. Counts Syncthing version and conflict files.
6. Runs `lesson-scan` over the vault and searches every git object. It exits 0 only when nothing is found.

If a step fails, run the same command again. A rerun keeps an existing backup and skips connectors that are already staged.

Afterwards, move the staged connectors into the compartment's `connectors` folder, and empty `.stversions` in the vault folder on every other device. Then replace the history on GitHub. A force-push leaves the old commits reachable through the `refs/pull` refs of every pull request. Only GitHub support can purge those refs, so delete the repo, create it again empty, and push every branch:

```sh
gh auth refresh -h github.com -s delete_repo
gh repo delete JawsomeJason/memory-alpha --yes
gh repo create JawsomeJason/memory-alpha --private
git -C ~/Sync/memory-alpha push --force --all origin
```

Check that no commit on any branch holds a name. The command prints a count, which must be 0:

```sh
cd ~/Sync/memory-alpha && zsh -c 'deny() { grep -v -e "^$" -e "^#$" -e "^# " "${LCARS_DENY_LIST:-$HOME/.config/lcars/deny-list}"; }; echo $(( $(git grep -i -F -l -f <(deny) $(git rev-list --all) | wc -l) + $(git log --all --format="%an %ae %cn %ce %B" | grep -c -i -F -f <(deny)) ))'
```

## Move a lesson up

1. Write the lesson in a folder inside the compartment, such as `~/Sync/harbor/outbox`.
2. Scan it:

	```sh
	bin/lesson-scan.js --deny ~/.config/lcars/deny-list --deny ~/.config/lcars/harbor/canary ~/Sync/harbor/outbox
	```

3. If the scan exits 0, copy the lesson into the personal vault.

## Hand the compartment to the second Mac

Do these steps on the day the second Mac arrives.

1. On the second Mac, install Syncthing and Obsidian. Copy `~/.config/lcars/harbor/` and `~/.config/lcars/deny-list` from Majel to the second Mac over AirDrop or a USB drive, never over a synced folder.
2. On Majel, add the second Mac as a device. Share the `harbor` folder with it as a trusted device.
3. On the second Mac, accept the folder at `~/Sync/harbor`. Wait until Syncthing shows **Up to Date** on both machines.
4. On the second Mac, open `~/Sync/harbor` in Obsidian. Check that your notes are there.
5. On the second Mac, run the canary proof with only the compartment, to confirm that the canary arrived:

	```sh
	mkdir -p /tmp/empty
	bin/compartment-proof.js harbor --compartment ~/Sync/harbor --outside /tmp/empty
	```

6. On the second Mac, set an encryption password for Majel on the `harbor` folder. Store the password in your password manager, not on Majel.
7. On Majel, remove the `harbor` folder from Syncthing. Delete `~/Sync/harbor`.
8. On Majel, mark the second Mac as untrusted. Add the `harbor` folder back as **Receive Encrypted** at `~/Sync/harbor-encrypted`.
9. On the second Mac, run the canary proof against Majel's encrypted copy, copied over or mounted read-only:

	```sh
	bin/compartment-proof.js harbor --compartment ~/Sync/harbor --outside <copy of Majel's ~/Sync/harbor-encrypted>
	```

	The proof must print `PASS`. Syncthing encrypts file names and contents for an untrusted device, so neither the canary nor a name can appear there.

10. On Majel, run the proof against the personal vault one more time. Majel has no compartment now, so point `--compartment` at a folder that holds only a copy of the canary note:

	```sh
	bin/compartment-proof.js harbor --compartment /tmp/canary-only --outside ~/Sync/memory-alpha
	```

11. On Majel, delete `/tmp/canary-only`, `~/.config/lcars/harbor/canary`, and `~/.config/lcars/harbor/age.key`. Keep `age.pub` only if Majel still runs the weekly archive. Otherwise move the archive schedule to the second Mac.
