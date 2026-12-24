'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BIN = path.join(__dirname, '..', 'bin');
const hasAge = spawnSync('age', ['--version']).status === 0;

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'compartment-')));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  const log = path.join(dir, 'syncthing.log');
  const stub = path.join(dir, 'syncthing');
  fs.writeFileSync(stub, `#!/bin/sh\necho "$*" >> '${log}'\n`, { mode: 0o755 });
  const run = (cmd, args, env) => spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, HOME: home, SYNCTHING: stub, LCARS_KEYS_DIR: undefined, LCARS_DENY_LIST: undefined, ...env } });
  return { dir, home, log, run };
}

function vaultWithWork(dir) {
  const vault = path.join(dir, 'vault');
  fs.mkdirSync(path.join(vault, 'Machine', 'Work', 'proto', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'Machine', 'Work', 'proto', 'sub', 'note.md'), 'work note\n');
  return vault;
}

test('move puts the compartment in its own vault and Syncthing folder with no devices', () => {
  const { dir, home, log, run } = sandbox();
  const vault = vaultWithWork(dir);
  const dest = path.join(dir, 'proto');
  const r = run(path.join(BIN, 'compartment-move.sh'), ['proto', vault, dest]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(dest, 'sub', 'note.md'), 'utf8'), 'work note\n');
  assert.ok(fs.existsSync(path.join(dest, '.obsidian')));
  assert.ok(!fs.existsSync(path.join(vault, 'Machine', 'Work')));
  const canary = fs.readFileSync(path.join(home, '.config', 'lcars', 'proto', 'canary'), 'utf8').trim();
  assert.match(fs.readFileSync(path.join(dest, `${canary}.md`), 'utf8'), new RegExp(canary));
  assert.ok(!r.stdout.includes(canary));
  const calls = fs.readFileSync(log, 'utf8');
  assert.match(calls, new RegExp(`folders add --id proto --label proto --path ${dest} --type sendreceive`));
  assert.doesNotMatch(calls, /devices/);
});

test('move refuses a destination inside the personal vault and leaves the work folder', () => {
  const { dir, run } = sandbox();
  const vault = vaultWithWork(dir);
  const r = run(path.join(BIN, 'compartment-move.sh'), ['proto', vault, path.join(vault, 'proto')]);
  assert.equal(r.status, 2);
  assert.ok(fs.existsSync(path.join(vault, 'Machine', 'Work', 'proto', 'sub', 'note.md')));
});

test('move refuses an existing destination', () => {
  const { dir, run } = sandbox();
  const vault = vaultWithWork(dir);
  fs.mkdirSync(path.join(dir, 'proto'));
  assert.equal(run(path.join(BIN, 'compartment-move.sh'), ['proto', vault, path.join(dir, 'proto')]).status, 2);
});

function withKey(home) {
  const keys = path.join(home, '.config', 'lcars', 'proto');
  fs.mkdirSync(keys, { recursive: true });
  const key = path.join(home, 'private.key');
  spawnSync('age-keygen', ['-o', key]);
  fs.writeFileSync(path.join(keys, 'age.pub'), spawnSync('age-keygen', ['-y', key], { encoding: 'utf8' }).stdout);
  return key;
}

test('archive writes a dated age file that only the private key opens, and prunes old ones', { skip: !hasAge && 'age is not installed' }, () => {
  const { dir, home, run } = sandbox();
  const key = withKey(home);
  const src = path.join(dir, 'proto');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'note.md'), 'secret note\n');
  const out = path.join(dir, 'backups');
  fs.mkdirSync(out);
  for (const old of ['proto-2020-01-01.tar.age', 'proto-2020-01-08.tar.age', 'other.txt']) fs.writeFileSync(path.join(out, old), '');
  const r = run(path.join(BIN, 'compartment-archive.sh'), ['proto', src, out, '2']);
  assert.equal(r.status, 0, r.stderr);
  const kept = fs.readdirSync(out).sort();
  assert.equal(kept.length, 3);
  assert.deepEqual(kept.slice(0, 2), ['other.txt', 'proto-2020-01-08.tar.age']);
  const archive = path.join(out, kept[2]);
  assert.match(kept[2], /^proto-\d{4}-\d{2}-\d{2}\.tar\.age$/);
  assert.ok(!fs.readFileSync(archive).includes('secret note'));
  const listed = spawnSync('sh', ['-c', `age -d -i '${key}' '${archive}' | tar -tf -`], { encoding: 'utf8' }).stdout;
  assert.match(listed, /proto\/note\.md/);
});

test('archive refuses a private key in the recipient file and an output inside the compartment', { skip: !hasAge && 'age is not installed' }, () => {
  const { dir, home, run } = sandbox();
  const key = withKey(home);
  const src = path.join(dir, 'proto');
  fs.mkdirSync(src);
  assert.equal(run(path.join(BIN, 'compartment-archive.sh'), ['proto', src, path.join(src, 'backups')]).status, 2);
  fs.copyFileSync(key, path.join(home, '.config', 'lcars', 'proto', 'age.pub'));
  assert.equal(run(path.join(BIN, 'compartment-archive.sh'), ['proto', src, path.join(dir, 'out')]).status, 2);
});

