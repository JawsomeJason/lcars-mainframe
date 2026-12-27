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
  const vault = path.join(root, 'my vault');
  for (const dir of ['00 Human', 'Machine/Outputs', 'Machine/Work/harbor', 'Machine/Work/lantern', 'Machine/Work/orchid']) {
    fs.mkdirSync(path.join(vault, dir), { recursive: true });
  }
  for (const file of ['00 Human/idea.md', 'Machine/AGENTS.md', 'Machine/Work/AGENTS.md', 'Machine/Work/harbor/note.md', 'Machine/Work/lantern/note.md']) {
    fs.writeFileSync(path.join(vault, file), 'x\n');
  }
  fs.symlinkSync(path.join(vault, 'Machine/Work/lantern'), path.join(root, 'shortcut'));
  const config = path.join(root, 'hooks', 'vault-boundary', 'config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.writeFileSync(config, JSON.stringify({
    vault, personal: [ACCOUNTS.personal.toUpperCase()],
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
    ['git -C', { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'git -C "my vault/Machine/Work/lantern" log' } }],
    ['cd ~', { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: 'cd ~/../"my vault"/Machine/Work && cat lantern/note.md' } }],
    ['chained cd', { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: `cd "${path.join(r.vault, 'Machine/Work')}" && cd lantern && cat note.md` } }],
    ['interpreter', { cwd: r.root, tool_name: 'Bash', tool_input: { command: `python3 -c "print(open('${lantern}/note.md').read())"` } }],
    ['home', { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'cat "$HOME/../my vault/Machine/Work/lantern/note.md"' } }],
    ['mcp', { tool_name: 'mcp__filesystem__read_multiple_files', tool_input: { paths: ['/tmp/a', path.join(lantern, 'note.md')] } }],
  ];
  const shellPassesPersonalArea = new Set(['relative', 'cd ~', 'chained cd']);
  for (const [name, input] of cases) {
    assert.equal(run(r, 'harbor', input).allowed, false, 'harbor ' + name);
    assert.equal(run(r, 'lantern', input).allowed, !shellPassesPersonalArea.has(name), 'lantern ' + name);
  }
});

test('a search rooted above the compartments is refused for every account', () => {
  const r = rig();
  const searches = [
    { tool_name: 'Grep', tool_input: { pattern: 'x', path: path.join(r.vault, 'Machine') } },
    { tool_name: 'Glob', tool_input: { pattern: '**/*.md' } },
    { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'rg secret "my vault"' } },
    { cwd: r.root, tool_name: 'Bash', tool_input: { command: 'cat my\\ vault/Machine/Wor?/lantern/note.md' } },
    { tool_name: 'Bash', tool_input: { command: 'cat Machine/*/lantern/note.md' } },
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
  const log = fs.readFileSync(path.join(r.root, 'hooks', 'vault-boundary', 'vault-boundary.log'), 'utf8');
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

test('the Work folder takes new notes from the personal account', () => {
  const r = rig();
  assert.equal(run(r, 'personal', write(path.join(r.vault, 'Machine/Work/README.md'))).allowed, true);
});

test('no session may touch the boundary config or its cache', () => {
  const r = rig();
  const cache = path.join(r.root, 'vault-boundary-' + process.getuid(), 'any');
  for (const file of [r.config, cache]) {
    assert.equal(run(r, 'personal', write(file)).allowed, false, file);
    assert.equal(run(r, 'personal', { cwd: r.root, tool_name: 'Bash', tool_input: { command: `echo x > "${file}"` } }).allowed, false, file);
  }
});

test('notebook cell text is not read as a path', () => {
  const r = rig();
  const input = { tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(r.vault, '00 Human/n.ipynb'), new_source: path.join(r.vault, 'Machine/Work/harbor') } };
  assert.equal(run(r, 'personal', input).allowed, true);
});

test('a script that splits on a slash and mentions glob is not a search of the disk', () => {
  const r = rig();
  const input = { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: "python3 - <<'EOF'\nparts = p.split('/')\nuse glob here\nEOF" } };
  assert.equal(run(r, 'harbor', input).allowed, true);
});

