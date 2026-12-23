'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { dailyLog } = require('../lib/daily-log');

const DAY = '2026-12-19';
const NOW = new Date(2026, 11, 20, 0, 10);
const TRACKED = ['vault_commits', 'vault_notes_filed', 'vault_questions', 'vault_questions_found', 'vault_questions_asked_jason', 'vault_hygiene_issues'];
const DAILY = `00 Human/10 Daily Notes/${DAY}.md`;
const HYGIENE = 'Machine/Outputs/vault-hygiene.md';
const blank = (props = TRACKED) => `---\ntype: daily\n${props.map((p) => p + ':\n').join('')}---\n\n# ${DAY}\n\n## Notes\n\nMy own words.\n\n## Activity\n\n`;
const filed = (title, extra = '') => `---\ntype: output\ntitle: "${title}"\ncreated: ${DAY}\nauthor: jobs\nfiled_by: memory-alpha\n${extra}---\nBody.\n`;
const at = (h, m) => new Date(2026, 11, 19, h, m);

function rig(files = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'daily-log-')));
  const vault = path.join(root, 'vault'), state = path.join(root, 'state');
  const put = (rel, text, when = at(9, 30)) => {
    const file = path.join(vault, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.utimesSync(file, when, when);
  };
  for (const dir of ['00 Human', 'Machine', '../state']) fs.mkdirSync(path.join(vault, dir), { recursive: true });
  for (const [rel, text] of Object.entries(files)) put(rel, text);
  const git = (...args) => execFileSync('git', ['-C', vault, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args]);
  const commit = (rel, subject, when) => {
    put(rel, subject, when);
    git('add', '--', rel);
    execFileSync('git', ['-C', vault, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', subject], { env: { ...process.env, GIT_AUTHOR_DATE: when.toISOString(), GIT_COMMITTER_DATE: when.toISOString() } });
  };
  const ask = (...entries) => fs.writeFileSync(path.join(state, 'questions.jsonl'), entries.map(([when, status]) => JSON.stringify({ at: when.toISOString(), question: 'q', status }) + '\n').join(''));
  const run = (options = {}) => {
    let out = '', warnings = '';
    const ok = dailyLog({ vault, state, date: DAY, now: NOW, write: (s) => { out += s; }, warn: (s) => { warnings += s; }, ...options });
    return { ok, out, warnings };
  };
  const read = () => fs.readFileSync(path.join(vault, DAILY), 'utf8');
  return { root, vault, put, git, commit, ask, run, read };
}

function fullDay() {
  const r = rig({ [DAILY]: blank() });
  r.git('init', '-q');
  r.commit('Machine/plan.md', 'Add the plan', at(8, 5));
  r.put('Machine/Outputs/a.md', filed('Handover'), at(9, 0));
  r.put('Machine/Outputs/b.md', filed('Base|line'), at(9, 30));
  r.ask([at(10, 0), 'found'], [at(11, 0), 'none'], [at(12, 0), 'asked-jason']);
  r.put(HYGIENE, `| Area | Notes |\n|---|---:|\n| Human | 4 |\n\n| Date | Notes | Broken links | Orphans |\n|---|---:|---:|---:|\n| ${DAY} | 40 | 3 | 2 |\n`, at(13, 0));
  return r;
}

test('a finished day gets its lines in time order and its properties, and nothing else changes', () => {
  const r = fullDay();
  r.run();
  const expected = blank()
    .replace('vault_commits:', 'vault_commits: 1').replace('vault_notes_filed:', 'vault_notes_filed: 2').replace('vault_questions:', 'vault_questions: 2')
    .replace('vault_questions_found:', 'vault_questions_found: 1').replace('vault_questions_asked_jason:', 'vault_questions_asked_jason: 1').replace('vault_hygiene_issues:', 'vault_hygiene_issues: 5');
  assert.equal(r.read().replace(/\n(- .*\n)+/, '\n').trimEnd(), expected.trimEnd());
  assert.deepEqual(r.read().split('\n').filter((l) => l.startsWith('- ')), [
    '- 08:05 [git] Committed: Add the plan',
    '- 09:30 [memory-alpha] Filed 2 notes. [[Machine/Outputs/a|Handover]] [[Machine/Outputs/b|Base line]]',
    '- 12:00 [vault-search] Took 2 questions: 1 found, 0 near, 1 not in the vault. 1 more still reached Jason.',
    '- 13:00 [hygiene] Checked 40 notes: broken links 3, orphans 2. [[Machine/Outputs/vault-hygiene|Vault hygiene]]',
  ]);
});

test('a rerun changes nothing, and a dry run writes nothing', () => {
  const r = fullDay();
  assert.match(r.run({ dryRun: true }).out, /would add: - 08:05 \[git\][\s\S]*would set: vault_commits: 1/);
  assert.equal(r.read(), blank());
  r.run();
  const once = r.read();
  assert.match(r.run().out, /nothing to add/);
  assert.equal(r.read(), once);
});

test('a note its bot already logged is counted but not logged again, and a later note gets its own line', () => {
  const r = rig({ [DAILY]: blank() + '- 09:01 [memory-alpha] Filed the handover. [[a|Handover]]\n', 'Machine/Outputs/a.md': filed('Handover') });
  r.run();
  assert.equal(r.read().match(/^- /gm).length, 1);
  assert.match(r.read(), /^vault_notes_filed: 1$/m);
  r.put('Machine/Outputs/late.md', filed('Late'), at(20, 0));
  r.run();
  assert.match(r.read(), /\n- 20:00 \[memory-alpha\] Filed a note\. \[\[Machine\/Outputs\/late\|Late\]\]\n/);
});

test('what cannot be read is unknown, never 0, and a value already there is kept', () => {
  const r = rig({ [DAILY]: blank().replace('vault_commits:', 'vault_commits: 7') });
  const { warnings } = r.run();
  assert.match(r.read(), /vault_commits: 7\nvault_notes_filed: 0\nvault_questions: unknown\nvault_questions_found: unknown\nvault_questions_asked_jason: unknown\nvault_hygiene_issues: unknown/);
  assert.match(warnings, /vault_commits: unknown/);
  r.ask([at(10, 0), 'found']);
  r.run();
  assert.match(r.read(), /vault_questions: 1\nvault_questions_found: 1\nvault_questions_asked_jason: unknown/);
});

test('an edit saved while the facts are gathered survives', () => {
  const r = rig({ [DAILY]: blank(), 'Machine/Outputs/a.md': filed('Handover') });
  r.run({ warn: () => { if (!r.read().includes('typed')) r.put(DAILY, r.read().replace('My own words.', 'My own words, typed late.')); } });
  assert.match(r.read(), /typed late\.[\s\S]*Filed a note\./);
});

test('a timestamp in created counts, a note by Jason does not, and an old day still gets its lines', () => {
  const r = rig({
    [DAILY]: blank(),
    'Machine/Outputs/a.md': filed('Handover').replace('created: ' + DAY, `created: ${DAY}T09:00`),
    '00 Human/mine.md': `---\ncreated: ${DAY}\nauthor: "[[Jason]]"\n---\n`,
  });
  r.run({ now: new Date(2027, 5, 1) });
  assert.match(r.read(), /vault_notes_filed: 1\n/);
  assert.match(r.read(), /Filed a note\. \[\[Machine\/Outputs\/a\|Handover\]\]/);
});

test('a day before the question log began is unknown', () => {
  const r = rig({ [DAILY]: blank() });
  r.ask([new Date(2026, 11, 20, 0, 5), 'found']);
  r.run();
  assert.match(r.read(), /^vault_questions: unknown$/m);
});

test('a property the note does not have is reported, not added', () => {
  const r = rig({ [DAILY]: blank([]) });
  assert.match(r.run().out, /not tracked \(add to .*Daily\.md to keep\): .*vault_notes_filed: 0/);
  assert.equal(r.read(), blank([]));
});

test('today gets its events but no counts', () => {
  const r = fullDay();
  r.run({ now: at(18, 0) });
  assert.match(r.read(), /\[git\] Committed: Add the plan/);
  assert.doesNotMatch(r.read(), /\[vault-search\]|vault_\w+: \d/);
});

test('private folders stay out: their commits, their notes and the subject of a mixed commit', () => {
  const r = rig({ [DAILY]: blank() });
  r.git('init', '-q');
  r.commit('Machine/Work/orchid/a.md', 'Orchid only', at(8, 0));
  r.put('Machine/Work/orchid/b.md', filed('Orchid note'));
  r.git('add', '-A');
  r.commit('Machine/plan.md', 'Orchid and the plan', at(9, 0));
  const { out, warnings } = r.run();
  assert.doesNotMatch(out + warnings + r.read(), /orchid/i);
  assert.match(r.read(), /- 09:00 \[git\] Committed vault changes\./);
  assert.match(r.read(), /vault_commits: 1\nvault_notes_filed: 0/);
});

test('a missing note is made from the template only when there is something to log', () => {
  const r = rig({ '00 Human/80 Templates/Daily.md': '---\ndate: "{{date:YYYY-MM-DD}}"\nvault_notes_filed:\n---\n\n## Activity\n' });
  r.run();
  assert.equal(fs.existsSync(path.join(r.vault, DAILY)), false);
  r.put('Machine/Outputs/a.md', filed('Handover'));
  r.run();
  assert.match(r.read(), /date: "2026-12-19"\nvault_notes_filed: 1\n---\n\n## Activity\n- 09:30 \[memory-alpha\] Filed a note\./);
});

test('a note with no Activity heading is left alone', () => {
  const r = rig({ [DAILY]: '# Mine\n', 'Machine/Outputs/a.md': filed('Handover') });
  const { ok, warnings } = r.run();
  assert.deepEqual([ok, r.read()], [false, '# Mine\n']);
  assert.match(warnings, /no "## Activity" heading/);
});

test('the command takes real, past days only', () => {
  const r = rig();
  const bin = path.join(__dirname, '..', 'bin', 'daily-log.js');
  const run = (...args) => spawnSync(process.execPath, [bin, '--vault', r.vault, '--state', path.join(r.root, 'state'), '--dry-run', ...args], { encoding: 'utf8' }).status;
  assert.deepEqual([run(), run('--date', '2026-02-30'), run('--date', '2999-01-01')], [0, 2, 2]);
});
