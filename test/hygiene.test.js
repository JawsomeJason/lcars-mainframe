'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hygiene, REPORT } = require('../lib/hygiene');
const { dailyLog } = require('../lib/daily-log');

const NOW = new Date(2026, 11, 20, 9);
const DAILY = '00 Human/10 Daily Notes/';
const typed = (body, type = 'output') => `---\ntype: ${type}\n---\n${body}`;

function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lcars-hygiene-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

function run(vault, opts = {}) {
  let out = '';
  hygiene({ vault, now: NOW, write: s => { out += s; }, ...opts });
  return out;
}
const report = (files, opts) => run(tree(files), { dryRun: true, ...opts });
const row = (text, area) => text.split('\n').find(l => l.startsWith('| ' + area + ' |')).split('|').slice(2, -1).map(c => c.trim());
const section = (text, title) => (text.split('\n## ' + title + '\n')[1] || '').split('\n## ')[0];
const snapshot = vault => Object.fromEntries(fs.readdirSync(vault, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
  .map(e => path.join(e.parentPath, e.name)).map(f => [path.relative(vault, f), fs.readFileSync(f, 'utf8')]).filter(([f]) => !f.startsWith('.lcars')));

function dailies(days, activity = () => '') {
  return Object.fromEntries(days.map((front, i) => {
    const day = '2026-12-' + String(19 - i).padStart(2, '0');
    return [DAILY + day + '.md', front === null ? null : `---\ntype: daily\n${front}\n---\n# ${day}\n\n## Activity\n${activity(i)}`];
  }).filter(([, text]) => text !== null));
}
const template = (...names) => ({ '00 Human/80 Templates/Daily.md': `---\ntype: daily\n${names.map(n => n + ':').join('\n')}\n---\n` });

test('a link is broken only when no file answers to it, as in Obsidian', () => {
  const out = report({
    'Machine/Home/Real Note.md': typed('x'),
    'Machine/Home/Wait for it....md': typed('x'),
    'Machine/Home/chart.png': '',
    'Machine/Home/a.md': typed([
      '[[real note]] [[Home/Real Note#Part|shown]] [[Machine/Home/Real Note.md]] ![[chart.png]] [[#here]] [[./Real Note]] [[Wait for it...]]',
      '| [[Real Note\\|cell]] |',
      '`[[span]]` ``[[a ` b]]`` [[{{title}}]] [[<name>]] [[YYYY-MM-DD log]] [[...]] <!-- [[comment]] -->',
      '```md\n[[fenced]]\n```', '```one line```', '- ~~~\n  [[tilde]]\n  ~~~',
      '[[Gone]] [[Elsewhere/Real Note]] [[Missing#Part|label]]',
    ].join('\n')),
    '00 Human/80 Templates/Task.md': '[[Project Name]]',
  });
  assert.equal(row(out, 'Machine')[1], '3');
  assert.match(section(out, 'Broken links that need you'), /\[\[Gone\]\].*\n.*\[\[Missing\]\]/);
});

test('orphans: a wikilink, a path link or a Markdown link saves a note; Outputs, daily and system notes are exempt', () => {
  const out = report({
    'Machine/Home/index.md': typed('[[Wiki]] [md](docs/By%20Link.md) [web](https://example.com/x.md) [[index]]'),
    'Machine/Home/Wiki.md': typed('[[index]]'),
    'Machine/Home/docs/By Link.md': typed('x'),
    'Machine/Home/Alone.md': typed('[[Alone]]'),
    'Machine/Home/AGENTS.md': 'x', 'Machine/Workflows/job/SKILL.md': 'x', 'Machine/Outputs/done.md': typed('x'),
    [DAILY + '2026-12-19.md']: typed('x', 'daily'), 'Start Here.md': 'x',
  });
  assert.equal(section(out, 'Orphans').trim(), '- `Machine/Home/Alone.md`');
  assert.equal(row(out, 'Outputs')[2], 'exempt');
});

test('duplicate titles compare the title property, then the heading, then the file name', () => {
  const out = report({
    '00 Human/40 Resources/One.md': '---\ntype: x\n# a YAML comment is not a heading\n---\n# Same thing\n',
    '00 Human/40 Resources/Two.md': '---\ntype: x\ntitle: "same thing"\n# a YAML comment is not a heading\n---\n# Other\n',
    '00 Human/40 Resources/Three.md': '---\n# a YAML comment is not a heading\n---\n```\n# Same thing\n```\n',
    'Machine/Outputs/posts/_versions/old.md': '# Same thing\n',
  });
  assert.equal(section(out, 'Duplicate titles').trim(), '- `00 Human/40 Resources/One.md` and `00 Human/40 Resources/Two.md`');
});

test('a note needs a type value; files with a format of their own do not', () => {
  const out = report({
    'Machine/Home/blank.md': '---\ntype:\nstatus: active\n---\n', 'Machine/Home/none.md': 'x', 'Machine/Home/list.md': '---\ntype:\n  - output\n---\n',
    'Machine/Home/CLAUDE.md': 'x', 'Machine/_templates/log.md': 'x', 'Machine/Workflows/job/FINDINGS.md': 'x', 'local/AGENTS.md': 'x',
  });
  assert.equal(row(out, 'Machine')[4], '2');
});

test('a 0 is false only in a number that is otherwise never small', () => {
  const day = (worth, mail) => `net_worth: ${worth}\nunread: ${mail}`;
  const out = report({ ...template('net_worth', 'unread'), ...dailies([day(-900, 0), day(0, 3), day(-901, 0), day('unknown', 12), day(-900, 40), day(-900, 0), day(-899, 9)]) });
  assert.match(out, /false 0 in `net_worth` \(2026-12-18\)\./);
  assert.doesNotMatch(out, /unread/);
});

test('a missing note and a day with no reading are gaps; today is not late yet', () => {
  const out = report({ ...template('subs'), ...dailies(['subs: 5', 'subs: unknown', null, 'subs: 0', 'subs:']) });
  assert.deepEqual(section(out, 'Days the daily run left no number').trim().split('\n'), ['- 2026-12-18', '- 2026-12-17', '- 2026-12-15']);
});

test('a number that stopped is split by whether a connector fills it', () => {
  const out = report({
    ...template('subs', 'by_hand', 'fine'),
    'local/connectors/c/connector.json': JSON.stringify({ properties: ['subs', 'fine'], run: ['node', 'c.cjs'] }),
    ...dailies([1, 2, 3, 4].map(i => (i < 4 ? 'subs: unknown\nfine: 2' : 'subs: 5\nfine: 1\nby_hand: 3'))),
  });
  assert.match(out, /Repair the source of the numbers that stopped: `subs` \(3 days\)\./);
  assert.match(out, /numbers nobody fills: `by_hand` \(3 days\)\./);
});

test('the daily log reads the report, and the numbers it fills are not called unfilled', () => {
  const vault = tree({ ...template('vault_hygiene_issues'), ...dailies(['', '', '', '']), [DAILY + '2026-12-20.md']: typed('## Activity\n', 'daily'), 'Machine/Home/a.md': typed('[[Gone]]') });
  run(vault);
  assert.doesNotMatch(fs.readFileSync(path.join(vault, REPORT), 'utf8'), /vault_hygiene_issues/);
  let out = '';
  dailyLog({ vault, state: path.join(vault, 'none'), date: '2026-12-20', dryRun: true, now: new Date(2026, 11, 21, 9), write: s => { out += s; }, warn: () => {} });
  assert.match(out, /add: .*\[hygiene\] .*\n[^]*vault_hygiene_issues: 2/);
});

test('a job that logged most days and went quiet is named; an occasional one is not', () => {
  const lines = i => (i >= 2 ? '- 07:00 [mirror] ran\n' : '') + (i === 8 ? '- 08:00 [someone] once\n' : '');
  const out = report(dailies(Array(10).fill('status: active'), lines));
  assert.match(out, /`mirror` missed 2 of the last 7 days, last seen 2026-12-17\./);
  assert.doesNotMatch(out, /someone/);
});

test('a workflow has run when FINDINGS holds a dated entry or the Activity log names it', () => {
  const example = '## Run log\n<!-- in this shape:\n### 2026-01-01: example\n-->\n';
  const out = report({
    'Machine/Workflows/never/SKILL.md': 'x', 'Machine/Workflows/never/FINDINGS.md': example,
    'Machine/Workflows/found/SKILL.md': 'x', 'Machine/Workflows/found/FINDINGS.md': example + '\n### 2026-12-01: real\n',
    'Machine/Workflows/logged/SKILL.md': 'x', 'local/workflows/mine/SKILL.md': 'x', 'Machine/Workflows/_template/SKILL.md': 'x',
    ...dailies([''], () => '- 09:00 [logged] ran\n'),
  });
  assert.equal(section(out, 'Workflows with no recorded run').trim(), '`never`, `mine`');
});

test('a daily job that died is still named after its outage; one silent for a month is retired', () => {
  const quietFor = n => report(dailies(Array(19).fill(''), i => (i >= n && i < n + 6 ? '- 07:00 [mirror] ran\n' : '')));
  assert.match(quietFor(12), /`mirror` missed 7 of the last 7 days/);
  const day = n => { const d = new Date(2026, 11, 20 - n, 12); return DAILY + [d.getFullYear(), d.getMonth() + 1, String(d.getDate()).padStart(2, '0')].join('-') + '.md'; };
  const old = report(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [day(i + 1), i >= 32 ? '- 07:00 [mirror] ran\n' : 'x'])));
  assert.doesNotMatch(old, /mirror/);
});

