'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { variantRegExp } = require('../lib/lesson-scan');

const BIN = path.join(__dirname, '..', 'bin', 'vault-clean.js');
const hasFilterRepo = spawnSync('git', ['filter-repo', '--version']).status === 0;

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-clean-')));
  const home = path.join(root, 'home');
  const vault = path.join(home, 'Sync', 'vault');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
    fs.writeFileSync(path.join(vault, rel), text);
  };
  put('00 Human/Daily/2026-12-01.md', '# Monday\nMet Zorblax\'s team at zorblax.com.\nLunch with Ana.\n');
  put('Machine/.archive/zorblax-plan.md', 'ZORBLAX roadmap\n');
  put('Machine/Work/AGENTS.md', 'Compartments live outside the vault.\n');
  put('local/connectors/jira/connector.json', '{"description": "jira for zorblax"}\n');
  put('local/connectors/era/connector.json', '{"description": "net worth"}\n');
  put('local/connectors/FINDINGS.md', 'calendar for jason@zorblax.com\n');
  put('photo.png', Buffer.from([0x89, 0x50, 0, 1, 2]));
  const git = (...args) => spawnSync('git', ['-C', vault, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_EMAIL: 'jason@zorblax.com', GIT_COMMITTER_EMAIL: 'jason@zorblax.com' } });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Jason');
  git('config', 'user.email', 'jason@zorblax.com');
  git('add', '-A');
  git('commit', '-q', '-m', 'Zorblax sprint notes');
  git('remote', 'add', 'origin', 'git@example.com:me/vault.git');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('checkout', '-q', '-b', 'pr-1');
  put('local/connectors/loan/notes.md', 'built at Zorblax\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'Add a loan connector');
  git('update-ref', 'refs/remotes/origin/pr-1', 'HEAD');
  git('checkout', '-q', 'main');
  git('branch', '-q', '-D', 'pr-1');
  git('worktree', 'add', '-q', path.join(root, 'wt'), '-b', 'side');
  fs.writeFileSync(path.join(root, 'wt', 'draft.md'), 'work in progress\n');
  put('.stversions/00 Human/Daily/2026-12-01~20261201-120000.md', 'old Zorblax copy\n');
  put('00 Human/Daily/2026-12-01.sync-conflict-20261202-101010-ABCDEFG.md', 'zorblax conflict\n');
  const deny = path.join(root, 'deny-list');
  fs.writeFileSync(deny, 'Zorblax\n');
  const args = ['--vault', vault, '--deny', deny, '--backup', path.join(root, 'backup'), '--stage', path.join(root, 'stage'), '--move', 'jira', '--codename', 'harbor'];
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'headroom'), '#!/bin/sh\necho "no: memory pressure level 2"\nexit 1\n', { mode: 0o755 });
  const run = (extra = args) => spawnSync(process.execPath, [BIN, ...extra], { encoding: 'utf8', env: { ...process.env, LCARS_KEYS_DIR: undefined, LCARS_DENY_LIST: undefined, HOME: home, PATH: `${bin}:${process.env.PATH}` } });
  return { root, vault, args, run, git };
}

test('variants catch case, possessive, domain and spaced forms, and short terms only as words', () => {
  const re = variantRegExp('Zorblax');
  assert.equal("Zorblax's ZORBLAX zorblax.com zor-blax".replace(re, 'x'), "x's x x.com x");
  assert.equal('ion lion'.replace(variantRegExp('ion'), 'x'), 'x lion');
});

