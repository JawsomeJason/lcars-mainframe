'use strict';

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

module.exports = { scan };