test('a compartment is never opened, and a link into it is neither counted nor printed', () => {
  const vault = tree({ 'Machine/Home/a.md': typed('[[Machine/Work/secretname/plan]] [[../Work/secretname/plan]] [[Work/secretname/plan]] [[/Machine/Work/secretname/plan]]'), 'Machine/Work/secretname/plan.md': '[[Gone]]' });
  fs.chmodSync(path.join(vault, 'Machine/Work'), 0o000);
  try {
    const out = run(vault, { dryRun: true });
    assert.doesNotMatch(out, /secretname/);
    assert.deepEqual(row(out, '**All**').slice(0, 2), ['1', '0']);
  } finally { fs.chmodSync(path.join(vault, 'Machine/Work'), 0o700); }
});

test('the report shows the change since the last run, keeps the history and never counts itself', () => {
  const vault = tree({ 'Machine/Home/a.md': typed('[[Gone]] [[b]]'), 'Machine/Home/b.md': typed('[[a]]') });
  run(vault, { now: new Date(2026, 11, 13, 9) });
  fs.writeFileSync(path.join(vault, 'Machine/Home/c.md'), '[[Gone too]]');
  run(vault);
  run(vault);
  const text = fs.readFileSync(path.join(vault, REPORT), 'utf8');
  assert.deepEqual(row(text, '**All**'), ['3 (+1)', '2 (+1)', '1 (+1)', '0 (=)', '1 (+1)']);
  assert.deepEqual(section(text, 'History').match(/^\| \d{4}.*$/gm), ['| 2026-12-20 | 3 | 2 | 1 | 0 | 1 |', '| 2026-12-13 | 2 | 1 | 0 | 0 | 0 |']);
});