function outsideRig() {
  const r = rig();
  const outside = path.join(r.root, 'Sync', 'harbor');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'note.md'), 'x\n');
  fs.symlinkSync(outside, path.join(r.root, 'harbor-link'));
  const config = JSON.parse(fs.readFileSync(r.config, 'utf8'));
  config.compartments.harbor = { path: outside, accounts: [ACCOUNTS.harbor] };
  fs.writeFileSync(r.config, JSON.stringify(config));
  return { ...r, outside };
}

test('a compartment with its own path outside the vault is reachable only by its account', () => {
  const r = outsideRig();
  for (const account of Object.keys(ACCOUNTS)) {
    const { allowed, stderr } = run(r, account, write(path.join(r.outside, 'new.md')));
    assert.equal(allowed, account === 'harbor', account + ': ' + stderr);
  }
  assert.equal(run(r, 'personal', write(path.join(r.root, 'harbor-link', 'new.md'))).allowed, false);
  assert.equal(run(r, 'personal', { tool_name: 'Bash', tool_input: { command: 'cat note.md' }, cwd: r.outside }).allowed, false);
});

test('a search rooted above an outside compartment is refused', () => {
  const r = outsideRig();
  assert.equal(run(r, 'personal', { tool_name: 'Bash', tool_input: { command: `find ${path.join(r.root, 'Sync')} -name x` } }).allowed, false);
  assert.equal(run(r, 'personal', { tool_name: 'Grep', tool_input: { pattern: 'x', path: path.join(r.root, 'Sync') } }).allowed, false);
});

test('a job account may not search a folder that holds the personal vault, alone or beside its own compartment', () => {
  const r = rig();
  const shared = path.join(r.root, 'Shared'), personalOnly = path.join(shared, 'personal'), harbor = path.join(shared, 'harbor');
  for (const dir of [personalOnly, harbor]) fs.mkdirSync(dir, { recursive: true });
  fs.renameSync(r.vault, path.join(personalOnly, 'vault'));
  fs.writeFileSync(r.config, JSON.stringify({
    vault: path.join(personalOnly, 'vault'), personal: [ACCOUNTS.personal], compartments: { harbor: { path: harbor, accounts: [ACCOUNTS.harbor] } },
  }));
  const search = dir => ({ cwd: '/tmp', tool_name: 'Bash', tool_input: { command: `rg secret ${dir}` } });
  for (const holder of [shared, personalOnly]) {
    for (const input of [
      search(holder),
      { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: `cd ${holder} && grep -rn secret .` } },
      ...['rg secret', 'rg secret 2>/dev/null', 'rg secret personal 2>/dev/null', 'rg secret | tee /tmp/out', 'ls /tmp; rg "a|b"', 'rg "secret/key"', 'node walk.js > /tmp/out']
        .map(command => ({ cwd: holder, tool_name: 'Bash', tool_input: { command } })),
      { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: `node walk.js ${holder}` } },
      { cwd: '/tmp', tool_name: 'Grep', tool_input: { pattern: 'secret', path: holder } },
    ]) assert.equal(run(r, 'harbor', input).allowed, false, JSON.stringify(input));
  }
  assert.equal(run(r, 'harbor', search(harbor)).allowed, true);
  assert.equal(run(r, 'personal', search(personalOnly)).allowed, true);
  for (const command of [`rg "a|b" ${harbor} 2>/dev/null`, `cd ${harbor} && rg secret 2>/dev/null`, `cat ${harbor}/a.md | grep -r x`, "cat > /tmp/out <<'EOF'\nPlease find the key.\nEOF"]) {
    assert.equal(run(r, 'harbor', { cwd: shared, tool_name: 'Bash', tool_input: { command } }).allowed, true, command);
  }
});

test('the personal vault and the other compartments keep working beside an outside compartment', () => {
  const r = outsideRig();
  assert.equal(run(r, 'personal', write(path.join(r.vault, '00 Human/new.md'))).allowed, true);
  assert.equal(run(r, 'harbor', write(path.join(r.vault, '00 Human/new.md'))).allowed, false);
  assert.equal(run(r, 'lantern', write(path.join(r.vault, 'Machine/Work/lantern/new.md'))).allowed, true);
});