function proofSetup() {
  const box = sandbox();
  const canary = 'CANARY-proto-0123456789abcdef';
  fs.mkdirSync(path.join(box.home, '.config', 'lcars', 'proto'), { recursive: true });
  fs.writeFileSync(path.join(box.home, '.config', 'lcars', 'proto', 'canary'), canary + '\n');
  const deny = path.join(box.dir, 'deny.txt');
  fs.writeFileSync(deny, 'Globex Corporation\n');
  const compartment = path.join(box.dir, 'proto');
  fs.mkdirSync(compartment);
  fs.writeFileSync(path.join(compartment, `${canary}.md`), canary);
  const personal = path.join(box.dir, 'personal');
  fs.mkdirSync(personal);
  fs.writeFileSync(path.join(personal, 'lesson.md'), 'Ship small.\n');
  const git = (...args) => spawnSync('git', ['-C', personal, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
  git('init', '-q');
  git('add', '-A');
  git('commit', '-qm', 'lesson');
  const proof = (...extra) => box.run(path.join(BIN, 'compartment-proof.js'), ['proto', '--compartment', compartment, '--outside', personal, '--deny', deny, ...extra]);
  return { ...box, canary, compartment, personal, git, proof };
}

test('proof passes when nothing leaked', () => {
  const r = proofSetup().proof();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS/);
});

test('proof finds a canary in a file name and never prints it', () => {
  const { canary, personal, proof } = proofSetup();
  fs.writeFileSync(path.join(personal, `${canary}.md`), 'x');
  const r = proof();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\(name\): canary/);
  assert.ok(!r.stdout.includes(canary) && !r.stderr.includes(canary));
});

test('proof finds a canary that survives only in git history', () => {
  const { canary, personal, git, proof } = proofSetup();
  fs.writeFileSync(path.join(personal, 'oops.md'), canary);
  git('add', '-A');
  git('commit', '-qm', 'oops');
  git('rm', '-q', 'oops.md');
  git('commit', '-qm', 'remove');
  const r = proof();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\(git objects\): canary/);
});

test('proof finds a deny-list name and labels it by number', () => {
  const { personal, proof } = proofSetup();
  fs.writeFileSync(path.join(personal, 'retro.md'), 'met globex corporation\n');
  const r = proof();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /retro\.md: deny entry 1/);
  assert.ok(!/globex/i.test(r.stdout));
});

test('proof reads the canary and deny list from LCARS_KEYS_DIR and LCARS_DENY_LIST', () => {
  const { dir, home, compartment, personal, run } = proofSetup();
  const keys = path.join(dir, 'elsewhere');
  fs.renameSync(path.join(home, '.config', 'lcars'), keys);
  fs.writeFileSync(path.join(personal, 'retro.md'), 'met globex corporation\n');
  const r = run(path.join(BIN, 'compartment-proof.js'), ['proto', '--compartment', compartment, '--outside', personal], { LCARS_KEYS_DIR: keys, LCARS_DENY_LIST: path.join(dir, 'deny.txt') });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /retro\.md: deny entry 1/);
});

test('proof refuses to pass without a deny list', () => {
  const { compartment, personal, run } = proofSetup();
  const r = run(path.join(BIN, 'compartment-proof.js'), ['proto', '--compartment', compartment, '--outside', personal]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /No entries in/);
});

test('proof refuses to pass when the canary is missing from the compartment', () => {
  const { canary, compartment, proof } = proofSetup();
  fs.rmSync(path.join(compartment, `${canary}.md`));
  assert.equal(proof().status, 2);
});

test('the weekly archive plist fills in and runs the archive script every Sunday at 03:00', { skip: process.platform !== 'darwin' && 'plutil is macOS only' }, () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plist-')));
  const filled = path.join(dir, 'job.plist');
  const template = fs.readFileSync(path.join(__dirname, '..', 'launchd', 'compartment-archive.plist'), 'utf8');
  fs.writeFileSync(filled, template.replaceAll('@REPO@', '/repo').replaceAll('@HOME@', '/Users/me').replaceAll('@CODENAME@', 'proto'));
  assert.equal(spawnSync('plutil', ['-lint', filled]).status, 0);
  const job = JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', filled], { encoding: 'utf8' }).stdout);
  assert.equal(job.Label, 'lcars.compartment-archive.proto');
  assert.deepEqual(job.StartCalendarInterval, { Weekday: 0, Hour: 3, Minute: 0 });
  assert.deepEqual(job.ProgramArguments.slice(-2), ['/repo/bin/compartment-archive.sh', 'proto']);
  assert.doesNotMatch(JSON.stringify(job), /@[A-Z]+@/);
  const shown = spawnSync('/bin/sh', ['-c', job.ProgramArguments[2].replace('exec "$1"', 'echo "$1"'), ...job.ProgramArguments.slice(3)], { encoding: 'utf8', env: { HOME: '/Users/me' } });
  assert.equal(shown.stdout.trim(), '/repo/bin/compartment-archive.sh proto /Users/me/Sync/proto /Users/me/Library/CloudStorage/Dropbox/Backups/compartments 8');
});
