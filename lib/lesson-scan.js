'use strict';
const os = require('node:os');
const path = require('node:path');

const KEYS_DIR = process.env.LCARS_KEYS_DIR || path.join(os.homedir(), '.config', 'lcars');
const DENY_LIST = process.env.LCARS_DENY_LIST || path.join(KEYS_DIR, 'deny-list');

const MIN_SUBSTRING_LENGTH = 5;
const NEUTRAL_DIR = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const NEUTRAL_FILE = /^[a-z0-9]+(-[a-z0-9]+)*\.md$/;

const words = (s) => ' ' + s.normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
const compact = (s) => words(s).replace(/ /g, '');

function matcher(term) {
  const c = compact(term);
  if (!c) return () => false;
  if (c.length >= MIN_SUBSTRING_LENGTH) return (s) => compact(s).includes(c);
  const w = words(term);
  return (s) => words(s).includes(w);
}

function variantPattern(term) {
  const c = compact(term);
  if (!c) throw Error('A deny entry needs at least one letter or digit.');
  const esc = ch => (/[0-9a-z]/.test(ch) ? ch : '\\' + ch);
  const core = [...c].map(esc).join('[^0-9A-Za-z\\n]{0,2}');
  const body = c.length >= MIN_SUBSTRING_LENGTH ? core : `(?<![0-9A-Za-z])${core}(?![0-9A-Za-z])`;
  return body;
}

const variantRegExp = (term) => new RegExp(variantPattern(term), 'gi');

function scan(relPath, text, deny) {
  const found = [];
  const segments = relPath.split('/');
  if (!segments.every((s, i) => (i === segments.length - 1 ? NEUTRAL_FILE : NEUTRAL_DIR).test(s))) found.push({ kind: 'file-name', line: 0 });
  const lines = text.split(/\r?\n/);
  deny.forEach((term, i) => {
    const hit = matcher(term);
    if (hit(relPath)) return found.push({ kind: 'deny-term', line: 0, entry: i + 1 });
    let at = lines.findIndex(hit);
    if (at < 0) at = lines.findIndex((l, j) => j + 1 < lines.length && hit(l + ' ' + lines[j + 1]));
    if (at >= 0) found.push({ kind: 'deny-term', line: at + 1, entry: i + 1 });
  });
  return found;
}

function gitDenyEntries(dir, deny) {
  const { spawn } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const git = spawn('git', ['-C', dir, 'cat-file', '--batch-all-objects', '--batch'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const found = new Set();
    let tail = '';
    git.stdout.setEncoding('utf8');
    git.stdout.on('data', (chunk) => {
      const text = tail + chunk;
      for (const f of scan('x.md', text, deny)) if (f.kind === 'deny-term') found.add(f.entry);
      tail = text.slice(-512);
    });
    git.on('close', (code) => (code ? reject(Error(`git cat-file failed in ${dir}`)) : resolve([...found])));
  });
}

module.exports = { KEYS_DIR, DENY_LIST, scan, variantPattern, variantRegExp, gitDenyEntries };
