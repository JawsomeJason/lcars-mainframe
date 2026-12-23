'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { getProperty, localDate } = require('./collect');

const INDEX_VERSION = 1;
const OWNER_SIDE = '00 human';
const PRIVATE = ['machine/work', 'local'];
const NOT_KNOWLEDGE = ['00 human/80 templates', 'machine/_templates', 'machine/workflows/_template'];
const STOPWORDS = new Set(`a about after all am an and any are as at be been before being but by can could did do does doing for from get got had has have
  he her his how i if in into is it its jason just know known like me my no not of on or our out over she should so some than that the their them then there
  these they thing this those to up us use used was we were what when where which who whom why will with would you your`.split(/\s+/));

const key = (p) => p.normalize('NFC').toLowerCase();
const under = (p, dirs) => dirs.some((d) => p === d || p.startsWith(d + '/'));

/** @typedef {{path: string, title: string, heading: string, date: string, words: 'jason'|'agent'|'source', passage: string, missing: string[]}} Hit */
/** @typedef {{status: 'found'|'near'|'none', hits: number, near: number, results: Hit[]}} Answer */
/** @typedef {{at: string, by?: string, question: string, status: 'found'|'near'|'none'|'asked-jason', hits?: number, near?: number}} Question */

/** The real path of a personal vault. The root is checked, because with a subfolder as root the Machine/Work exclusion would not match. */
function openVault(dir) {
  if (!dir || !path.isAbsolute(dir)) throw Error('--vault must be an absolute path, so the vault boundary hook can see which vault a command reads.');
  if (!['00 Human', 'Machine'].every((d) => fs.existsSync(path.join(dir, d)))) throw Error(dir + ' is not a vault: it has no "00 Human" and "Machine" folders.');
  return fs.realpathSync(dir);
}

/** Where a vault's index and question log live. hooks/vault-boundary.js guards ~/.local/state/lcars as personal. */
function stateDir(vault, override) {
  const dir = path.resolve(override || path.join(os.homedir(), '.local/state/lcars', crypto.createHash('sha256').update(vault).digest('hex').slice(0, 8)));
  let parent = dir;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  if (under(key(path.join(fs.realpathSync(parent), path.relative(parent, dir))), [key(vault)])) throw Error('--state must be outside the vault.');
  return dir;
}

/** Every note as {rel, stat}. Never opens Machine/Work, local, hidden folders, symlinks or Syncthing conflict copies. */
function* walkNotes(vault, rel = '') {
  for (const entry of fs.readdirSync(path.join(vault, rel), { withFileTypes: true })) {
    const child = rel ? rel + '/' + entry.name : entry.name;
    if (entry.name.startsWith('.') || under(key(child), PRIVATE)) continue;
    if (entry.isDirectory()) yield* walkNotes(vault, child);
    else if (entry.isFile() && /\.md$/i.test(entry.name) && !entry.name.includes('.sync-conflict-')) yield { rel: child, stat: fs.statSync(path.join(vault, child)) };
  }
}

const searchable = (rel) => !under(key(rel), NOT_KNOWLEDGE) && !/(^|\/)(AGENTS|AGENTS\.local|CLAUDE)\.md$/i.test(rel) && !rel.includes('/_versions/');

