'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const BIN = path.join(__dirname, '..', 'bin', 'vault-search.js');
const note = (props, body) => `---\n${props}\n---\n${body}\n`;

function rig(files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-search-')));
  const vault = path.join(root, 'vault');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
    fs.writeFileSync(path.join(vault, rel), text);
  };
  for (const dir of ['00 Human', 'Machine']) fs.mkdirSync(path.join(vault, dir), { recursive: true });
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  const args = (rest) => ['--vault', vault, '--state', path.join(root, 'state'), ...rest];
  const run = (...rest) => spawnSync(process.execPath, [BIN, ...args(rest)], { encoding: 'utf8' });
  const ask = (...rest) => JSON.parse(run('--json', ...rest).stdout);
  return { root, vault, put, args, run, ask };
}

test('a hit has its path, title, date, passage and heading', () => {
  const { ask } = rig({ 'Machine/Outputs/fans.md': note('type: output\ntitle: "Server closet"\nupdated: 2026-12-06', '# Server closet\n\nIntro.\n\n## Cooling\n\nTwo Noctua fans pull air through the door.') });
  const { status, hits, results: [hit] } = ask('How is the server cooled? Which fans?');
  assert.deepEqual([status, hits], ['found', 1]);
  assert.deepEqual(hit, { path: 'Machine/Outputs/fans.md', title: 'Server closet', heading: 'Cooling', date: '2026-12-06', words: 'agent', passage: 'Two Noctua fans pull air through the door.', missing: [] });
});

test('each result is its own note, best match first', () => {
  const { ask } = rig({
    'Machine/a.md': 'Long note. ' + 'Filler words here. '.repeat(80) + 'The turbolift is mentioned once.',
    'Machine/turbolift.md': '# Turbolift\n\nThe turbolift runs on rails.',
    'Machine/c.md': 'Another turbolift note.',
  });
  const { hits, results } = ask('turbolift');
  assert.equal(hits, 3);
  assert.equal(results[0].path, 'Machine/turbolift.md');
  assert.equal(new Set(results.map((r) => r.path)).size, 3);
});

test('words say who wrote them: Jason, an agent, or a source', () => {
  const { ask } = rig({
    '00 Human/idea.md': 'A holodeck in the garage.',
    '00 Human/10 Daily Notes/2026-12-01.md': note('type: daily', '## Notes\n\nholodeck budget\n\n## Activity\n\n- 08:00 [homi] Priced the holodeck.'),
    '00 Human/filed.md': note('filed_by: memory-alpha', 'holodeck filed by a bot'),
    '00 Human/video.md': note('source: https://example.com/v', 'holodeck transcript'),
    'Machine/post.md': note('source: example.com', 'holodeck article'),
    'Machine/research.md': note('source: "Jobs, a look at the garage"\nauthor: jobs', 'holodeck research'),
  });
  const words = Object.fromEntries(ask('--limit', '20', 'holodeck').results.filter((r) => !r.path.includes('Daily')).map((r) => [r.path, r.words]));
  assert.deepEqual(words, {
    '00 Human/idea.md': 'jason',
    '00 Human/filed.md': 'agent', '00 Human/video.md': 'source', 'Machine/post.md': 'source', 'Machine/research.md': 'agent',
  });
  assert.equal(ask('holodeck budget').results[0].words, 'jason');
  assert.equal(ask('priced holodeck').results[0].words, 'agent');
});

test('only words with no other known origin are given to Jason', () => {
  const words = (rel, text) => rig({ [rel]: text }).ask('quokka').results[0].words;
  for (const source of ['youtube.com/watch?v=abc', '"[A talk](https://example.com/talk)"', '"A printed book"']) assert.equal(words('00 Human/n.md', note('source: ' + source, 'quokka')), 'source', source);
  for (const author of ['Jason', '"[[Jason]]"']) assert.equal(words('00 Human/n.md', note('author: ' + author, 'quokka')), 'jason', author);
  assert.equal(words('00 Human/10 Daily Notes/2026-12-01.md', '## Activity\n\n### Morning\n\n- 08:00 [homi] quokka'), 'agent');
  assert.equal(words('00 Human/10 Daily Notes/2026-12-01.md', '```sh``` inline\n\n## Activity\n\n- 08:00 [homi] quokka'), 'agent');
  assert.equal(words('00 Human/10 Daily Notes/2026-12-01.md', '## Activity\n\n- 08:00 [homi] x\n\n## After\n\nquokka'), 'jason');
});

test('text after empty front matter and a # inside a code block stay in the index', () => {
  const { ask } = rig({ 'Machine/a.md': '---\n---\nwombat intro\n\n---\n\nrest', 'Machine/b.md': '## Setup\n\n```sh\n# numbat\n```' });
  assert.equal(ask('wombat').status, 'found');
  assert.equal(ask('numbat').results[0].heading, 'Setup');
});

test('a note that cannot be read is named, and the rest are still searched', () => {
  const r = rig({ 'Machine/a.md': 'wombat', 'Machine/locked.md': 'wombat' });
  fs.chmodSync(path.join(r.vault, 'Machine/locked.md'), 0);
  const { stdout, stderr } = r.run('wombat');
  assert.match(stdout, /^found: 1 note /);
  assert.match(stderr, /cannot be read: Machine\/locked\.md/);
  fs.chmodSync(path.join(r.vault, 'Machine/locked.md'), 0o600);
  assert.equal(r.ask('wombat').hits, 2);
});

