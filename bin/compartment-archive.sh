#!/bin/sh
# Usage: compartment-archive.sh <codename> <compartment folder> <output folder> [keep]
# Writes <output>/<codename>-YYYY-MM-DD.tar.age, encrypted to ~/.config/jobs/<codename>/age.pub, and keeps the newest [keep] (default 8).
# Only the public key is needed here; the private key stays wherever restores happen.
set -eu -o pipefail

die() { echo "compartment-archive: $*" >&2; exit 2; }

name=${1:-}
src=${2:-}
out=${3:-}
keep=${4:-8}
case "$name" in '' | *[!a-z0-9-]*) die "usage: compartment-archive.sh <codename> <compartment folder> <output folder> [keep]" ;; esac
case "$keep" in '' | *[!0-9]* | 0) die "keep must be a positive number" ;; esac
[ -d "$src" ] || die "no compartment folder at $src"
pub=$HOME/.config/jobs/$name/age.pub
[ -s "$pub" ] || die "no recipient at $pub; create it with: age-keygen -o <private key path> && age-keygen -y <private key path> > $pub"
grep -q "AGE-SECRET-KEY" "$pub" && die "$pub holds a private key; keep only the public line there"
mkdir -p "$out"
src=$(cd "$src" && pwd -P)
out=$(cd "$out" && pwd -P)
case "$out/" in "$src"/*) die "the output folder is inside the compartment" ;; esac

file=$out/$name-$(date +%Y-%m-%d).tar.age
tmp=$file.partial
trap 'rm -f "$tmp"' EXIT
tar -C "$(dirname "$src")" -cf - "$(basename "$src")" | age -R "$pub" > "$tmp"
mv "$tmp" "$file"
ls -1 "$out" | grep -E "^$name-[0-9]{4}-[0-9]{2}-[0-9]{2}\.tar\.age$" | sort -r | tail -n +$((keep + 1)) | while read -r old; do rm -f "$out/$old"; done
echo "archived: $file"
