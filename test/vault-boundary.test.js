'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const HOOK = path.join(__dirname, '..', 'hooks', 'vault-boundary.js');
const ACCOUNTS = { personal: 'me@example.com', harbor: 'harbor@example.org', lantern: 'lantern@example.net' };

function rig() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vb-')));
  const vault = path.join(root, 'vault');
  for (const dir of ['00 Human', 'Machine/Outputs', 'Machine/Work/harbor', 'Machine/Work/lantern', 'Machine/Work/orchid']) {
    fs.mkdirSync(path.join(vault, dir), { recursive: true });
  }
  for (const file of ['00 Human/idea.md', 'Machine/AGENTS.md', 'Machine/Work/AGENTS.md', 'Machine/Work/harbor/note.md', 'Machine/Work/lantern/note.md']) {
    fs.writeFileSync(path.join(vault, file), 'x\n');
  }
  fs.symlinkSync(path.join(vault, 'Machine/Work/lantern'), path.join(root, 'shortcut'));
  const config = path.join(root, 'hooks', 'vault-boundary.json');
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(config, JSON.stringify({
    vault, personal: [ACCOUNTS.personal],
    compartments: { harbor: [ACCOUNTS.harbor], lantern: [ACCOUNTS.lantern] },
  }));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho call >> "$FAKE_CALLS"\ncat "$FAKE_AUTH"\n', { mode: 0o755 });
  return { root, vault, config, bin };
}

function run(r, account, input, session = 's-' + Math.random().toString(36).slice(2)) {
  const home = path.join(r.root, 'home-' + account);
  fs.mkdirSync(home, { recursive: true });
  const email = ACCOUNTS[account];
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email } }));
  const auth = path.join(home, 'auth.json');
  fs.writeFileSync(auth, JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email }));
  const calls = path.join(home, 'calls');
  const result = spawnSync(process.execPath, [HOOK, r.config], {
    input: JSON.stringify({ session_id: session, hook_event_name: 'PreToolUse', cwd: r.vault, ...input }),
    encoding: 'utf8',
    env: { PATH: r.bin + ':/usr/bin:/bin', HOME: home, TMPDIR: r.root, FAKE_AUTH: auth, FAKE_CALLS: calls },
  });
  const called = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean).length : 0;
  return { allowed: result.status === 0, status: result.status, stderr: result.stderr, called };
}

const write = file => ({ tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });

test('each account writes only its own area', () => {
  const r = rig();
  const areas = { personal: '00 Human/new.md', harbor: 'Machine/Work/harbor/new.md', lantern: 'Machine/Work/lantern/new.md' };
  for (const account of Object.keys(ACCOUNTS)) {
    for (const [area, rel] of Object.entries(areas)) {
      const { allowed, stderr } = run(r, account, write(path.join(r.vault, rel)));
      assert.equal(allowed, account === area, account + ' writing ' + rel + ': ' + stderr);
    }
  }
});

test('a refusal names neither account email', () => {
  const r = rig();
  const { allowed, status, stderr } = run(r, 'harbor', write(path.join(r.vault, '00 Human/new.md')));
  assert.equal(allowed, false);
  assert.equal(status, 2);
  assert.match(stderr, /personal/);
  assert.doesNotMatch(stderr, /@/);
});

test('a compartment missing from the config is refused for everyone', () => {
  const r = rig();
  for (const account of Object.keys(ACCOUNTS)) {
    assert.equal(run(r, account, write(path.join(r.vault, 'Machine/Work/orchid/a.md'))).allowed, false, account);
  }
});

test('the Work folder note is personal', () => {
  const r = rig();
  const read = { tool_name: 'Read', tool_input: { file_path: path.join(r.vault, 'Machine/Work/AGENTS.md') } };
  assert.equal(run(r, 'personal', read).allowed, true);
  assert.equal(run(r, 'harbor', read).allowed, false);
});

test('paths outside the vault never check the account', () => {
  const r = rig();
  const res = run(r, 'harbor', { cwd: r.root, tool_name: 'Read', tool_input: { file_path: path.join(r.root, 'elsewhere.md') } });
  assert.equal(res.allowed, true);
  assert.equal(res.called, 0);
});

