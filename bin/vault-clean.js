#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { variantPattern, variantRegExp, gitDenyEntries } = require('../lib/lesson-scan');

const USAGE = `vault-clean --vault <folder> --backup <folder> --stage <folder> [--move <connector>]... [--deny <file>] [--codename <name>]

Cleans a job's names out of a personal vault. Runs these steps in order and stops at the first failure:
1. backup: writes a tar of the vault, .git included, into --backup (mode 700).
2. connectors: moves each --move folder from local/connectors into --stage.
3. notes: replaces every deny entry and its variants with the codename in each file and file name outside .git,
   Syncthing version and conflict files included.
4. git: makes a local branch for each remote-only branch, commits the cleaned tree, rewrites every branch with
   git filter-repo so no object holds an entry, re-adds origin, expires reflogs and runs gc. It reports a
   headroom refusal and goes on.
5. copies: counts Syncthing version and conflict files left in the vault.
6. proof: runs lesson-scan over the vault and searches every git object and ref name.
With no --deny it reads ~/.config/jobs/forbidden-names; --codename defaults to romulus.
A rerun skips a backup and connectors already done, so after a failure run the same command again.
Prints counts and paths, never an entry. Exit 0: proof found nothing. 1: a step failed. 2: usage error.`;

function usage(message) {
  process.stderr.write((message ? message + '\n\n' : '') + USAGE + '\n');
  process.exit(2);
}

const opts = { move: [], deny: path.join(os.homedir(), '.config', 'jobs', 'forbidden-names'), codename: 'romulus' };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 2) {
  const flag = argv[i].replace(/^--/, '');
  const value = argv[i + 1] ?? usage(`${argv[i]} needs a value.`);
  if (flag === 'move') opts.move.push(value);
  else if (['vault', 'backup', 'stage', 'deny', 'codename'].includes(flag)) opts[flag] = value;
  else usage(`Unknown option ${argv[i]}.`);
}
if (!opts.vault || !opts.backup || !opts.stage) usage();
if (!/^[a-z0-9-]+$/.test(opts.codename)) usage('--codename takes lowercase letters, digits and hyphens.');

const say = (s) => process.stdout.write(s + '\n');
function fail(step, message) {
  process.stderr.write(`${step}: ${message}\nStopped. Nothing after this step ran.\n`);
  process.exit(1);
}
function run(step, cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options });
  if (r.status !== 0) {
    const reason = clean(`${r.stderr || ''}${r.stdout || ''}`.trim().split('\n').pop() || '');
    fail(step, `${cmd} ${cmd === 'git' ? args[2] : args[0] || ''} exited ${r.status ?? r.error?.code}${reason ? ': ' + reason : '.'}`);
  }
  return r.stdout;
}

// --replace-text leaves path names alone; this renames them with the same expressions, read from the file.
const RENAME_PATHS = `import os, re
g = globals()
if 'vault_clean_rules' not in g:
    g['vault_clean_rules'] = [(re.compile(rule[6:].encode()), new.encode()) for rule, new in
        (line.rstrip('\\n').split('==>') for line in open(os.environ['VAULT_CLEAN_REPLACE']) if line.strip())]
for rx, new in g['vault_clean_rules']:
    filename = rx.sub(new, filename)
return filename`;

const vault = fs.realpathSync(opts.vault);
const deny = fs.existsSync(opts.deny) ? fs.readFileSync(opts.deny, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l !== '#' && !l.startsWith('# ')) : [];
if (!deny.length) usage(`No entries in ${opts.deny}.`);
let patterns;
try { patterns = deny.map((t) => variantRegExp(t)); } catch (e) { usage(`${opts.deny}: ${e.message}`); }
const clean = (s) => patterns.reduce((acc, re) => acc.replace(re, opts.codename), s);
const hasName = (s) => patterns.some((re) => (re.lastIndex = 0, re.test(s)));

const synced = [path.join(os.homedir(), 'Sync'), vault];
const resolve = (p) => path.resolve(p.replace(/^~(?=\/|$)/, os.homedir()));
const backup = resolve(opts.backup);
const stage = resolve(opts.stage);
for (const [name, dir] of [['--backup', backup], ['--stage', stage]]) {
  if (synced.some((s) => dir === s || dir.startsWith(s + path.sep))) usage(`${name} must be outside every synced folder.`);
}
const work = path.join(vault, 'Machine', 'Work');
if (fs.existsSync(work) && fs.readdirSync(work, { withFileTypes: true }).some((e) => e.isDirectory())) {
  fail('start', 'a folder sits in Machine/Work, so a compartment may still live in the vault. Move it out first.');
}
if (!fs.existsSync(path.join(vault, '.git'))) fail('start', 'the vault has no .git folder.');

