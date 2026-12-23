'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { journalLine, appendActivity, setProperty, getProperty, localDate, newNote, writeNote, DAILY_DIR, TEMPLATE } = require('./collect');
const { walkNotes, property, agentOf, questionCounts } = require('./vault-search');

const PRIVATE_PATHS = ['Machine/Work', 'local'];
const HYGIENE_REPORT = 'Machine/Outputs/vault-hygiene.md';

/** @typedef {{rel: string, title: string, at: Date}} LinkedNote */
/** @typedef {{tag: string, text: string, at: Date} | {tag: string, text: (count: number) => string, notes: LinkedNote[]}} Entry */
/** @typedef {{values: Record<string, number|'unknown'>, entries: Entry[]}} Facts */

const lateOn = (date) => new Date(date + 'T23:59:00');
const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');
const noteName = (rel) => rel.replace(/\.md$/i, '');
const wikilink = ({ rel, title }) => `[[${noteName(rel)}|${title.replace(/[[\]|\s]+/g, ' ').trim()}]]`;

/** @returns {Facts} */
function commits({ vault, date }) {
  const git = (...args) => execFileSync('git', ['-C', vault, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== vault) throw Error('the vault has no git history of its own');
  const log = (format, magic) => git('log', '--no-merges', `--since=${date} 00:00:00`, `--until=${date} 23:59:59`, '--format=' + format, '--', ...PRIVATE_PATHS.map((p) => `:(${magic})${p}`)).split('\n').filter(Boolean);
  const touchedPrivate = new Set(log('%H', 'icase'));
  const entries = log('%H%x09%cI%x09%s', 'exclude,icase').map((line) => {
    const [hash, at, ...subject] = line.split('\t');
    return { at: new Date(at), tag: 'git', text: touchedPrivate.has(hash) ? 'Committed vault changes.' : 'Committed: ' + subject.join(' ') };
  });
  return { values: { vault_commits: entries.length }, entries };
}

/** @returns {Facts} */
function filedNotes({ vault, date }) {
  const byAgent = new Map();
  let filed = 0;
  for (const { rel, stat } of walkNotes(vault)) {
    let text;
    try { text = fs.readFileSync(path.join(vault, rel), 'utf8'); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const agent = agentOf(text);
    if (!agent || property(text, 'created').slice(0, 10) !== date) continue;
    filed++;
    const at = [stat.mtime, stat.birthtime].find((t) => localDate(t) === date) || lateOn(date);
    byAgent.set(agent, [...(byAgent.get(agent) || []), { rel, title: property(text, 'title') || path.basename(noteName(rel)), at }]);
  }
  const text = (count) => (count === 1 ? 'Filed a note.' : `Filed ${count} notes.`);
  return { values: { vault_notes_filed: filed }, entries: [...byAgent].map(([tag, notes]) => ({ tag, text, notes })) };
}

/** @returns {Facts} */
function questions({ state, date }) {
  const c = questionCounts(state, date);
  const asked = c.askedJason > 0 ? ` ${c.askedJason} more still reached Jason.` : '';
  return {
    values: { vault_questions: c.questions, vault_questions_found: c.found, vault_questions_asked_jason: c.askedJason },
    entries: c.last ? [{ at: new Date(c.last), tag: 'vault-search', text: `Took ${plural(c.questions, 'question')}: ${c.found} found, ${c.near} near, ${c.none} not in the vault.${asked}` }] : [],
  };
}

/** The day's row in the history table that `lcars hygiene` keeps in its report. @returns {Facts} */
function hygiene({ vault, date }) {
  const file = path.join(vault, HYGIENE_REPORT);
  if (!fs.existsSync(file)) throw Error('no hygiene report');
  const table = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.startsWith('|')).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  const names = table.find((row) => row[0] === 'Date');
  const row = table.find((cells) => cells[0] === date);
  if (!names || !row) throw Error('no hygiene run on ' + date);
  const [checked, ...issues] = row.slice(1).map((c) => (c ? Number(c) : NaN));
  if (names.length !== row.length || ![checked, ...issues].every(Number.isInteger)) throw Error('the hygiene row for ' + date + ' cannot be read');
  const { mtime } = fs.statSync(file);
  return {
    values: { vault_hygiene_issues: issues.reduce((a, b) => a + b, 0) },
    entries: [{
      tag: 'hygiene',
      text: () => `Checked ${plural(checked, 'note')}: ${issues.map((n, i) => names[i + 2].toLowerCase() + ' ' + n).join(', ')}.`,
      notes: [{ rel: HYGIENE_REPORT, title: 'Vault hygiene', at: localDate(mtime) === date ? mtime : lateOn(date) }],
    }],
  };
}

const SOURCES = [
  { read: commits, properties: ['vault_commits'] },
  { read: filedNotes, properties: ['vault_notes_filed'] },
  { read: questions, properties: ['vault_questions', 'vault_questions_found', 'vault_questions_asked_jason'], needsWholeDay: true },
  { read: hygiene, properties: ['vault_hygiene_issues'] },
];

/** Whether an Activity line already links to a note, by the end of its path as Obsidian resolves links. */
function loggedLinks(rows) {
  const targets = rows.filter((r) => /^- \d\d:\d\d \[/.test(r)).flatMap((r) => [...r.matchAll(/\[\[([^\]|#^]+)/g)]).map((m) => '/' + noteName(m[1].trim()).toLowerCase());
  return (rel) => targets.some((t) => ('/' + noteName(rel).toLowerCase()).endsWith(t));
}

/** The lines this note does not have yet, in time order. */
function missingLines(note, entries, date, warn) {
  const rows = new Set(note.split(/\r?\n/));
  const isLogged = loggedLinks([...rows]);
  const endOfDay = new Date(date + 'T23:59:59.999');
  return entries.flatMap(({ tag, text, at, notes }) => {
    if (!notes) return [{ tag, text, at, links: '' }];
    const fresh = notes.filter((n) => !isLogged(n.rel));
    return fresh.length ? [{ tag, text: text(fresh.length), at: new Date(Math.max(...fresh.map((n) => n.at))), links: ' ' + fresh.map(wikilink).join(' ') }] : [];
  }).sort((a, b) => a.at - b.at).flatMap(({ tag, text, at, links }) => {
    const made = journalLine({ at: at.toISOString(), text }, tag.replace(/[[\]]/g, ''), endOfDay);
    if (!made.line) warn(`warning: [${tag}] skipped: ${made.warning}\n`);
    return made.line && !rows.has(made.line + links) ? [made.line + links] : [];
  });
}

/** @returns {boolean} false when the note has no Activity section to fill */
function dailyLog({ vault, state, date, dryRun = false, now = new Date(), write, warn }) {
  const dayOver = date < localDate(now);
  const values = {}, entries = [];
  for (const { read, properties, needsWholeDay } of SOURCES) {
    if (needsWholeDay && !dayOver) continue;
    try {
      const facts = read({ vault, state, date });
      Object.assign(values, facts.values);
      entries.push(...facts.entries);
    } catch (error) {
      warn(`warning: ${properties.join(', ')}: unknown (${error.message.split('\n')[0]})\n`);
      for (const p of properties) values[p] = 'unknown';
    }
  }

  // Read only now: an edit saved while the facts were gathered must survive the write.
  const file = path.join(vault, DAILY_DIR, date + '.md');
  const exists = fs.existsSync(file);
  const before = exists ? fs.readFileSync(file, 'utf8') : newNote(vault, date);
  const lines = missingLines(before, entries, date, warn);
  const would = dryRun ? 'would ' : '';
  let text = before;
  if (lines.length) {
    text = appendActivity(before, lines);
    if (text === null) { warn(`warning: ${date}.md has no "## Activity" heading\n`); return false; }
    for (const line of lines) write(`${would}add: ${line}\n`);
  }
  const untracked = [];
  if (dayOver && (exists || lines.length)) for (const [name, value] of Object.entries(values)) {
    const current = getProperty(text, name);
    if (current === undefined) untracked.push(name + ': ' + value);
    else if (current && current !== 'unknown') continue;
    else if (current !== String(value)) { text = setProperty(text, name, value); write(`${would}set: ${name}: ${value}\n`); }
  }
  if (untracked.length) write(`not tracked (add to ${TEMPLATE} to keep): ${untracked.join(', ')}\n`);
  if (text === before) write(`${date}: nothing to add\n`);
  else if (!dryRun) { fs.mkdirSync(path.dirname(file), { recursive: true }); writeNote(file, text); }
  return true;
}

module.exports = { dailyLog };