const FIXABLE = {
  'Machine/Home/Decisions/ADR-003 Local cache.md': '---\ntype: adr\naliases:\n  - ADR-003\n---\n',
  'Machine/Home/Twin A.md': '---\ntype: output\ntitle: Twin\n---\n', 'Machine/Home/Twin B.md': '---\ntype: output\ntitle: Twin\n---\n',
  'Machine/Home/a.md': typed('[[ADR-003]] and [[Old/ADR-003 local-cache#Why|why]] `[[ADR-003]]` [[Twin]]\n| [[ADR-003]] |\r\n'),
  'Machine/Outputs/posts/README.md': '# Posts\n', 'Machine/Outputs/posts/p.md': '---\nsource: x\n---\nbody\n', 'Machine/Home/loose.md': 'no rule for this folder\n',
  '00 Human/40 Resources/mine.md': '[[ADR-003]]\n',
};

test('hidden text: whichever of a code span, a comment and a fence opens first wins', () => {
  const out = report({ 'Machine/Home/a.md': typed('Use `<!--` to open. [[Gone]] <!-- `a --> [[Lost]] ` <!--\n```\n--> [[Left]]') });
  assert.equal(section(out, 'Broken links that need you').match(/^- /gm).length, 3);
});

test('a link to the report itself is not broken, and Markdown links with a title, parentheses or a root path save a note', () => {
  const vault = tree({
    'Machine/Home/index.md': typed('[[vault-hygiene]] [[index2]] [x](b.md "title") [y](<c (d).md>) [z](Machine/Home/docs/e.md) [w](f(1).md#part)'),
    'Machine/Home/index2.md': typed('[[index]]'),
    ...Object.fromEntries(['b.md', 'c (d).md', 'docs/e.md', 'f(1).md'].map(f => ['Machine/Home/' + f, typed('# ' + f)])),
  });
  run(vault);
  assert.deepEqual(row(run(vault, { dryRun: true }), 'Machine').slice(1), ['0', '0', '0', '0']);
});