const property = (text, name) => (getProperty(text, name) || '').replace(/^(["'])(.*)\1$/, '$2');

/** Whether `source` is a web address: the words came from outside, whoever saved them. */
const isCopied = (text) => /^(https?:\/\/\S+|[\w-]+(\.[\w-]+)+)$/i.test(property(text, 'source'));

/** One note as titled sections, each marked with whose words it holds. */
function parseNote(rel, text, stat) {
  const name = path.basename(rel, path.extname(rel));
  const body = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, '').replace(/<!--[\s\S]*?-->/g, '');
  const filed = property(text, 'filed_by') || property(text, 'author');
  const words = isCopied(text) ? 'source' : filed || !under(key(rel), [OWNER_SIDE]) ? 'agent' : 'jason';
  const sections = [{ heading: '', lines: [] }];
  let fence = null;
  for (const line of body.split(/\r?\n/)) {
    const mark = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    const heading = !fence && line.match(/^#{1,6} +(.+?)\s*#*$/)?.[1];
    if (mark) fence = !fence ? mark : mark[0] === fence[0] && mark.length >= fence.length ? null : fence;
    if (heading) sections.push({ heading, lines: [] });
    else sections.at(-1).lines.push(line);
  }
  const date = ['updated', 'date', 'created', 'saved', 'fetched'].map((p) => property(text, p)).find((d) => /^\d{4}-\d{2}-\d{2}/.test(d));
  return {
    title: property(text, 'title') || name,
    date: (date || name.match(/\d{4}-\d{2}-\d{2}/)?.[0] || localDate(stat.mtime)).slice(0, 10),
    sections: sections.map(({ heading, lines }) => ({ heading, body: lines.join('\n').trim(), words: words === 'jason' && heading === 'Activity' ? 'agent' : words }))
      .filter((s, i) => i === 0 || s.body || s.heading),
  };
}

function openIndex(state) {
  let sqlite;
  try { sqlite = require('node:sqlite'); } catch { throw Error('vault-search needs Node 22.13 or later, for node:sqlite.'); }
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  const file = path.join(state, 'index.db');
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  const db = new sqlite.DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 10000');
  return db;
}

/** Brings the index in line with the vault. The diff runs inside the write lock, so two bots at once never index a note twice. */
function refresh(db, vault) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('PRAGMA user_version').get().user_version !== INDEX_VERSION) {
      db.exec(`DROP TABLE IF EXISTS notes; DROP TABLE IF EXISTS sections;
        CREATE TABLE notes (id INTEGER PRIMARY KEY, path TEXT UNIQUE, stamp TEXT, title TEXT, date TEXT);
        CREATE VIRTUAL TABLE sections USING fts5(title, heading, body, words UNINDEXED, note UNINDEXED, tokenize = 'porter unicode61 remove_diacritics 2');
        PRAGMA user_version = ${INDEX_VERSION}`);
    }
    const stale = new Map(db.prepare('SELECT path, id, stamp FROM notes').all().map((n) => [n.path, n]));
    const changed = [];
    for (const { rel, stat } of walkNotes(vault)) {
      if (!searchable(rel)) continue;
      const stamp = stat.ctimeMs + ':' + stat.size;
      if (stale.get(rel)?.stamp === stamp) stale.delete(rel);
      else changed.push({ rel, stat, stamp });
    }
    if (stale.size) {
      const ids = JSON.stringify([...stale.values()].map((n) => n.id));
      db.prepare('DELETE FROM sections WHERE note IN (SELECT value FROM json_each(?))').run(ids);
      db.prepare('DELETE FROM notes WHERE id IN (SELECT value FROM json_each(?))').run(ids);
    }
    const addNote = db.prepare('INSERT INTO notes (path, stamp, title, date) VALUES (?, ?, ?, ?)');
    const addSection = db.prepare('INSERT INTO sections (title, heading, body, words, note) VALUES (?, ?, ?, ?, ?)');
    for (const { rel, stat, stamp } of changed) {
      const note = parseNote(rel, fs.readFileSync(path.join(vault, rel), 'utf8'), stat);
      const id = addNote.run(rel, stamp, note.title, note.date).lastInsertRowid;
      const name = path.basename(rel, path.extname(rel));
      const title = note.title === name ? name : note.title + ' ' + name;
      for (const s of note.sections) addSection.run(title, s.heading, s.body, s.words, id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function terms(question) {
  const all = [...new Set(question.normalize('NFC').toLowerCase().replace(/n?['’](s|t|re|ve|ll|d|m)\b/g, '').match(/[\p{L}\p{N}\p{M}]+/gu) || [])];
  const useful = all.filter((w) => !STOPWORDS.has(w) && (w.length > 1 || /\p{N}|\p{Lo}/u.test(w)));
  return useful.length ? useful : all;
}

const anyOf = (words) => words.map((w) => `"${w}"`).join(' OR ');

/**
 * `found`: one section, with its title and heading, holds every word of the question.
 * `near`: the best section holds more than half of them. Anything less is `none`.
 * @returns {Answer}
 */
function search(db, question, limit = 5) {
  const wanted = terms(question);
  if (!wanted.length) throw Error('The question has no words to search for.');
  const held = new Map();
  const matching = db.prepare('SELECT rowid AS id FROM sections WHERE sections MATCH ?');
  for (const word of wanted) for (const { id } of matching.all(anyOf([word]))) held.set(id, [...(held.get(id) || []), word]);

  const best = new Map();
  db.prepare('SELECT rowid AS id, note FROM sections WHERE sections MATCH ? ORDER BY bm25(sections, 4, 2, 1)').all(anyOf(wanted))
    .filter((r) => held.get(r.id).length * 2 > wanted.length)
    .sort((a, b) => held.get(b.id).length - held.get(a.id).length)
    .forEach((r) => { if (!best.has(r.note)) best.set(r.note, r.id); });
  const full = [...best.values()].filter((id) => held.get(id).length === wanted.length);
  const near = best.size - full.length;

  const read = db.prepare(`SELECT n.path, n.title, s.heading, n.date, s.words, snippet(sections, 2, '', '', '…', 48) AS passage
    FROM sections s JOIN notes n ON n.id = s.note WHERE sections MATCH ? AND s.rowid = ?`);
  const results = (full.length ? full : [...best.values()]).slice(0, limit).map((id) => {
    const row = read.get(anyOf(held.get(id)), BigInt(id)); // a JS number binds as REAL, and FTS5 ignores a REAL rowid
    return { ...row, passage: row.passage.replace(/\s+/g, ' ').trim(), missing: wanted.filter((w) => !held.get(id).includes(w)) };
  });
  return { status: full.length ? 'found' : near ? 'near' : 'none', hits: full.length, near, results };
}

const questionLog = (state) => path.join(state, 'questions.jsonl');

/** @param {Omit<Question, 'at'>} entry */
function logQuestion(state, entry, now = new Date()) {
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  fs.appendFileSync(questionLog(state), JSON.stringify({ at: now.toISOString(), ...entry }) + '\n', { mode: 0o600 });
}

/**
 * Counts for the days from..to. Throws when there is no log, or it starts after `to`: those days are unknown, not 0.
 * `askedJason` is unknown until a bot has logged one, since a log without any cannot tell "none" from "nobody reports them".
 */
function questionCounts(state, from, to = from) {
  const all = fs.readFileSync(questionLog(state), 'utf8').split('\n').flatMap((line) => {
    try { const q = JSON.parse(line); return [{ ...q, day: localDate(new Date(q.at)) }]; } catch { return []; }
  });
  if (!all.length || all[0].day > to) throw Error('the question log has nothing from ' + to + ' or before');
  const inRange = all.filter((q) => q.day >= from && q.day <= to);
  const count = (status) => inRange.filter((q) => q.status === status).length;
  return {
    questions: inRange.length - count('asked-jason'), found: count('found'), near: count('near'), none: count('none'),
    askedJason: all.some((q) => q.status === 'asked-jason' && q.day <= to) ? count('asked-jason') : 'unknown',
    last: inRange.at(-1)?.at,
  };
}

module.exports = { openVault, stateDir, walkNotes, property, isCopied, openIndex, refresh, search, logQuestion, questionCounts };