test('bypasses: symlink, case, relative, cd, git -C, interpreter, mcp input', () => {
  const r = rig();
  const lantern = path.join(r.vault, 'Machine/Work/lantern');
  const cases = [
    ['symlink', { tool_name: 'Read', tool_input: { file_path: path.join(r.root, 'shortcut/note.md') } }],
    ['case', { tool_name: 'Read', tool_input: { file_path: path.join(r.vault, 'MACHINE/work/Lantern/note.md') } }],
    ['relative', { tool_name: 'Bash', tool_input: { command: 'cat Machine/Work/lantern/note.md' } }],
    ['cd', { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'cd shortcut && cat note.md' } }],
    ['git -C', { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'git -C vault/Machine/Work/lantern log' } }],
    ['interpreter', { cwd: r.root, tool_name: 'Bash', tool_input: { command: `python3 -c "print(open('${lantern}/note.md').read())"` } }],
    ['home', { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'cat $HOME/../vault/Machine/Work/lantern/note.md' } }],
    ['mcp', { tool_name: 'mcp__filesystem__read_multiple_files', tool_input: { paths: ['/tmp/a', path.join(lantern, 'note.md')] } }],
  ];
  // A shell started at the vault root touches the personal area, so lantern is refused there too.
  const fromVaultRoot = new Set(['relative']);
  for (const [name, input] of cases) {
    assert.equal(run(r, 'harbor', input).allowed, false, 'harbor ' + name);
    assert.equal(run(r, 'lantern', input).allowed, !fromVaultRoot.has(name), 'lantern ' + name);
  }
});

test('a search rooted above the compartments is refused for every account', () => {
  const r = rig();
  const searches = [
    { tool_name: 'Grep', tool_input: { pattern: 'x', path: path.join(r.vault, 'Machine') } },
    { tool_name: 'Glob', tool_input: { pattern: '**/*.md' } },
    { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'rg secret vault' } },
    { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'grep -rn x .' } },
    { tool_name: 'Bash', tool_input: { command: 'find . -name "*.md"' } },
    { tool_name: 'mcp__filesystem__search_files', tool_input: { path: r.vault, pattern: 'note' } },
  ];
  for (const input of searches) {
    for (const account of Object.keys(ACCOUNTS)) {
      assert.equal(run(r, account, input).allowed, false, account + ' ' + JSON.stringify(input.tool_input));
    }
  }
});

test('a search inside one area is allowed for its account', () => {
  const r = rig();
  const human = { tool_name: 'Grep', tool_input: { pattern: 'x', path: path.join(r.vault, '00 Human') } };
  assert.equal(run(r, 'personal', human).allowed, true);
  assert.equal(run(r, 'harbor', human).allowed, false);
  const own = { cwd: path.join(r.vault, 'Machine/Work/harbor'), tool_name: 'Bash', tool_input: { command: 'rg x' } };
  assert.equal(run(r, 'harbor', own).allowed, true);
  assert.equal(run(r, 'personal', own).allowed, false);
});

test('text a tool writes is not read as a path', () => {
  const r = rig();
  const input = { tool_name: 'Write', tool_input: { file_path: path.join(r.vault, '00 Human/n.md'), content: path.join(r.vault, 'Machine/Work/harbor') } };
  assert.equal(run(r, 'personal', input).allowed, true);
});

test('the account is checked once per session and cached allows are logged', () => {
  const r = rig();
  const input = write(path.join(r.vault, '00 Human/n.md'));
  run(r, 'personal', input, 'same');
  const second = run(r, 'personal', input, 'same');
  assert.equal(second.allowed, true);
  assert.equal(second.called, 1);
  const log = fs.readFileSync(path.join(r.root, 'hooks', 'vault-boundary.log'), 'utf8');
  assert.match(log, /same personal allow personal checked/);
  assert.match(log, /same personal allow personal cached/);
  assert.doesNotMatch(log, /@/);
});

test('a signed-out session is refused in the vault', () => {
  const r = rig();
  const home = path.join(r.root, 'home-personal');
  run(r, 'personal', write('/tmp/x'));
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ loggedIn: false }));
  const res = spawnSync(process.execPath, [HOOK, r.config], {
    input: JSON.stringify({ session_id: 'out', cwd: r.root, ...write(path.join(r.vault, '00 Human/n.md')) }),
    encoding: 'utf8',
    env: { PATH: r.bin + ':/usr/bin:/bin', HOME: home, TMPDIR: r.root, FAKE_AUTH: path.join(home, 'auth.json'), FAKE_CALLS: path.join(home, 'calls') },
  });
  assert.equal(res.status, 2);
});