test('a program that can walk a folder is a search of the folders it is given', () => {
  const r = outsideRig();
  const walks = [
    { cwd: r.root, command: `node walk.js "${r.vault}"` },
    { cwd: r.vault, command: 'python3 tool.py .' },
    { cwd: r.vault, command: 'node walk.js' },
    { cwd: r.root, command: `./walk.sh "${r.vault}"` },
    { cwd: r.root, command: `cp -R "${r.vault}" /tmp/copy` },
    { cwd: r.root, command: `ditto "${r.vault}" /tmp/copy` },
    { cwd: r.root, command: `/usr/bin/python3 -c "copy('${r.vault}')"` },
    { cwd: r.root, command: `cp -p -R "${r.vault}" /tmp/copy` },
    { cwd: '/tmp', command: `node walk.js ${path.join(r.root, 'Sync')}` },
  ];
  for (const { cwd, command } of walks) {
    assert.equal(run(r, 'personal', { cwd, tool_name: 'Bash', tool_input: { command } }).allowed, false, command);
  }
  const inside = { cwd: r.root, tool_name: 'Bash', tool_input: { command: `node walk.js "${path.join(r.vault, '00 Human')}"` } };
  assert.equal(run(r, 'personal', inside).allowed, true);
  const copyOne = { cwd: r.root, tool_name: 'Bash', tool_input: { command: `cp "${path.join(r.vault, '00 Human/idea.md')}" /tmp/idea.md` } };
  assert.equal(run(r, 'personal', copyOne).allowed, true);
});

test('a whole-vault read reaches no compartment once every compartment has its own path', () => {
  const r = outsideRig();
  const config = JSON.parse(fs.readFileSync(r.config, 'utf8'));
  const lantern = path.join(r.root, 'Sync', 'lantern');
  fs.mkdirSync(lantern, { recursive: true });
  config.compartments.lantern = { path: lantern, accounts: [ACCOUNTS.lantern] };
  fs.writeFileSync(r.config, JSON.stringify(config));
  for (const wholeVault of [
    { cwd: r.vault, tool_name: 'Bash', tool_input: { command: `rg secret "${r.vault}"` } },
    { tool_name: 'Grep', tool_input: { pattern: 'secret', path: r.vault } },
  ]) {
    assert.equal(run(r, 'personal', wholeVault).allowed, true, JSON.stringify(wholeVault.tool_input));
    assert.equal(run(r, 'harbor', wholeVault).allowed, false);
  }
  assert.equal(run(r, 'personal', { tool_name: 'Bash', tool_input: { command: `find ${path.join(r.root, 'Sync')} -name x` } }).allowed, false);
  assert.equal(run(r, 'personal', { cwd: r.root, tool_name: 'Bash', tool_input: { command: `node walk.js "${path.join(r.root, 'Sync')}"` } }).allowed, false);
});

test('the search index and question log are personal, and a search above them is too', () => {
  const r = outsideRig();
  for (const account of ['personal', 'harbor']) {
    const state = path.join(r.root, 'home-' + account, '.local/state/lcars');
    const reads = [`cat ${state}/ab12cd34/questions.jsonl`, `sqlite3 ${state}/ab12cd34/index.db .dump`, `rg secret ${path.dirname(state)}`];
    for (const command of reads) assert.equal(run(r, account, { cwd: '/tmp', tool_name: 'Bash', tool_input: { command } }).allowed, account === 'personal', account + ': ' + command);
  }
});

test('vault-search keeps its files in the folder the hook guards', () => {
  const r = outsideRig();
  const home = path.join(r.root, 'home-harbor');
  spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'vault-search.js'), '--vault', r.vault, 'anything'], { env: { PATH: process.env.PATH, HOME: home } });
  const files = fs.readdirSync(home, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
  assert.deepEqual(files.map((f) => path.basename(f)).sort(), ['index.db', 'questions.jsonl']);
  for (const file of files) assert.equal(run(r, 'harbor', { cwd: '/tmp', tool_name: 'Read', tool_input: { file_path: file } }).allowed, false, file);
});

test('vault-search is refused for a job account, because the command names the vault', () => {
  const r = outsideRig();
  const ask = { cwd: '/tmp', tool_name: 'Bash', tool_input: { command: `vault-search --vault "${r.vault}" how is the server cooled` } };
  assert.equal(run(r, 'personal', ask).allowed, true);
  assert.equal(run(r, 'harbor', ask).allowed, false);
});

