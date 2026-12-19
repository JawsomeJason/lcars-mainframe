#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { scan } = require('../lib/lesson-scan');

const USAGE = `compartment-proof <codename> --compartment <folder> --outside <folder>... [--deny <file>]

Proves a compartment's canary stays inside it. Reads the canary from ~/.config/jobs/<codename>/canary
and, unless --deny is given, names from ~/.config/jobs/forbidden-names. Checks that the canary is in the
compartment, then searches each outside folder's file names, file contents and git objects, read-only.
Prints counts and paths, never the canary or a name.
Exit 0: nothing found outside. 1: found outside. 2: usage error or the canary is missing from the compartment.`;

function fail(message) {
  process.stderr.write(message + '\n');
  process.exit(2);
}

const argv = process.argv.slice(2);
const name = argv.shift();
if (!name || !/^[a-z0-9-]+$/.test(name)) fail(USAGE);
const outside = [];
let compartment, denyFile = path.join(os.homedir(), '.config', 'jobs', 'forbidden-names');
for (let i = 0; i < argv.length; i++) {
  const value = argv[i + 1] ?? fail(USAGE);
  if (argv[i] === '--compartment') compartment = value;
  else if (argv[i] === '--outside') outside.push(value);
  else if (argv[i] === '--deny') denyFile = value;
  else fail(USAGE);
  i++;
}
if (!compartment || !outside.length) fail(USAGE);
for (const dir of [compartment, ...outside]) if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) fail(`Not a folder: ${dir}`);

const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l !== '#' && !l.startsWith('# ')) : []);
const [canary] = read(path.join(os.homedir(), '.config', 'jobs', name, 'canary'));
if (!canary) fail(`No canary in ~/.config/jobs/${name}/canary.`);
const terms = [canary, ...read(denyFile)];
const label = (entry) => (entry === 1 ? 'canary' : `deny entry ${entry - 1}`);
const hits = (where, text) => scan('x.md', text, terms).filter((f) => f.kind === 'deny-term').map((f) => ({ where, what: label(f.entry) }));

function* files(dir) {
  for (const rel of fs.readdirSync(dir, { recursive: true })) {
    if (rel.split(path.sep).includes('.git')) continue;
    const full = path.join(dir, rel);
    const stat = fs.lstatSync(full);
    if (stat.isFile()) yield { rel, full };
  }
}

function searchTree(dir) {
  const found = [];
  for (const { rel, full } of files(dir)) {
    const nameHits = hits(path.join(dir, '<path withheld>') + ' (name)', rel);
    const shown = nameHits.length ? path.join(dir, '<path withheld>') : full;
    found.push(...nameHits, ...hits(shown, fs.readFileSync(full, 'utf8')));
  }
  return found;
}

function searchGit(dir) {
  if (!fs.existsSync(path.join(dir, '.git'))) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const git = spawn('git', ['-C', dir, 'cat-file', '--batch-all-objects', '--batch'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const found = new Map();
    let tail = '';
    git.stdout.setEncoding('utf8');
    git.stdout.on('data', (chunk) => {
      const text = tail + chunk;
      for (const h of hits(`${dir} (git objects)`, text)) found.set(h.what, h);
      tail = text.slice(-512);
    });
    git.on('close', (code) => (code ? reject(Error(`git cat-file failed in ${dir}`)) : resolve([...found.values()])));
  });
}

(async () => {
  if (!searchTree(compartment).some((h) => h.what === 'canary')) fail(`The canary is not in ${compartment}; plant it before proving anything.`);
  let total = 0;
  for (const dir of outside) {
    const found = [...searchTree(dir), ...(await searchGit(dir))];
    total += found.length;
    process.stdout.write(`${dir}: ${found.length} found\n`);
    for (const f of found) process.stdout.write(`  ${f.where}: ${f.what}\n`);
  }
  process.stdout.write(total ? `FAIL: ${total} found outside the compartment.\n` : 'PASS: nothing found outside the compartment.\n');
  process.exit(total ? 1 : 0);
})();
