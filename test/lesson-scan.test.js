'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { scan } = require('../lib/lesson-scan');

const CANARY = 'PROTOCANARY-test-1f2e3d4c';
const DENY = [CANARY, 'Globex Corporation', 'Hank Scorpio', 'Ann'];

test('a clean lesson passes', () => {
  assert.deepEqual(scan('ship-small-prs.md', '# Ship small PRs\n\nReview load drops when PRs stay under 300 lines.\n', DENY), []);
});

test('a planted canary in the body blocks', () => {
  const found = scan('lesson.md', `# Notes\n\nfine\nsee ${CANARY} here\n`, DENY);
  assert.deepEqual(found, [{ kind: 'deny-term', line: 4, entry: 1 }]);
});

test('names match across case, spacing, punctuation and zero-width characters', () => {
  for (const body of ['globex corporation', 'GLOBEX-CORPORATION', 'Globex\u200bCorporation', 'globex_corporation', 'Ｇｌｏｂｅｘ Corporation']) {
    assert.equal(scan('lesson.md', body, DENY).length, 1, body);
  }
});

test('a short name matches only as a whole word', () => {
  assert.deepEqual(scan('lesson.md', 'Annual planning and announcements.', DENY), []);
  assert.deepEqual(scan('lesson.md', 'Asked Ann about it.', DENY), [{ kind: 'deny-term', line: 1, entry: 4 }]);
});

test('a name wrapped over two lines blocks', () => {
  assert.deepEqual(scan('lesson.md', 'thanks to Hank\nScorpio for the help', DENY), [{ kind: 'deny-term', line: 1, entry: 3 }]);
});

test('a deny term in the file name blocks', () => {
  assert.deepEqual(scan('hank-scorpio-retro.md', 'clean', DENY), [{ kind: 'deny-term', line: 0, entry: 3 }]);
});

test('a canary in the file name blocks', () => {
  assert.ok(scan(`${CANARY}-plan.md`, 'clean', DENY).some((f) => f.kind === 'deny-term' && f.line === 0));
});

test('a non-neutral file name blocks', () => {
  for (const name of ['Q3 Plan.md', 'plan_v2.md', 'plan.pdf', 'plan', '.hidden.md', 'plan--x.md']) {
    assert.deepEqual(scan(name, 'clean', DENY), [{ kind: 'file-name', line: 0 }], name);
  }
});

test('findings never carry the matched text', () => {
  const found = scan('lesson.md', `Hank Scorpio said ${CANARY}`, DENY);
  assert.ok(!JSON.stringify(found).includes('Hank') && !JSON.stringify(found).includes('PROTOCANARY'));
});

function cli(args, home = os.tmpdir()) {
  return spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'lesson-scan.js'), ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, LCARS_KEYS_DIR: undefined, LCARS_DENY_LIST: undefined } });
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesson-scan-'));
  const deny = path.join(dir, 'deny.txt');
  fs.writeFileSync(deny, `# canary and names\n${CANARY}\n\nHank Scorpio\n`);
  const lessons = path.join(dir, 'lessons');
  fs.mkdirSync(lessons);
  fs.writeFileSync(path.join(lessons, 'ship-small-prs.md'), 'Keep PRs small.\n');
  return { dir, deny, lessons };
}

test('cli exits 0 on clean lessons', () => {
  const { deny, lessons } = fixture();
  const r = cli(['--deny', deny, lessons]);
  assert.equal(r.status, 0, r.stderr);
});

test('cli exits 1, names the file and line, and never prints the term', () => {
  const { deny, lessons } = fixture();
  fs.mkdirSync(path.join(lessons, 'nested'));
  fs.writeFileSync(path.join(lessons, 'nested', 'retro.md'), `ok\nthanks to Hank Scorpio\n`);
  const r = cli(['--deny', deny, lessons]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /nested\/retro\.md:2: deny entry .*deny\.txt:4\n/);
  assert.ok(!r.stdout.includes('Hank') && !r.stderr.includes('Hank'));
});

test('cli checks folder names under the given root', () => {
  const { deny, lessons } = fixture();
  fs.mkdirSync(path.join(lessons, 'Hank Scorpio'));
  fs.writeFileSync(path.join(lessons, 'Hank Scorpio', 'note.md'), 'ok\n');
  assert.equal(cli(['--deny', deny, lessons]).status, 1);
});

test('cli blocks an empty folder, whose name would move up unchecked', () => {
  const { deny, lessons } = fixture();
  fs.mkdirSync(path.join(lessons, 'nested'));
  const r = cli(['--deny', deny, lessons]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /nested: empty folder/);
});

test('cli checks the target folder name itself', () => {
  const { dir, deny } = fixture();
  const named = path.join(dir, 'hank-scorpio');
  fs.mkdirSync(named);
  fs.writeFileSync(path.join(named, 'note.md'), 'ok\n');
  assert.equal(cli(['--deny', deny, named]).status, 1);
});

test('cli blocks an empty target folder', () => {
  const { dir, deny } = fixture();
  fs.mkdirSync(path.join(dir, 'empty'));
  assert.equal(cli(['--deny', deny, path.join(dir, 'empty')]).status, 1);
});

test('cli reports a single file at its own path', () => {
  const { deny, lessons } = fixture();
  const file = path.join(lessons, 'retro.md');
  fs.writeFileSync(file, 'Hank Scorpio\n');
  assert.equal(cli(['--deny', deny, file]).stdout, `${file}:1: deny entry ${deny}:4\n`);
});

test('cli blocks a symlink instead of crashing', () => {
  const { deny, lessons } = fixture();
  fs.symlinkSync('/nonexistent', path.join(lessons, 'link.md'));
  const r = cli(['--deny', deny, lessons]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /link\.md: not a regular file/);
});

test('cli reads ~/.config/lcars/deny-list when no --deny is given', () => {
  const { dir, deny, lessons } = fixture();
  fs.mkdirSync(path.join(dir, '.config', 'lcars'), { recursive: true });
  fs.copyFileSync(deny, path.join(dir, '.config', 'lcars', 'deny-list'));
  fs.writeFileSync(path.join(lessons, 'retro.md'), 'Hank Scorpio\n');
  const r = cli([lessons], dir);
  assert.equal(r.status, 1);
  assert.ok(!r.stdout.includes('Hank'));
});

test('cli fails closed without a deny list or with an empty one', () => {
  const { dir, lessons } = fixture();
  assert.equal(cli([lessons], dir).status, 2);
  const empty = path.join(dir, 'empty.txt');
  fs.writeFileSync(empty, '# nothing\n\n');
  assert.equal(cli(['--deny', empty, lessons]).status, 2);
  assert.equal(cli(['--deny', path.join(dir, 'missing.txt'), lessons]).status, 2);
});