test('a quoted heredoc that opens a command and that cat writes to a file is not read as a command', () => {
  const r = rig();
  const outside = path.join(r.root, 'home-personal', 'Sync', 'harbor');
  fs.mkdirSync(outside, { recursive: true });
  const config = JSON.parse(fs.readFileSync(r.config, 'utf8'));
  config.compartments.harbor = { path: outside, accounts: [ACCOUNTS.harbor] };
  fs.writeFileSync(r.config, JSON.stringify(config));
  const allowed = (command, cwd = '/tmp') => run(r, 'personal', { cwd, tool_name: 'Bash', tool_input: { command } }).allowed;
  const script = '#!/bin/bash\ncd ~\nnode x.js\n';
  for (const command of [
    `cat > /tmp/d.sh <<'EOF'\n${script}EOF`,
    `cat > /tmp/a.sh <<'EOF'\n${script}EOF\ncat >> /tmp/b.sh <<"END"\n${script}END\nchmod +x /tmp/a.sh`,
  ]) assert.equal(allowed(command), true, command);
  for (const command of [
    'rg secret ~',
    'cd ~ && node x.js',
    `cat <<'EOF' | sh\n${script}EOF`,
    `cat > /tmp/d.sh <<'EOF' | sh\n${script}EOF`,
    `bash <<'EOF'\n${script}EOF`,
    'cat > /tmp/d.sh <<EOF\n$(rg secret ~)\nEOF',
    "cat > /tmp/d.sh <<'EOF'\nx\nEOF\nrg secret ~",
    "cat > ~/Sync/harbor/d.sh <<'EOF'\nx\nEOF",
    "cat > x <<'EOF'\nx\nEOF\nrg secret ~\nEOF",
    "cat <<EOF\ncat > x <<'B'\n$(rg secret ~)\nB\nEOF",
    "bash <<'A'\ncat > x <<'B'\nA\nrg secret ~\nB",
    "echo '\ncat > x <<\"B\"\n'\nrg secret ~\nB",
    "cat > \"x <<'B'\n\"\nrg secret ~\nB",
    "sh -s \\\ncat > x <<'E'\nrg secret ~\nE",
    "sh -s a\u2028cat > x <<'E'\nrg secret ~\nE",
    "cat > a <<'A'\nx\nA \ncat > b <<'B'\nA\nrg secret ~\nB",
    "cat > a <<'A'\nx\n  A\ncat > b <<'B'\nA\nrg secret ~\nB",
    "cat > a <<'A'\nx\nA\u2028\ncat > b <<'B'\nA\nrg secret ~\nB",
    "{\ncat > /dev/stdout <<'E'\nrg secret ~\nE\n} | sh",
    "exec > >(sh)\ncat >> /dev/stdout <<'E'\nrg secret ~\nE",
    "cat() { sh; }\ncat > x <<'E'\nrg secret ~\nE",
  ]) assert.equal(allowed(command), false, command);
  for (const command of [
    "cat > /tmp/x <<'E'\nx\nE\nrg secret\nE",
    "cat > /tmp/a <<'E'\nx\nE\nrg secret\ncat > /tmp/b <<'E'\ny\nE",
  ]) assert.equal(allowed(command, path.join(r.root, 'home-personal')), false, command);
  const otherTool = { cwd: '/tmp', tool_name: 'mcp__files__search', tool_input: { query: "cat > x <<'E'\n'~'\nE" } };
  assert.equal(run(r, 'personal', otherTool).allowed, false);
});

