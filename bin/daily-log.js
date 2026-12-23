#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { localDate } = require('../lib/collect');
const { openVault, stateDir } = require('../lib/vault-search');
const { dailyLog } = require('../lib/daily-log');

const USAGE = `daily-log --vault <folder> [--date YYYY-MM-DD] [--dry-run]

Fills a day's note in 00 Human/10 Daily Notes from local facts: vault commits, notes agents filed,
questions asked with vault-search, and the vault hygiene report. The default day is yesterday.
It appends to ## Activity, and fills the vault_* properties the note has. Counts wait until the day is over.
A rerun adds nothing twice. A fact it cannot read is unknown.
Exit 0: done. 1: the note has no ## Activity heading. 2: usage or read error.`;

function main() {
  const { values: o } = parseArgs({
    options: { vault: { type: 'string' }, state: { type: 'string' }, date: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (o.help) { process.stdout.write(USAGE + '\n'); return 0; }
  const now = new Date();
  const date = o.date || localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || localDate(new Date(date + 'T12:00:00')) !== date) throw Error('--date takes a real day such as 2026-12-23.');
  if (date > localDate(now)) throw Error('--date is in the future.');
  const vault = openVault(o.vault);
  const done = dailyLog({ vault, state: stateDir(vault, o.state), date, dryRun: o['dry-run'], now, write: (s) => process.stdout.write(s), warn: (s) => process.stderr.write(s) });
  return done ? 0 : 1;
}

try { process.exitCode = main(); } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 2; }
