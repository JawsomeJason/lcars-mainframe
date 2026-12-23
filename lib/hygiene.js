'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { discover, providers, trackedProperties, frontmatter, getProperty, setProperty, writeNote, localDate, DAILY_DIR, TEMPLATE } = require('./collect');

const REPORT = 'Machine/Outputs/vault-hygiene.md';
const COMPARTMENTS = 'Machine/Work';
const INTO_COMPARTMENT = /^(?:\.{0,2}\/)*(?:machine\/)?work\//i;
const UNDO = '.lcars/hygiene-undo';
const AREAS = ['Human', 'Machine', 'Outputs', 'Other'];
const CHECKS = { broken: 'Broken links', orphans: 'Orphans', duplicates: 'Duplicate titles', untyped: 'No type' };
const HISTORY = '| Date | Notes | ' + Object.values(CHECKS).join(' | ') + ' |';
const KEEP_RUNS = 26;
const SHOW = 10;
const TYPE_BY_FOLDER = [
  ['Machine/Home/Decisions/', 'adr'], ['Machine/Home/Runbooks/', 'runbook'], ['Machine/Home/Reference/', 'reference'], ['Machine/Outputs/', 'output'],
];
const DAILY_LOG_NUMBER = /^vault_/;
const PLACEHOLDER = /\{\{|<%|[<>]|YYYY|^(\.{3}|…)$/;
const SMALLEST_REAL_READING = 10;
const MIN_READINGS = 5;
const RETIRED_AFTER_DAYS = 30;

/** @typedef {{path: string, text: string, front: string[], area: string, exempt: boolean, title: string}} Note */
/** @typedef {{note: Note, target: string, start: number, bare: boolean, to: string[], fix?: string}} Link `to` is every file the target resolves to */

const areaOf = p => p.startsWith('00 Human/') ? 'Human' : p.startsWith('Machine/Outputs/') ? 'Outputs' : p.startsWith('Machine/') ? 'Machine' : 'Other';
const isTemplateOrOldCopy = p => /^(00 Human\/80 Templates|Machine\/_templates|(Machine|local)\/[Ww]orkflows\/_[^/]*)\/|\/_versions\//.test(p);
const isExempt = p => areaOf(p) === 'Other' || isTemplateOrOldCopy(p) || p.startsWith('Machine/Workflows/') || /(^|\/)(AGENTS(\.local)?|CLAUDE|SKILL|FINDINGS)\.md$/.test(p);
const isDaily = p => p.startsWith(DAILY_DIR + '/');
const stem = p => path.posix.basename(p).replace(/\.md$/i, '');
const fold = s => s.normalize('NFC').toLowerCase();
const wordKey = s => fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const push = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };

function* walk(vault, dir = '') {
  for (const entry of fs.readdirSync(path.join(vault, dir), { withFileTypes: true })) {
    const rel = dir ? dir + '/' + entry.name : entry.name;
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || fold(rel) === fold(COMPARTMENTS)) continue;
    if (entry.isDirectory()) yield* walk(vault, rel);
    else if (entry.isFile()) yield rel;
  }
}

