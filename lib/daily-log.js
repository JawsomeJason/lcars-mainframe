'use strict';
// Fills one day's note from local facts: its Activity lines, and the vault_* properties the note tracks.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { journalLine, appendActivity, setProperty, getProperty, localDate, newNote, writeNote, DAILY_DIR, TEMPLATE } = require('./collect');
const { walkNotes, property, isCopied, questionCounts } = require('./vault-search');

const PRIVATE_PATHS = ['Machine/Work', 'local'];
const HYGIENE_REPORT = 'Machine/Outputs/vault-hygiene.md';

/** @typedef {{at: Date, tag: string, text: string, link?: string}} Entry */
/** @typedef {{vault: string, state: string, date: string, isLogged: (rel: string) => boolean}} Day */
/** @typedef {{values: Record<string, number|'unknown'>, entries: Entry[]}} Facts */

const lateOn = (date) => new Date(date + 'T23:59:00');
const wikilink = (rel, title) => `[[${rel.replace(/\.md$/i, '')}|${title.replace(/[[\]|\s]+/g, ' ').trim()}]]`;
const plural = (n, one) => n + ' ' + one + (n === 1 ? '' : 's');

/** @param {Day} day @returns {Facts} */
function commits({ vault, date }) {
  const git = (...args) => execFileSync('git', ['-C', vault, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== vault) throw Error('the vault has no git history of its own');
  const log = (format, magic) => git('log', '--no-merges', `--since=${date} 00:00:00`, `--until=${date} 23:59:59`, '--format=' + format, '--', ...PRIVATE_PATHS.map((p) => `:(${magic})${p}`)).split('\n').filter(Boolean);
  const touchedPrivate = new Set(log('%H', 'icase'));
  const entries = log('%H%x09%cI%x09%s', 'exclude,icase').map((line) => {
    const [hash, at, ...subject] = line.split('\t');
    // The subject may name what the private folder holds.
    return { at: new Date(at), tag: 'git', text: touchedPrivate.has(hash) ? 'Committed vault changes.' : 'Committed: ' + subject.join(' ') };
  });
  return { values: { vault_commits: entries.length }, entries };
}

/** Notes an agent filed that day, one entry per agent. @param {Day} day @returns {Facts} */
function filedNotes({ vault, date, isLogged }) {
  const fresh = new Map();
  let filed = 0;
  for (const { rel, stat } of walkNotes(vault)) {
    const text = fs.readFileSync(path.join(vault, rel), 'utf8');
    const agent = property(text, 'filed_by') || (isCopied(text) ? '' : property(text, 'author'));
    if (!agent || /^jason\b/i.test(agent) || property(text, 'created') !== date) continue;
    filed++;
    if (isLogged(rel)) continue;
    const at = [stat.mtime, stat.birthtime].find((t) => localDate(t) === date) || lateOn(date);
    fresh.set(agent, [...(fresh.get(agent) || []), { at, link: wikilink(rel, property(text, 'title') || path.basename(rel, '.md')) }]);
  }
  const entries = [...fresh].map(([agent, notes]) => ({
    at: new Date(Math.max(...notes.map((n) => n.at))),
    tag: agent.replace(/[[\]]/g, ''),
    text: notes.length === 1 ? 'Filed a note.' : `Filed ${notes.length} notes.`,
    link: notes.map((n) => n.link).join(' '),
  }));
  return { values: { vault_notes_filed: filed }, entries };
}

/** @param {Day} day @returns {Facts} */
function questions({ state, date }) {
  const c = questionCounts(state, date);
  const asked = c.askedJason > 0 ? ` ${c.askedJason} more still reached Jason.` : '';
  return {
    values: { vault_questions: c.questions, vault_questions_found: c.found, vault_questions_asked_jason: c.askedJason },
    entries: c.last ? [{ at: new Date(c.last), tag: 'vault-search', text: `Took ${plural(c.questions, 'question')}: ${c.found} found, ${c.near} near, ${c.none} not in the vault.${asked}` }] : [],
  };
}

/** Reads the day's row in the history table that `lcars hygiene` keeps in its report. @param {Day} day @returns {Facts} */
function hygiene({ vault, date, isLogged }) {
  const file = path.join(vault, HYGIENE_REPORT);
  const table = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.startsWith('|')).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  const names = table.find((row) => row[0] === 'Date');
  const row = table.find((cells) => cells[0] === date);
  if (!names || !row) throw Error('no hygiene run on ' + date);
  const [notes, ...issues] = row.slice(1).map((c) => (c ? Number(c) : NaN));
  if (![notes, ...issues].every(Number.isInteger)) throw Error('the hygiene row for ' + date + ' is not all numbers');
  const { mtime } = fs.statSync(file);
  return {
    values: { vault_hygiene_issues: issues.reduce((a, b) => a + b, 0) },
    entries: isLogged(HYGIENE_REPORT) ? [] : [{
      at: localDate(mtime) === date ? mtime : lateOn(date), tag: 'hygiene', link: wikilink(HYGIENE_REPORT, 'Vault hygiene'),
      text: `Checked ${plural(notes, 'note')}: ${issues.map((n, i) => names[i + 2].toLowerCase() + ' ' + n).join(', ')}.`,
    }],
  };
}

const SOURCES = [
  { read: commits, properties: ['vault_commits'] },
  { read: filedNotes, properties: ['vault_notes_filed'] },
  { read: questions, properties: ['vault_questions', 'vault_questions_found', 'vault_questions_asked_jason'], wholeDay: true },
  { read: hygiene, properties: ['vault_hygiene_issues'] },
];

/** Whether an Activity line already links to a note, by the end of its path as Obsidian resolves links. */
function loggedLinks(rows) {
  const targets = rows.filter((r) => /^- \d\d:\d\d \[/.test(r)).flatMap((r) => [...r.matchAll(/\[\[([^\]|#^]+)/g)]).map((m) => '/' + m[1].trim().replace(/\.md$/i, '').toLowerCase());
  return (rel) => targets.some((t) => ('/' + rel.replace(/\.md$/i, '').toLowerCase()).endsWith(t));
}

/**
 * Safe to rerun: a line goes in only when it is not there, and a property only when it is empty or unknown.
 * Counts wait until the day is over, because a count written at noon would stay wrong.
 * @returns {boolean} false when the note has no Activity section to fill
 */
function dailyLog({ vault, state, date, dryRun = false, now = new Date(), write, warn }) {
  const dayOver = date < localDate(now);
  const file = path.join(vault, DAILY_DIR, date + '.md');
  const exists = fs.existsSync(file);
  const before = exists ? fs.readFileSync(file, 'utf8') : newNote(vault, date);
  const rows = before.split(/\r?\n/);
  const day = { vault, state, date, isLogged: loggedLinks(rows) };

  const values = {}, entries = [];
  for (const { read, properties, wholeDay } of SOURCES) {
    if (wholeDay && !dayOver) continue;
    try {
      const facts = read(day);
      Object.assign(values, facts.values);
      entries.push(...facts.entries);
    } catch (error) {
      warn(`warning: ${properties.join(', ')}: unknown (${error.message.split('\n')[0]})\n`);
      for (const p of properties) values[p] = 'unknown';
    }
  }

  const lines = [];
  for (const { at, tag, text, link } of entries.sort((a, b) => a.at - b.at)) {
    const made = journalLine({ at: at.toISOString(), text }, tag, now);
    if (!made.line) { warn(`warning: [${tag}] skipped: ${made.warning}\n`); continue; }
    const line = made.line + (link ? ' ' + link : '');
    if (!rows.includes(line) && !lines.includes(line)) lines.push(line);
  }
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