test('a file that cat writes is read as text after plain setup steps and at a quoted or variable path', () => {
  const r = rig();
  const home = path.join(r.root, 'home-personal');
  fs.mkdirSync(path.join(home, 'Sync', 'harbor'), { recursive: true });
  const config = JSON.parse(fs.readFileSync(r.config, 'utf8'));
  config.compartments.harbor = { path: path.join(home, 'Sync', 'harbor'), accounts: [ACCOUNTS.harbor] };
  fs.writeFileSync(r.config, JSON.stringify(config));
  const allowed = (command, cwd = '/tmp') => run(r, 'personal', { cwd, tool_name: 'Bash', tool_input: { command } }).allowed;
  const model = '---- MODULE Tiers ----\nQuiet == ~(~js /\\ moves)\n====\n';
  const dotfiles = `import glob\nh='${home}'\nfor f in [h+'/.zshrc']+glob.glob(h+'/.config/*.env'): print(f.replace(h,'~'))\n`;
  const keyScript = '#!/bin/zsh\n[[ $name =~ \'^[A-Z]+$\' ]] || exit 1\n';
  for (const command of [
    `mkdir -p /tmp/tla/m && cd /tmp/tla && cat > Tiers.tla <<'EOF'\n${model}EOF\ncat > view.mjs <<'EOF'\nexport const a = 1;\nEOF\nS=${home}/bin/check; timeout 9 $S Tiers.tla --view view.mjs | tail -4`,
    `cat > "${home}/Application Support/find.py" <<'EOF'\n${dotfiles}EOF\npython3 -I "${home}/Application Support/find.py"`,
    `d=${home}/bots/skills/key; mkdir -p $d\ncat > $d/key.sh <<'EOF'\n${keyScript}EOF\ncat > "\${d}/SKILL.md" <<'EOF'\nRun \`zsh ~\`.\nEOF\nzsh $d/key.sh A`,
  ]) assert.equal(allowed(command), true, command);
  const body = "<<'E'\nrg secret ~\nE";
  for (const command of [`cd /tmp\ncat > a2${body}`, `cd /tmp\ncat > 2 ${body}`]) assert.equal(allowed(command), true, command);
  for (const command of [
    'mkdir -p /tmp/a && rg -l secret ~',
    'cd /tmp && cp -R ~ /tmp/copy',
    'd=/tmp/a; tar czf $d/home.tgz ~',
    'cd /tmp; zip -r home.zip "$HOME"',
    `rsync -a ${home}/ /tmp/copy`,
    `find ${path.dirname(home)} -name "*.md"`,
    `d=~; cat > /tmp/a ${body}\nrg secret $d`,
    `cd ~ && cat > /tmp/a ${body}\nrg secret`,
    `mkdir -p /tmp/a && cat > /tmp/a/b ${body}\nrg secret ~`,
    `mkdir -p /tmp/a && cat > ~/Sync/harbor/b ${body}`,
    `d=~/Sync/harbor; cat > $d/b ${body}`,
    `mkdir -p /tmp/a && cat > "/tmp/a/b" ${body} | sh`,
    `mkdir -p /tmp/a && cat > "/tmp/a/b" <<'E' | sh\nrg secret ~\nE`,
    `mkdir -p /tmp/a | cat > /tmp/a/b ${body}`,
    'mkdir -p /tmp/a && cat > "/tmp/$(rg -l secret ~)" <<\'E\'\nx\nE',
    'd=$(rg -l secret ~); cat > /tmp/a <<\'E\'\nx\nE',
    'd="`rg -l secret ~`"; cat > /tmp/a <<\'E\'\nx\nE',
    `d=\${x:-$(rg -l secret ~)}; cat > /tmp/a <<'E'\nx\nE`,
    'mkdir -p /tmp/a && cat > "/tmp/a/b" <<E\n$(rg secret ~)\nE',
    `mkdir -p /tmp/a && bash ${body}`,
    `cd /tmp; { cat > /dev/stdout ${body}\n} | sh`,
    `cd /tmp; cat() { sh; }\ncat > x ${body}`,
    `cd /tmp; alias cat=sh\ncat > x ${body}`,
    `cd /tmp; exec > >(sh)\ncat > "/dev/stdout" ${body}`,
    `PATH=/tmp/bin; cat > x ${body}`,
    `path=/tmp/bin; cat > x ${body}`,
    `status=/tmp/bin; cat > x ${body}`,
    `cd /tmp; hash -p /bin/sh cat; cat > x ${body}`,
    `cd /tmp; sh -s \\\ncat > x ${body}`,
    `d='\ncat > x <<"E"\n'\nrg secret ~\nE`,
    `d="\ncat > x <<'E'\n"\nrg secret ~\nE`,
    `mkdir x <<'A'\ncat > x <<'E'\nA\nrg secret ~\nE`,
    "cat > a <<'E'\ne\ncat > b <<'B'\nE\nrg secret ~\nB",
    `a=1; SECONDS='a[\${#functions[cat]::=. /dev/stdin}]'; cat > "x" ${body}`,
    `a=1; x='a[\${#functions[cat]::=. /dev/stdin}]'; y="$a[x]"; cat > "x" ${body}`,
    `SECONDS='a[\${#PATH::=1}]'; cat > "x" ${body}`,
    `OPTIND='PATH=1'; cat > "x" ${body}`,
    `OPTIND=PATH=1; cat > x ${body}`,
    `OPTIND=--PATH; cat > x ${body}`,
    `HISTCMD='PATH=1'; cat > "x" ${body}`,
    `HISTCHARS='!^c'\ncat > "x" ${body}`,
    `cd "$PWD[(PATH=1)*0,-1]" && cat > "x" ${body}`,
    `cd /tmp && cat > "$PWD[(PATH=1)*0,-1]" ${body}`,
    `cd $PWD:F:PATH=1:h && cat > x ${body}`,
    `cd /tmp\ncat > 2${body}`,
    `cat >2${body}`,
    `cd /tmp # it's\ncat > x ${body}\n: '`,
  ]) assert.equal(allowed(command), false, command);
});