const FENCE = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?<fence>`{3,}(?=[^`\n]*\n)|~{3,})[^\n]*\n[^]*?(?:^[ \t>]*\k<fence>[`~]*[ \t]*\r?$|(?![^]))/;
const COMMENT = /<!--[^]*?-->/;
const CODE_SPAN = /(?<!`)(?<ticks>`+)(?!`)(?:(?!\r?\n[ \t]*\r?\n)[^])*?(?<!`)\k<ticks>(?!`)/;
const HIDDEN = new RegExp([FENCE, COMMENT, CODE_SPAN].map(re => re.source).join('|'), 'gm');

/** Blanks what Obsidian does not read as links, and keeps every offset. */
const maskCode = text => text.replace(HIDDEN, s => s.replace(/[^\r\n]/g, ' '));

function values(front, key) {
  const at = front.findIndex(l => l.startsWith(key + ':'));
  if (at < 0) return [];
  const inline = front[at].slice(key.length + 1).trim().replace(/^#.*/, '');
  let items = [];
  if (/^\[(?!\[)/.test(inline)) items = inline.replace(/^\[|\]$/g, '').split(',');
  else if (inline) items = [inline];
  else for (const line of front.slice(at + 1).filter(l => !/^\s*(#|$)/.test(l))) { const m = line.match(/^\s*- (.*)$/); if (!m) break; items.push(m[1]); }
  return items.map(v => v.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
}

function firstHeading(text) {
  const [front] = text.match(/^\uFEFF?---\r?\n(?:[^]*?\r?\n)?---(?=\r?\n|$)/) || [''];
  const m = maskCode(text).slice(front.length).match(/^# .*$/m);
  return m && text.slice(front.length + m.index + 2, front.length + m.index + m[0].length).trim();
}

function read(vault) {
  const files = [...walk(vault)].sort();
  const notes = files.filter(p => p.endsWith('.md') && p !== REPORT).map(p => {
    const text = fs.readFileSync(path.join(vault, p), 'utf8');
    const front = frontmatter(text);
    return { path: p, text, front, area: areaOf(p), exempt: isExempt(p), title: values(front, 'title')[0] || firstHeading(text) || stem(p) };
  });
  return { files, notes };
}

/** Obsidian's rule: a target matches a file by name, or by the end of its path, with or without .md, in any case. */
function resolver(files) {
  const byName = new Map();
  for (const f of files) for (const name of new Set([path.posix.basename(f), stem(f)])) push(byName, fold(name), f);
  return (target, from) => {
    const wanted = fold(/^\.\.?\//.test(target) ? path.posix.join(path.posix.dirname(from), target) : target.replace(/^\//, ''));
    return (byName.get(path.posix.basename(wanted)) || []).filter(f => [fold(f), fold(f).replace(/\.md$/, '')].some(p => ('/' + p).endsWith('/' + wanted)));
  };
}

function wikilinks(notes, resolve) {
  const out = [];
  for (const note of notes) {
    if (isTemplateOrOldCopy(note.path)) continue;
    for (const m of maskCode(note.text).matchAll(/\[\[([^[\]|#\n]+)([^[\]\n]*)\]\]/g)) {
      const target = m[1].replace(/\\$/, '').trim();
      const to = resolve(target, note.path);
      if (!target || (!to.length && (PLACEHOLDER.test(target) || INTO_COMPARTMENT.test(target)))) continue;
      out.push({ note, target, start: m.index + 2 + m[1].indexOf(target), bare: !m[2].includes('|'), to });
    }
  }
  return out;
}

function markdownTargets(note) {
  return [...maskCode(note.text).matchAll(/\]\((?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+["'][^\n]*?)?\)/g)].flatMap(m => {
    let href = (m[1] || m[2]).replace(/#.*$/, '');
    try { href = decodeURIComponent(href); } catch { /* a stray % is part of the name */ }
    return [path.posix.join(path.posix.dirname(note.path), href), href.replace(/^\//, '')];
  });
}

function proposeFixes(broken, notes) {
  const known = new Map();
  for (const n of notes) if (!n.exempt) for (const key of new Set([stem(n.path), n.title, ...values(n.front, 'aliases')].map(wordKey))) if (key) push(known, key, n.path);
  for (const link of broken) {
    const found = known.get(wordKey(stem(link.target))) || [];
    if (found.length === 1) link.fix = found[0];
  }
}

function checkNotes(files, notes) {
  const links = wikilinks(notes, resolver(files));
  const broken = links.filter(l => !l.to.length);
  proposeFixes(broken, notes);
  const linked = new Set();
  for (const l of links) for (const to of l.to) if (to !== l.note.path) linked.add(to);
  for (const n of notes) if (!isTemplateOrOldCopy(n.path)) for (const to of markdownTargets(n)) if (to !== n.path) linked.add(to);
  const own = notes.filter(n => !n.exempt);
  const titles = new Map();
  for (const n of own) push(titles, fold(n.title), n);
  return {
    broken,
    orphans: own.filter(n => n.area !== 'Outputs' && !isDaily(n.path) && !linked.has(n.path)),
    duplicates: [...titles.values()].filter(list => list.length > 1),
    untyped: own.filter(n => !values(n.front, 'type').length),
    conflicts: files.filter(f => f.includes('.sync-conflict-')),
  };
}

const typeFor = p => !p.startsWith('Machine/') ? undefined : /^(index|readme)$/i.test(stem(p)) ? 'index' : (TYPE_BY_FOLDER.find(([dir]) => p.startsWith(dir)) || [])[1];

const dayBefore = (now, n) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n, 12));

function checkMetrics(vault, daily, pastDays) {
  const provided = providers(discover(vault).connectors);
  const metrics = trackedProperties(vault).filter(name => !DAILY_LOG_NUMBER.test(name)).map(name => {
    const readings = pastDays.map(d => { const raw = daily.has(d) && getProperty(daily.get(d).text, name); return raw && Number.isFinite(Number(raw)) ? Number(raw) : null; });
    const nonzero = readings.filter(Boolean);
    const neverSmall = nonzero.length >= MIN_READINGS && nonzero.every(v => Math.abs(v) >= SMALLEST_REAL_READING);
    const latest = readings.findIndex(v => v !== null);
    return { name, connector: provided.has(name), readings, quiet: latest < 0 ? pastDays.length : latest, zeros: neverSmall ? pastDays.filter((_, i) => readings[i] === 0) : [] };
  });
  const gaps = pastDays.filter((d, i) => !daily.has(d) || (metrics.length > 0 && metrics.every(m => m.readings[i] === null)));
  return { metrics, gaps };
}

function quietJobs(daysByTag, pastDays) {
  return [...daysByTag].map(([tag, on]) => {
    const logged = new Set(on), sorted = [...logged].sort(), last = sorted.at(-1);
    const since = pastDays.filter(d => d >= sorted[0]), active = since.filter(d => d <= last);
    const usual = logged.size >= MIN_READINGS && active.filter(d => logged.has(d)).length / active.length >= 0.6;
    const retired = last < pastDays[RETIRED_AFTER_DAYS - 1];
    return { tag, last, missed: usual && !retired ? since.slice(0, 7).filter(d => !logged.has(d)).length : 0 };
  }).filter(j => j.missed);
}

function unusedWorkflows(notes, daysByTag) {
  const byPath = new Map(notes.map(n => [n.path, n]));
  const ran = (dir, name) => { const f = byPath.get(dir + '/FINDINGS.md'); return daysByTag.has(name) || (f && /^#{2,4} \d{4}-\d\d-\d\d/m.test(maskCode(f.text))); };
  return [...byPath.keys()].map(p => p.match(/^((?:Machine\/Workflows|local\/workflows)\/([^_/][^/]*))\/SKILL\.md$/)).filter(m => m && !ran(m[1], m[2])).map(m => m[2]);
}

function checkRuns(vault, notes, now) {
  const daily = new Map(notes.filter(n => isDaily(n.path) && /^\d{4}-\d\d-\d\d$/.test(stem(n.path))).map(n => [stem(n.path), n]));
  const first = [...daily.keys()].sort()[0];
  const pastDays = [];
  if (first) for (let i = 1; dayBefore(now, i) >= first; i++) pastDays.push(dayBefore(now, i));
  const daysByTag = new Map();
  for (const [day, n] of daily) for (const m of maskCode(n.text).matchAll(/^- \d\d:\d\d \[([^\]]+)\]/gm)) push(daysByTag, m[1], day);
  return { days: pastDays.length, ...checkMetrics(vault, daily, pastDays), quietJobs: quietJobs(daysByTag, pastDays), unused: unusedWorkflows(notes, daysByTag) };
}

function count(found, notes) {
  const zero = { notes: 0, broken: 0, orphans: 0, duplicates: 0, untyped: 0 };
  const rows = Object.fromEntries(AREAS.map(a => [a, { ...zero }]));
  const tally = (key, areas) => { for (const a of areas) rows[a][key]++; };
  tally('notes', notes.map(n => n.area));
  tally('broken', found.broken.map(l => l.note.area));
  tally('orphans', found.orphans.map(n => n.area));
  tally('duplicates', found.duplicates.map(group => group[0].area));
  tally('untyped', found.untyped.map(n => n.area));
  const total = { ...zero };
  for (const row of Object.values(rows)) for (const key in total) total[key] += row[key];
  return { rows, total };
}

const cells = row => [row.notes, ...Object.keys(CHECKS).map(k => row[k])];
const bullets = (items, show) => items.slice(0, SHOW).map(i => '- ' + show(i)).concat(items.length > SHOW ? ['- and ' + (items.length - SHOW) + ' more'] : []);
const unlinked = s => '`' + s.replace(/`/g, "'") + '`';

function topFixes(found, runs) {
  const fixes = [];
  const add = (when, text) => { if (when) fixes.push(text()); };
  const names = metrics => metrics.map(m => unlinked(m.name) + ' (' + m.quiet + ' days)').join(', ');
  const zeros = runs.metrics.filter(m => m.zeros.length);
  const dead = runs.metrics.filter(m => m.connector && m.quiet >= 3);
  const stranded = runs.metrics.filter(m => !m.connector && m.quiet >= 3);
  const links = safeRepairs(found);
  const folders = new Map();
  for (const n of found.untyped) push(folders, n.path.split('/').slice(0, 3).join('/'), n);
  const [folder, untyped] = [...folders].sort((a, b) => b[1].length - a[1].length)[0] || ['', []];

  add(found.conflicts.length, () => 'Merge the Syncthing conflict copies (' + found.conflicts.length + '). Each one holds an edit that lost: ' + found.conflicts.slice(0, 3).map(unlinked).join(', ') + '.');
  add(zeros.length, () => 'Correct a false 0 in ' + zeros.map(m => unlinked(m.name) + ' (' + m.zeros.slice(0, 3).join(', ') + ')').join(', ') + '. Its connector must print null when it has no value.');
  add(dead.length, () => 'Repair the source of the numbers that stopped: ' + names(dead) + '. `lcars doctor` says why.');
  add(stranded.length, () => 'Drop from ' + unlinked(TEMPLATE) + ', or reconnect, the numbers nobody fills: ' + names(stranded) + '.');
  add(runs.quietJobs.length, () => 'Check the jobs that usually log every day: ' + runs.quietJobs.map(j => unlinked(j.tag) + ' missed ' + j.missed + ' of the last 7 days, last seen ' + j.last).join('; ') + '.');
  add(links.length, () => 'Run `lcars hygiene --fix`, then again with `--yes`: it repairs ' + links.filter(r => r.link).length + ' link(s) and adds ' + links.filter(r => r.type).length + ' missing type(s).');
  add(untyped.length > SHOW, () => 'Make whatever writes ' + unlinked(folder + '/') + ' add `type`: ' + untyped.length + ' of the ' + found.untyped.length + ' notes without one are there.');
  return fixes;
}

function history(vault, date) {
  const file = path.join(vault, REPORT);
  const table = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(HISTORY)[1] || '' : '';
  return table.split(/\r?\n/).filter(l => /^\| \d{4}-/.test(l)).map(l => l.split('|').slice(1, -1).map(c => c.trim())).filter(r => r[0] !== date);
}

function render(found, runs, counts, past, date) {
  const last = past[0];
  const trend = (n, i) => {
    const change = last ? n - Number(last[i + 1]) : NaN;
    return n + (Number.isNaN(change) ? '' : ' (' + (change > 0 ? '+' : '') + (change || '=') + ')');
  };
  const row = list => '| ' + list.join(' | ') + ' |';
  const rule = '|---|' + '---:|'.repeat(cells(counts.total).length);
  const section = (title, lines) => lines.length ? ['', '## ' + title, '', ...lines] : [];
  const clean = [[!found.conflicts.length, 'sync conflict copies'], [runs.days && !runs.gaps.length, 'missed daily runs'], [runs.days && !runs.metrics.some(m => m.zeros.length), 'false zeros']].filter(([ok]) => ok);
  const area = a => cells(a === 'Outputs' ? { ...counts.rows[a], orphans: 'exempt' } : counts.rows[a]);
  return [
    '---', 'type: log', 'title: Vault hygiene', 'status: active', 'updated: ' + date, 'author: lcars', 'tags:', '  - type/log', '---',
    '# Vault hygiene', '',
    'Made by `lcars hygiene` on ' + date + '.' + (last ? ' Brackets show the change since ' + last[0] + '.' : '') + ' The next run replaces everything but the history.', '',
    '| Area | Notes | ' + Object.values(CHECKS).join(' | ') + ' |', rule,
    ...AREAS.map(a => row([a, ...area(a)])),
    row(['**All**', ...cells(counts.total).map(trend)]),
    ...(clean.length ? ['', 'Checked and none found: ' + clean.map(([, what]) => what).join(', ') + '.'] : []),
    ...section('Top fixes', topFixes(found, runs).map((f, i) => i + 1 + '. ' + f)),
    ...section('Broken links that need you', bullets(found.broken.filter(l => !l.fix), l => unlinked('[[' + l.target + ']]') + ' in ' + unlinked(l.note.path))),
    ...section('Duplicate titles', bullets(found.duplicates, group => group.map(n => unlinked(n.path)).join(' and '))),
    ...section('Orphans', bullets(found.orphans, n => unlinked(n.path))),
    ...section('Days the daily run left no number', bullets(runs.gaps, d => d)),
    ...section('Workflows with no recorded run', runs.unused.length ? [runs.unused.map(unlinked).join(', ')] : []),
    ...section('History', [HISTORY, rule, ...[[date, ...cells(counts.total)], ...past].slice(0, KEEP_RUNS).map(row)]),
    '',
  ].join('\n');
}

function safeRepairs(found) {
  return [
    ...found.broken.filter(l => l.fix && l.note.path.startsWith('Machine/')).map(link => ({ note: link.note, link })),
    ...found.untyped.filter(n => typeFor(n.path)).map(note => ({ note, type: typeFor(note.path) })),
  ];
}

function repaired(note, edits, resolve) {
  let text = note.text;
  for (const { link } of edits.filter(e => e.link).sort((a, b) => b.link.start - a.link.start)) {
    const to = resolve(stem(link.fix), note.path).length === 1 ? stem(link.fix) : link.fix.replace(/\.md$/, '');
    const end = link.start + link.target.length, close = text.indexOf(']]', end);
    const line = text.slice(text.lastIndexOf('\n', link.start) + 1).split('\n')[0];
    const inTable = line.replace(/\[\[[^\]]*\]\]/g, '').includes('|');
    const label = link.bare ? (inTable ? '\\|' : '|') + link.target : '';
    text = text.slice(0, link.start) + to + text.slice(end, close) + label + text.slice(close);
  }
  for (const { type } of edits.filter(e => e.type)) text = setProperty(text, 'type', type);
  return text;
}

function applyFixes(vault, files, found, { yes, now, write }) {
  const edits = new Map(), types = new Map();
  for (const r of safeRepairs(found)) {
    push(edits, r.note, r);
    if (r.link) write(r.note.path + ': [[' + r.link.target + ']] -> ' + r.link.fix + '\n');
    else push(types, path.posix.dirname(r.note.path) + '/: add type: ' + r.type, r.note);
  }
  for (const [what, list] of types) write(what + ' to ' + list.length + ' note(s)\n');
  if (!edits.size) return write('Nothing to repair.\n');
  if (!yes) return write('Dry run: nothing written. ' + edits.size + ' note(s) would change; add --yes to apply.\n');
  const undo = path.join(vault, UNDO, localDate(now) + '-' + now.getTime());
  const resolve = resolver(files);
  for (const [note, list] of edits) {
    const file = path.join(vault, note.path), copy = path.join(undo, note.path);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.copyFileSync(file, copy);
    writeNote(file, repaired(note, list, resolve));
  }
  write('Changed ' + edits.size + ' note(s). To undo: cp -R "' + undo + '/." "' + vault + '/"\n');
}

/** @returns {number} exit code: findings are not failures */
function hygiene({ vault, dryRun = false, fix = false, yes = false, now = new Date(), write = s => process.stdout.write(s) }) {
  const { files, notes } = read(vault);
  const found = checkNotes(files, notes);
  if (fix) { applyFixes(vault, files, found, { yes: yes && !dryRun, now, write }); return 0; }
  const date = localDate(now);
  const report = render(found, checkRuns(vault, notes, now), count(found, notes), history(vault, date), date);
  if (dryRun) { write(report); return 0; }
  fs.mkdirSync(path.join(vault, path.dirname(REPORT)), { recursive: true });
  writeNote(path.join(vault, REPORT), report);
  write('Wrote ' + REPORT + '\n');
  return 0;
}

module.exports = { hygiene, REPORT };