test('--fix without --yes writes nothing', () => {
  const vault = tree(FIXABLE), before = snapshot(vault);
  assert.match(run(vault, { fix: true }), /Dry run: nothing written\. 3 note\(s\) would change/);
  assert.match(run(vault, { fix: true, yes: true, dryRun: true }), /Dry run/);
  assert.deepEqual(snapshot(vault), before);
  assert.ok(!fs.existsSync(path.join(vault, '.lcars')));
});

test('--fix --yes repairs unambiguous links and types under Machine/, a second run finds nothing, and the undo restores every byte', () => {
  const vault = tree(FIXABLE), before = snapshot(vault);
  const out = run(vault, { fix: true, yes: true });
  assert.deepEqual(snapshot(vault), {
    ...before,
    'Machine/Home/a.md': typed('[[ADR-003 Local cache|ADR-003]] and [[ADR-003 Local cache#Why|why]] `[[ADR-003]]` [[Twin]]\n| [[ADR-003 Local cache\\|ADR-003]] |\r\n'),
    'Machine/Outputs/posts/README.md': '---\ntype: index\n---\n\n# Posts\n',
    'Machine/Outputs/posts/p.md': '---\nsource: x\ntype: output\n---\nbody\n',
  });
  assert.match(run(vault, { fix: true, yes: true }), /Nothing to repair/);
  const undo = spawnSync('sh', ['-c', out.match(/To undo: (.*)/)[1]], { encoding: 'utf8' });
  assert.equal(undo.status, 0, undo.stderr);
  assert.deepEqual(snapshot(vault), before);
});

test('--fix keeps tables, titles and frontmatter whole, and refuses a near match', () => {
  const vault = tree({
    'Machine/Outputs/ADR 3 Cache.md': '---\ntype: adr\naliases: [ADR-003]\n---\n',
    'Machine/Outputs/Release 11.2.md': typed('# Deploy `foo`'), 'Machine/Outputs/other.md': typed('# Deploy `bar`'),
    'Machine/Outputs/links.md': typed('> | [[ADR-003]] | x |\n[[ADR-003]] | x\n[[Release 1.12]] [[Deploy]]\n'),
    'Machine/Outputs/blank.md': '---\n\n---\nbody\n',
    'Machine/Outputs/commented.md': '---\ntype:\n  # kind\n\n  - output\n---\n',
  });
  const before = snapshot(vault);
  assert.equal(row(run(vault, { dryRun: true }), 'Outputs')[3], '0');
  run(vault, { fix: true, yes: true });
  assert.deepEqual(snapshot(vault), {
    ...before,
    'Machine/Outputs/links.md': typed('> | [[ADR 3 Cache\\|ADR-003]] | x |\n[[ADR 3 Cache\\|ADR-003]] | x\n[[Release 1.12]] [[Deploy]]\n'),
    'Machine/Outputs/blank.md': '---\n\ntype: output\n---\nbody\n',
  });
});

test('lcars hygiene runs from the command line and the launchd template calls it', () => {
  const vault = tree({ 'Machine/Home/a.md': typed('x') });
  const plist = fs.readFileSync(path.join(__dirname, '../launchd/vault-hygiene.plist'), 'utf8')
    .replaceAll('@REPO@', path.join(__dirname, '..')).replaceAll('@VAULT@', vault).replaceAll('@HOME@', vault);
  const args = [...plist.split('ProgramArguments')[1].split('</array>')[0].matchAll(/<string>(.*?)<\/string>/g)].map(m => m[1]);
  const r = spawnSync(args[0], args.slice(1), { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(vault, REPORT)));
});