test('vault-clean backs up, stages connectors, cleans notes and history, and proves 0 found', { skip: !hasFilterRepo && 'git filter-repo is not installed' }, () => {
  const f = fixture();
  const r = f.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /zorblax/i);
  assert.match(r.stdout, /PASS: 0 found\./);
  assert.match(r.stdout, /\.stversions: 1/);
  assert.match(r.stdout, /conflict files: 1/);
  assert.match(r.stdout, /linked worktree kept its uncommitted files/);
  assert.ok(fs.existsSync(path.join(f.root, 'wt', 'draft.md')));

  assert.equal(fs.statSync(path.join(f.root, 'backup')).mode & 0o777, 0o700);
  const [tarball] = fs.readdirSync(path.join(f.root, 'backup'));
  assert.match(spawnSync('tar', ['-tzf', path.join(f.root, 'backup', tarball)], { encoding: 'utf8' }).stdout, /vault\/\.git\/HEAD/);

  assert.ok(fs.existsSync(path.join(f.root, 'stage', 'jira', 'connector.json')));
  assert.ok(!fs.existsSync(path.join(f.vault, 'local/connectors/jira')));
  assert.ok(fs.existsSync(path.join(f.vault, 'local/connectors/era')));

  assert.equal(fs.readFileSync(path.join(f.vault, '00 Human/Daily/2026-12-01.md'), 'utf8'), "# Monday\nMet harbor's team at harbor.com.\nLunch with Ana.\n");
  assert.ok(fs.existsSync(path.join(f.vault, 'Machine/.archive/harbor-plan.md')));
  assert.deepEqual([...fs.readFileSync(path.join(f.vault, 'photo.png'))], [0x89, 0x50, 0, 1, 2]);

  assert.doesNotMatch(f.git('log', '--all', '-p', '--format=%an %ae %cn %ce %B').stdout, /zorblax/i);
  assert.match(f.git('log', '-1', '--format=%ae').stdout, /jason@harbor\.com/);
  assert.equal(f.git('remote', 'get-url', 'origin').stdout.trim(), 'git@example.com:me/vault.git');
  assert.equal(f.git('status', '--porcelain', '--untracked-files=no').stdout, '');
  assert.doesNotMatch(f.git('ls-files').stdout, /stversions|sync-conflict/);
});

test('vault-clean rewrites remote-only branches too, goes on when headroom refuses, and a second run passes', { skip: !hasFilterRepo && 'git filter-repo is not installed' }, () => {
  const f = fixture();
  const r = f.run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /headroom refused/);
  assert.match(r.stdout, /1 remote-only branch kept as a local branch/);
  assert.match(f.git('show', 'pr-1:local/connectors/loan/notes.md').stdout, /built at harbor/);
  assert.doesNotMatch(f.git('log', '--all', '-p').stdout, /zorblax/i);
  const again = f.run();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /kept the existing/);
  assert.match(again.stdout, /PASS: 0 found\./);
});

test('vault-clean stops before touching anything while a folder sits in Machine/Work', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.vault, 'Machine/Work/proto'));
  const r = f.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Machine\/Work/);
  assert.ok(!fs.existsSync(path.join(f.root, 'backup')));
});

test('vault-clean refuses a deny entry with no letter or digit, and a rename onto an existing file', { skip: !hasFilterRepo && 'git filter-repo is not installed' }, () => {
  const f = fixture();
  fs.appendFileSync(f.args[f.args.indexOf('--deny') + 1], '***\n');
  assert.equal(f.run().status, 2);
  const g = fixture();
  fs.writeFileSync(path.join(g.vault, 'Machine/.archive/harbor-plan.md'), 'mine\n');
  const r = g.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /would replace an existing Machine\/\.archive\/harbor-plan\.md/);
  assert.equal(fs.readFileSync(path.join(g.vault, 'Machine/.archive/harbor-plan.md'), 'utf8'), 'mine\n');
});

test('a failing command shows its own error, with each name replaced by the codename', () => {
  const f = fixture();
  fs.writeFileSync(path.join(f.vault, '.git/hooks/pre-commit'), '#!/bin/sh\necho "Zorblax policy blocks this commit" >&2\nexit 1\n', { mode: 0o755 });
  const r = f.run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git commit exited 1: harbor policy blocks this commit/);
  assert.doesNotMatch(r.stdout + r.stderr, /zorblax/i);
});

test('vault-clean refuses a backup folder inside a synced folder', () => {
  const f = fixture();
  const args = [...f.args];
  args[args.indexOf('--backup') + 1] = path.join(f.root, 'home', 'Sync', 'backup');
  const r = f.run(args);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /outside every synced folder/);
});
