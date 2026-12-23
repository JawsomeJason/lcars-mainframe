#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { localDate } = require('../lib/collect');
const { openVault, stateDir, openIndex, refresh, search, logQuestion, questionCounts } = require('../lib/vault-search');

const USAGE = `vault-search --vault <folder> [--by <bot>] [--limit <n>] [--json] <question>
vault-search --vault <folder> [--by <bot>] --asked-jason <question>
vault-search --vault <folder> --stats [--days <n>] [--json]

Asks the vault what it already knows. Each result has its title, date, path, best passage and whose words they are.
Reads every note except those in Machine/Work and local. The first line says one of three things:
  found  a section holds every word of the question
  near   no section holds every word, but one holds more than half; each result names its missing words
  none   nothing found in the vault
--asked-jason logs a question that went to Jason instead. --stats counts both kinds (default: the last 7 days).
Exit 0: found or near. 1: none. 2: usage or read error.`;

const LABEL = { jason: "Jason's words", agent: 'agent-written', source: 'copied from a source' };

function main() {
  const { values: o, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      vault: { type: 'string' }, state: { type: 'string' }, by: { type: 'string' }, limit: { type: 'string', default: '5' }, days: { type: 'string', default: '7' },
      json: { type: 'boolean' }, stats: { type: 'boolean' }, 'asked-jason': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const say = (s) => process.stdout.write(s + '\n');
  if (o.help) { say(USAGE); return 0; }
  for (const name of ['limit', 'days']) if (!/^[1-9]\d{0,3}$/.test(o[name])) throw Error(`--${name} takes a whole number from 1.`);
  const vault = openVault(o.vault);
  const state = stateDir(vault, o.state);
  const question = positionals.join(' ').trim();

  if (o.stats) {
    const from = new Date();
    from.setDate(from.getDate() - o.days + 1);
    const { last, ...counts } = questionCounts(state, localDate(from), localDate());
    say(o.json ? JSON.stringify(counts) : `Last ${o.days} days: ${counts.questions} questions to the vault (${counts.found} found, ${counts.near} near, ${counts.none} none). Asked Jason: ${counts.askedJason}.`);
    return 0;
  }
  if (!question) throw Error('Ask a question.\n\n' + USAGE);
  if (o['asked-jason']) { logQuestion(state, { by: o.by, question, status: 'asked-jason' }); return 0; }

  const db = openIndex(state);
  const { unreadable } = refresh(db, vault);
  for (const rel of unreadable) process.stderr.write('warning: not searched, because it cannot be read: ' + rel + '\n');
  const answer = search(db, question, Number(o.limit));
  db.close();
  if (o.json) say(JSON.stringify(answer));
  else {
    say({
      found: `found: ${answer.hits} note${answer.hits === 1 ? '' : 's'} in the vault`,
      near: `near: no note holds every word, ${answer.near} come${answer.near === 1 ? 's' : ''} close`,
      none: 'none: nothing found in the vault',
    }[answer.status]);
    for (const r of answer.results) {
      say(`\n${r.title} · ${r.date} · ${LABEL[r.words]}${r.missing.length ? ' · missing: ' + r.missing.join(', ') : ''}`);
      say(`  ${r.path}${r.heading && r.heading !== r.title ? ' > ' + r.heading : ''}`);
      if (r.passage) say(`  ${r.passage}`);
    }
  }
  try { logQuestion(state, { by: o.by, question, status: answer.status, hits: answer.hits, near: answer.near }); }
  catch (error) { process.stderr.write('warning: the question was not logged: ' + error.message + '\n'); }
  return answer.status === 'none' ? 1 : 0;
}

try { process.exitCode = main(); } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 2; }
