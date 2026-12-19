#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { scan } = require('../lib/lesson-scan');

const DEFAULT_DENY = path.join(os.homedir(), '.config', 'jobs', 'forbidden-names');

const USAGE = `lesson-scan [--deny <file>...] <note or folder>...

Blocks a note from moving up to the personal side when its path or text holds a deny-list entry,
such as a compartment canary or a name, or its path is not lowercase words joined by hyphens ending in .md.
It also blocks an empty folder.
With no --deny it reads ${DEFAULT_DENY}. Deny files hold one entry per line; blank lines and lines starting with "# " are skipped.
Keep them on the compartment's device only. Output names each entry by its deny file and line, never by its text.
Exit 0: clean. 1: blocked. 2: usage error, or a deny file missing or empty.`;

function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(2);
}

const denyFiles = [], targets = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--deny') denyFiles.push(argv[++i] ?? fail(USAGE));
  else if (argv[i].startsWith('-')) fail(USAGE);
  else targets.push(argv[i]);
}
if (!targets.length) fail(USAGE);
if (!denyFiles.length) denyFiles.push(DEFAULT_DENY);

for (const t of targets) if (!fs.existsSync(t)) fail(`Not found: ${t}`);

const deny = [], where = [];
for (const f of denyFiles) {
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) fail(`Deny file not found: ${f}`);
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((raw, i) => {
    const l = raw.trim();
    if (!l || l === '#' || l.startsWith('# ')) return;
    deny.push(l);
    where.push(`${f}:${i + 1}`);
  });
}
if (!deny.length) fail('The deny list is empty; refusing to pass anything.');

function* notes(target) {
  const root = path.basename(path.resolve(target));
  if (!fs.lstatSync(target).isDirectory()) return yield { rel: root, full: target, shown: target };
  const entries = fs.readdirSync(target, { recursive: true });
  if (!entries.length) yield { rel: root, shown: target, problem: 'empty folder' };
  for (const sub of entries) {
    const full = path.join(target, sub);
    const item = { rel: [root, ...sub.split(path.sep)].join('/'), full, shown: full };
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) { if (!fs.readdirSync(full).length) yield { ...item, problem: 'empty folder' }; }
    else yield stat.isFile() ? item : { ...item, problem: 'not a regular file' };
  }
}

let blocked = 0;
for (const target of targets) {
  for (const { rel, full, shown, problem } of notes(target)) {
    const findings = problem ? [{ problem }] : scan(rel, fs.readFileSync(full, 'utf8'), deny);
    for (const f of findings) {
      blocked++;
      if (f.problem) process.stdout.write(`${shown}: ${f.problem}\n`);
      else if (f.kind === 'file-name') process.stdout.write(`${shown}: not a neutral path\n`);
      else process.stdout.write(`${shown}:${f.line || 'path'}: deny entry ${where[f.entry - 1]}\n`);
    }
  }
}
if (blocked) process.stderr.write(`Blocked: ${blocked} finding(s). Fix them on the compartment side before moving anything up.\n`);
process.exit(blocked ? 1 : 0);
