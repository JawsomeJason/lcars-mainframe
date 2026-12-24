#!/bin/sh
# Usage: compartment-move.sh <codename> [personal vault] [destination]
# Moves <vault>/Machine/Work/<codename> into its own Obsidian vault and Syncthing folder,
# shared with no device, and plants a canary note whose value is kept in ~/.config/lcars/<codename>/canary.
set -eu -o pipefail

die() { echo "compartment-move: $*" >&2; exit 2; }

name=${1:-}
case "$name" in '' | *[!a-z0-9-]*) die "usage: compartment-move.sh <codename> [vault] [destination]; codename is lowercase letters, digits and hyphens" ;; esac
vault=${2:-$HOME/Sync/memory-alpha}
dest=${3:-$HOME/Sync/$name}
st=${SYNCTHING:-syncthing}
keys=${LCARS_KEYS_DIR:-$HOME/.config/lcars}/$name

[ -d "$vault" ] || die "no vault at $vault"
vault=$(cd "$vault" && pwd -P)
parent=$(cd "$(dirname "$dest")" 2>/dev/null && pwd -P) || die "parent of $dest does not exist"
dest=$parent/$(basename "$dest")
case "$dest/" in "$vault"/*) die "$dest is inside the personal vault" ;; esac
case "$vault/" in "$dest"/*) die "the personal vault is inside $dest" ;; esac
[ -e "$dest" ] && die "$dest already exists"
"$st" cli config folders list | grep -qx "$name" && die "Syncthing already has a folder with id $name"

src=$vault/Machine/Work/$name
mkdir "$dest"
if [ -d "$src" ]; then
  cp -Rp "$src/." "$dest/"
  diff -r "$src" "$dest" > /dev/null || die "copy differs from $src; nothing removed"
  rm -rf "$src"
  rmdir "$vault/Machine/Work" 2>/dev/null || true
fi
mkdir -p "$dest/.obsidian"
printf '.obsidian/workspace*.json\n.DS_Store\n' > "$dest/.stignore"

umask 077
mkdir -p "$keys"
canary=CANARY-$name-$(openssl rand -hex 8)
printf '%s\n' "$canary" > "$keys/canary"
printf '# Canary\n\n%s\n\nThis string must never appear outside this compartment.\n' "$canary" > "$dest/$canary.md"

"$st" cli config folders add --id "$name" --label "$name" --path "$dest" --type sendreceive
echo "moved: $dest (Syncthing folder $name, no devices); canary value in $keys/canary"