function* walk(dir, rel = '') {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? rel + '/' + entry.name : entry.name;
    if (r === '.git') continue;
    if (entry.isDirectory()) yield* walk(path.join(dir, entry.name), r);
    yield { rel: r, entry };
  }
}

const stamp = new Date().toISOString().slice(0, 10);
fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
fs.chmodSync(backup, 0o700);
const tarball = path.join(backup, `${path.basename(vault)}-${stamp}.tar.gz`);
if (fs.existsSync(tarball)) {
  say(`1 backup: kept the existing ${tarball}`);
} else {
  run('backup', 'tar', ['-czf', tarball, '-C', path.dirname(vault), path.basename(vault)]);
  fs.chmodSync(tarball, 0o600);
  const entries = run('backup', 'tar', ['-tzf', tarball]).split('\n').filter(Boolean).length;
  say(`1 backup: ${entries} entries in ${tarball}`);
}

const connectors = path.join(vault, 'local', 'connectors');
const moved = opts.move.filter((c) => !fs.existsSync(path.join(connectors, c)) && fs.existsSync(path.join(stage, c)));
const missing = opts.move.filter((c) => !/^[a-z0-9-]+$/.test(c) || (!moved.includes(c) && !fs.existsSync(path.join(connectors, c))));
if (missing.length) fail('connectors', `not found in local/connectors or ${stage}: ${missing.join(', ')}`);
fs.mkdirSync(stage, { recursive: true, mode: 0o700 });
fs.chmodSync(stage, 0o700);
for (const c of opts.move.filter((c) => !moved.includes(c))) {
  if (fs.existsSync(path.join(stage, c))) fail('connectors', `${path.join(stage, c)} already exists.`);
  fs.cpSync(path.join(connectors, c), path.join(stage, c), { recursive: true, preserveTimestamps: true });
  fs.rmSync(path.join(connectors, c), { recursive: true });
}
say(`2 connectors: ${opts.move.length - moved.length} moved to ${stage}, ${moved.length} already there`);

const isCopy = (rel) => rel.startsWith('.stversions/') || rel.includes('.sync-conflict-');
const area = (rel) => (isCopy(rel) ? (rel.startsWith('.stversions/') ? '.stversions' : 'conflict files') : rel.split('/').slice(0, rel.startsWith('Machine/') || rel.startsWith('local/') ? 2 : 1).join('/'));
const changed = new Map();
const count = (rel) => changed.set(area(rel), (changed.get(area(rel)) || 0) + 1);
for (const { rel, entry } of [...walk(vault)]) {
  const full = path.join(vault, rel);
  if (entry.isFile()) {
    const buf = fs.readFileSync(full);
    const text = buf.toString('utf8');
    if (!buf.includes(0) && Buffer.from(text, 'utf8').equals(buf) && hasName(text)) {
      fs.writeFileSync(full, clean(text));
      count(clean(rel));
    }
  }
  if (hasName(entry.name)) {
    if (fs.existsSync(path.join(path.dirname(full), clean(entry.name)))) fail('notes', `a cleaned name would replace an existing ${clean(rel)}; rename one of them first.`);
    fs.renameSync(full, path.join(path.dirname(full), clean(entry.name)));
    count(clean(rel) + ' (name)');
  }
}
say(`3 notes: ${[...changed.values()].reduce((a, b) => a + b, 0)} files changed`);
for (const [where, n] of [...changed].sort()) say(`  ${where}: ${n}`);