function homeRig() {
  const r = rig();
  const home = path.join(r.root, 'home-personal');
  const config = JSON.parse(fs.readFileSync(r.config, 'utf8'));
  config.compartments.harbor = { path: path.join(home, 'job'), accounts: [ACCOUNTS.harbor] };
  fs.writeFileSync(r.config, JSON.stringify(config));
  for (const dir of ['job', 'bot']) fs.mkdirSync(path.join(home, dir), { recursive: true });
  const bash = command => run(r, 'personal', { cwd: path.join(home, 'bot'), tool_name: 'Bash', tool_input: { command } });
  return { home, bash };
}

test('a match operator or the text of an Orca message is not a reach for the home folder', () => {
  const { home, bash } = homeRig();
  const mail = '"${ORCA_CLI_COMMAND:-orca}" orchestration send --to bot:Scotty --type handoff';
  for (const command of [
    'cp a.sh b.sh\ncat > calm.sh <<\'X\'\n[[ $1 =~ ^[0-9]+$ ]] && shift\nX',
    'ps -Ao stat=,comm= | awk \'$1 ~ /^R/ {print $2}\'; grep -r x .',
    'ps | awk -F: \'$2 !~ /x/\'; find . -name y',
    `${mail} --subject 'I did not find it' --body 'It named ${home} and the worker'"'"'s ~ path' 2>&1 | head -1`,
    `orca orchestration reply --id msg_1 --body 'find ~ and ${home}, it'\\''s fine'`,
  ]) {
    const { allowed, stderr } = bash(command);
    assert.equal(allowed, true, command + ': ' + stderr);
  }
});

test('a search of the home folder stays refused beside a match operator or an Orca message', () => {
  const { home, bash } = homeRig();
  for (const command of [
    'find ~ -name x',
    `orca orchestration send${' --a'.repeat(60)} ; find ${home}`,
    'cat \'awk \'$x ~/job/\'note.md\'',
    'ls -R \'awk \'$x ~ /none/\'\'',
    'echo "a\\"; awk "; du \'; awk \'$x ~ /none/\'\'',
    'F=\'ls -R\'; awk() { eval "$1"; }; awk \'$F ~ /none/\'',
    'make -s -f - <<\'M\'\nD =~ \nall:\n\tfind $(D) -name x\nM',
    's=\'D =~ \'; eval " find ${s#*=} -name x"',
    'x=~; find $x',
    'du --exclude=~ .',
    'ls -R ~',
    'find $1 ~ /tmp/ -name x',
    'awk \'{print}\' a; du $1 ~ /tmp/',
    'echo "awk \'"; du $1 ~ /x/ | sort; echo "\'"',
    'awk \'BEGIN { system("x; du ~") }\'',
    'awk \'$1 ~ /x/ { system("x; find ~") }\' a',
    'sh -c \'du ~\'',
    `find ${home} -name x; orca orchestration send --to bot:Scotty --body 'hi'`,
    `orca orchestration send --to bot:Scotty --body 'hi'; find ${home}`,
    `orca orchestration send --to bot:Scotty --body 'hi' | xargs find ${home}`,
    `orca orchestration send --to bot:Scotty --body "$(find ${home})"`,
    `orca orchestration send --to bot:Scotty --body 'a'$(find ${home})'b'`,
    `orca orchestration send --to bot:Scotty --body-file '${home}/job/note.md' --subject 'x'`,
    `orca() { find "$2"; }; orca orchestration send --body '${home}'`,
    `sh -c 'du ~' orchestration send --body 'x'`,
  ]) {
    assert.equal(bash(command).allowed, false, command);
  }
});