test('compartments, local, hidden folders, symlinks and conflict copies are never indexed', () => {
  const r = rig({
    'Machine/Work/AGENTS.md': 'tribble', 'Machine/Work/romulus/note.md': 'tribble', 'local/secret.md': 'tribble', '.trash/old.md': 'tribble',
    'Machine/x.sync-conflict-20261201-1.md': 'tribble', '00 Human/80 Templates/Daily.md': 'tribble', 'Machine/AGENTS.md': 'tribble',
  });
  fs.symlinkSync(path.join(r.vault, 'Machine/Work/romulus'), path.join(r.vault, 'Machine/shortcut'));
  fs.symlinkSync(path.join(r.vault, 'Machine/Work/romulus/note.md'), path.join(r.vault, 'Machine/link.md'));
  assert.equal(r.ask('tribble').status, 'none');
  assert.equal(fs.readFileSync(path.join(r.root, 'state/index.db')).includes('tribble'), false);
});

test('the exclusion holds whatever the case of the folder names', () => {
  const r = rig({ 'machine/WORK/romulus/note.md': 'tribble', 'LOCAL/secret.md': 'tribble' });
  assert.equal(r.ask('tribble').status, 'none');
});

test('nothing found is said plainly, exits 1, and a half match is not a hit', () => {
  const { run, ask } = rig({ 'Machine/a.md': 'The replicator makes tea.' });
  const none = run('phaser', 'coolant');
  assert.deepEqual([none.status, none.stdout], [1, 'none: nothing found in the vault\n']);
  assert.equal(ask('replicator coolant').status, 'none');
  const near = ask('replicator tea coolant');
  assert.deepEqual([near.status, near.hits, near.near, near.results[0].missing], ['near', 0, 1, ['coolant']]);
});

test('the index follows edits, moves and deletes', () => {
  const r = rig({ 'Machine/a.md': 'dilithium', 'Machine/b.md': 'dilithium' });
  assert.equal(r.ask('dilithium').hits, 2);
  r.put('Machine/a.md', 'tritanium');
  fs.renameSync(path.join(r.vault, 'Machine/b.md'), path.join(r.vault, 'Machine/c.md'));
  assert.deepEqual(r.ask('dilithium').results.map((h) => h.path), ['Machine/c.md']);
  assert.equal(r.ask('tritanium').hits, 1);
  fs.rmSync(path.join(r.vault, 'Machine/c.md'));
  assert.equal(r.ask('dilithium').status, 'none');
});

test('two bots searching a new vault at once index each note once', async () => {
  const files = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`Machine/n${i}.md`, 'warp core ' + i]));
  const r = rig(files);
  const search = () => new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...r.args(['--json', 'warp core'])]);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => resolve(JSON.parse(out).hits));
  });
  assert.deepEqual(await Promise.all([search(), search(), search()]), [60, 60, 60]);
});

test('punctuation and FTS operators in a question are only text', () => {
  const { ask } = rig({ 'Machine/a.md': 'NEAR the "shuttle" bay: C-3 AND café' });
  for (const q of ['"shuttle', 'NEAR(shuttle)', 'shuttle* OR', 'c-3 cafe', "what's the shuttle's bay?", "why can't the bay's shuttle"]) assert.equal(ask(q).status, 'found', q);
});

test('questions are logged with their hits, and counted against those that reached Jason', () => {
  const { root, run } = rig({ 'Machine/a.md': 'The replicator makes tea.' });
  run('--by', 'homi', 'replicator');
  run('phaser');
  assert.match(run('--stats').stdout, /2 questions to the vault \(1 found, 0 near, 1 none\)\. Asked Jason: unknown\./);
  run('--by', 'homi', '--asked-jason', 'Which tea?');
  assert.deepEqual(JSON.parse(run('--stats', '--json').stdout), { questions: 2, found: 1, near: 0, none: 1, askedJason: 1 });
  const log = fs.readFileSync(path.join(root, 'state/questions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map(({ at, ...q }) => q), [
    { by: 'homi', question: 'replicator', status: 'found', hits: 1, near: 0 },
    { question: 'phaser', status: 'none', hits: 0, near: 0 },
    { by: 'homi', question: 'Which tea?', status: 'asked-jason' },
  ]);
  assert.equal(fs.statSync(path.join(root, 'state/questions.jsonl')).mode & 0o777, 0o600);
});

test('usage errors exit 2: a relative vault, a subfolder as vault, state inside the vault, no log', () => {
  const r = rig({ 'Machine/Work/romulus/note.md': 'tribble' });
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', cwd: r.root }).status;
  assert.equal(cli('--vault', 'vault', 'tribble'), 2);
  assert.equal(cli('--vault', path.join(r.vault, 'Machine'), '--state', path.join(r.root, 's'), 'tribble'), 2);
  assert.equal(cli('--vault', r.vault, '--state', path.join(r.vault, 'Machine/state'), 'tribble'), 2);
  assert.equal(r.run('--stats').status, 2);
  assert.equal(r.run().status, 2);
});