const git = (...args) => run('git', 'git', ['-C', vault, ...args]);
const origin = spawnSync('git', ['-C', vault, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout.trim();
if (hasName(origin)) fail('git', 'the origin URL holds a deny entry; point origin at a neutral URL first.');
for (const entry of fs.readdirSync(path.join(vault, '.git'), { withFileTypes: true })) {
  const file = path.join(vault, '.git', entry.name);
  if (entry.isFile() && !entry.name.endsWith('index') && hasName(fs.readFileSync(file, 'utf8'))) fs.writeFileSync(file, clean(fs.readFileSync(file, 'utf8')));
}
git('worktree', 'prune');
const blocks = git('worktree', 'list', '--porcelain').trim().split('\n\n').slice(1);
if (blocks.some((b) => /^detached$/m.test(b))) fail('git', 'a linked worktree has a detached HEAD; check out a branch in it or remove it first.');
const worktrees = blocks.map((b) => b.match(/^worktree (.+)$/m)[1])
  .map((wt) => ({ wt, dirty: !!spawnSync('git', ['-C', wt, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim() }));
const remoteOnly = git('for-each-ref', '--format=%(refname:lstrip=3)%00%(refname)', 'refs/remotes').split('\n').filter(Boolean)
  .map((l) => l.split('\0')).filter(([b]) => b !== 'HEAD' && spawnSync('git', ['-C', vault, 'rev-parse', '-q', '--verify', `refs/heads/${b}`]).status !== 0);
for (const [b, ref] of remoteOnly) git('branch', '-q', '--no-track', b, ref);
for (const branch of git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(hasName)) git('branch', '-m', branch, clean(branch));
git('add', '-A', '--', '.', ':(exclude).stversions', ':(exclude,glob)**/*.sync-conflict-*');
if (spawnSync('git', ['-C', vault, 'diff', '--cached', '--quiet']).status === 1) {
  git('commit', '-q', '-m', 'Clean the vault before a history rewrite');
}
const headroom = spawnSync('headroom', [], { encoding: 'utf8' });
if (!headroom.error && headroom.status !== 0) say(`  headroom refused (${headroom.stdout.trim().split('\n').pop()}); the rewrite goes on`);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-clean-'));
try {
  fs.writeFileSync(path.join(tmp, 'replace'), deny.map((t) => `regex:(?i)${variantPattern(t)}==>${opts.codename}\n`).join(''), { mode: 0o600 });
  const people = new Set(git('log', '--all', '--format=%an%x00%ae%n%cn%x00%ce').split('\n').filter(Boolean));
  const mailmap = [...people].filter(hasName).map((p) => {
    const [name, email] = p.split('\0');
    return `${clean(name)} <${clean(email)}> ${name} <${email}>\n`;
  });
  fs.writeFileSync(path.join(tmp, 'mailmap'), mailmap.join(''), { mode: 0o600 });
  run('git', 'git', ['-C', vault, 'filter-repo', '--force', '--quiet', '--replace-text', path.join(tmp, 'replace'), '--replace-message', path.join(tmp, 'replace'),
    '--mailmap', path.join(tmp, 'mailmap'), '--filename-callback', RENAME_PATHS], { env: { ...process.env, VAULT_CLEAN_REPLACE: path.join(tmp, 'replace') } });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/remotes', 'refs/original').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
if (origin && spawnSync('git', ['-C', vault, 'remote', 'get-url', 'origin']).status !== 0) git('remote', 'add', 'origin', origin);
// A linked worktree's index keeps old blobs alive, so point each one at its rewritten branch; keep uncommitted work.
for (const { wt, dirty } of worktrees) run('git', 'git', ['-C', wt, 'reset', '-q', dirty ? '--mixed' : '--hard']);
git('reflog', 'expire', '--expire=now', '--all');
git('gc', '-q', '--prune=now');
fs.rmSync(path.join(vault, '.git', 'filter-repo'), { recursive: true, force: true });
say(`4 git: history rewritten, ${git('rev-list', '--all', '--count').trim()} commits on ${git('for-each-ref', 'refs/heads').trim().split('\n').length} branches${origin ? '; origin still holds the old history until you force-push every branch' : ''}`);
if (remoteOnly.length) say(`  ${remoteOnly.length} remote-only branch kept as a local branch, so the force-push carries it`);
for (const { wt } of worktrees.filter((w) => w.dirty)) say(`  linked worktree kept its uncommitted files, which may still hold an entry: ${wt}`);

const copies = [...walk(vault)].filter(({ rel, entry }) => entry.isFile() && isCopy(rel)).length;
say(`5 copies: ${copies} Syncthing version or conflict files in the vault, ${(changed.get('.stversions') || 0) + (changed.get('conflict files') || 0)} of them cleaned`);

const scan = spawnSync(process.execPath, [path.join(__dirname, 'lesson-scan.js'), '--deny', opts.deny, vault], { encoding: 'utf8', maxBuffer: 1 << 28 });
if (scan.status !== 0 && scan.status !== 1) fail('proof', `lesson-scan exited ${scan.status}: ${scan.stderr.trim()}`);
const fileHits = scan.stdout.split('\n').filter((l) => l.includes(': deny entry '));
(async () => {
  const objectHits = await gitDenyEntries(vault, deny);
  const refHits = git('for-each-ref', '--format=%(refname)').split('\n').filter(hasName).length;
  say(`6 proof: ${fileHits.length} found in files, ${objectHits.length} entries found in git objects, ${refHits} in ref names`);
  for (const l of fileHits) {
    const where = l.replace(/: deny entry .*/, '');
    say('  ' + (hasName(where) || l.includes(':path: ') ? '<path withheld>' : where));
  }
  const total = fileHits.length + objectHits.length + refHits;
  say(total ? `FAIL: ${total} found.` : 'PASS: 0 found.');
  process.exit(total ? 1 : 0);
})();
