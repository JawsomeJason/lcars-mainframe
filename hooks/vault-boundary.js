#!/usr/bin/env node
'use strict';
// Claude Code PreToolUse hook: keeps each Claude account inside its own area of a Memory Alpha vault.
// usage: node vault-boundary.js <config.json>   (hook input JSON on stdin; exit 2 refuses the call)
// config: {"vault": "/abs/path", "personal": [emails], "compartments": {"<codename>": [emails]}}
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ALL = '*';
const PERSONAL = 'personal';
const TEXT_KEYS = new Set(['content', 'new_string', 'old_string', 'newText', 'oldText', 'description', 'prompt']);
const SEARCH_TOOL = /^(Grep|Glob)$|^mcp__.*(search|tree|find|glob|grep)/i;
const SEARCH_COMMAND = /(^|[\s;&|(`])(rg|ag|ack|fd|find|tree|du|rsync|tar|zip)(\s|$)|\bgrep\s[^|;&]*-[a-zA-Z]*[rR]|\bgit\s+(-C\s+\S+\s+)?grep\b|\bls\s[^|;&]*-[a-zA-Z]*R|--recursive|\b(os\.walk|rglob|glob|readdir|readdirSync|scandir|listdir|walk)\b/;
const GLOB = /[*?[{]/;

const key = p => p.normalize('NFC').toLowerCase().replace(/\/+$/, '') || '/';
const under = (p, dir) => p === dir || p.startsWith(dir === '/' ? '/' : dir + '/');

/** Every string in the tool input except text the tool writes or shows. */
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(v => strings(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (!TEXT_KEYS.has(k)) strings(v, out);
  return out;
}

/** Path-like words, with ~ and $HOME expanded, plus the bare targets of cd, pushd and -C. */
function words(text) {
  const home = os.homedir();
  const s = text.replace(/\$\{?HOME\}?/g, home);
  const out = s.split(/[\s'"`;|&()<>{}\[\],=:]+/)
    .filter(w => w && (w.includes('/') || w.startsWith('~') || w === '.' || w === '..'))
    .map(w => (w === '~' || w.startsWith('~/') ? home + w.slice(1) : w));
  const dirs = [...s.matchAll(/(?:^|[\s;&|(])(?:cd|pushd|-C)\s+['"]?([^\s'";&|)]+)/g)].map(m => m[1]);
  return { paths: out, dirs };
}

/** The real path of p, resolving symlinks on the longest part that exists. */
function real(p) {
  let head = p;
  const tail = [];
  while (head !== path.dirname(head)) {
    try { return path.join(fs.realpathSync.native(head), ...tail); } catch { tail.unshift(path.basename(head)); head = path.dirname(head); }
  }
  return p;
}

/** The areas a path reaches: personal, a compartment codename, or ALL compartments. */
function areas(p, search, roots) {
  const k = key(p);
  for (const { vault, work } of roots) {
    if (under(k, work) && k !== work) {
      const name = k.slice(work.length + 1).split('/')[0];
      const fileInWork = k === work + '/' + name && fs.statSync(p, { throwIfNoEntry: false })?.isFile();
      if (fileInWork) return [PERSONAL];
      return [GLOB.test(name) ? ALL : name];
    }
    if (search && under(work, k)) return [PERSONAL, ALL];
    if (under(k, vault)) return [PERSONAL];
  }
  return [];
}

/** The areas one tool call reaches. */
function touched(input, config) {
  const cwd = input.cwd || process.cwd();
  const tool = input.tool_name || '';
  const toolInput = input.tool_input || {};
  const texts = strings(toolInput);
  const search = SEARCH_TOOL.test(tool) || (tool === 'Bash' && SEARCH_COMMAND.test(texts.join('\n')));
  const vault = path.resolve(config.vault);
  const roots = [vault, real(vault)].map(v => ({ vault: key(v), work: key(path.join(v, 'Machine', 'Work')) }));

  const found = texts.map(words);
  const dirs = [cwd, ...found.flatMap(f => f.dirs).map(d => path.resolve(cwd, d))];
  const named = found.flatMap(f => f.paths);
  const paths = [...found.flatMap(f => f.dirs).map(d => path.resolve(cwd, d))];
  for (const w of named) {
    if (path.isAbsolute(w)) paths.push(w);
    else for (const d of dirs) paths.push(path.resolve(d, w));
  }
  const pathless = (tool === 'Grep' || tool === 'Glob') ? !toolInput.path : tool === 'Bash' && !named.length;
  const result = new Map();
  const add = (p, asSearch) => {
    for (const candidate of [p, real(p)]) for (const area of areas(candidate, asSearch, roots)) if (!result.has(area)) result.set(area, p);
  };
  for (const p of paths) add(p, search);
  if (tool === 'Bash' || pathless) add(cwd, search && pathless);
  return result;
}

/** The signed-in claude.ai email, checked once per session and cached while the account stays the same. */
function account(session, log) {
  const conf = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
  let recorded = '';
  try { recorded = JSON.parse(fs.readFileSync(conf, 'utf8')).oauthAccount?.emailAddress || ''; } catch {}
  const dir = path.join(process.env.TMPDIR || '/tmp', 'vault-boundary-' + process.getuid());
  const cache = path.join(dir, String(session || 'none').replace(/[^A-Za-z0-9-]/g, ''));
  try {
    const owned = fs.statSync(dir).uid === process.getuid();
    const saved = JSON.parse(fs.readFileSync(cache, 'utf8'));
    if (owned && recorded && saved.recorded === recorded) { log.how = 'cached'; return saved.email; }
  } catch {}
  log.how = 'checked';
  const bin = spawnSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).stdout.trim() || process.env.CLAUDE_CODE_EXECPATH || 'claude';
  let email = '';
  try {
    const status = JSON.parse(spawnSync(bin, ['auth', 'status'], { encoding: 'utf8', timeout: 15000 }).stdout);
    if (status.loggedIn && status.authMethod === 'claude.ai') email = status.email || '';
  } catch {}
  if (email && email === recorded) {
    try {
      fs.mkdirSync(dir, { mode: 0o700, recursive: true });
      if (fs.statSync(dir).uid === process.getuid()) fs.writeFileSync(cache, JSON.stringify({ recorded, email }), { mode: 0o600 });
    } catch {}
  }
  return email;
}

function roles(email, config) {
  const out = new Set();
  if (!email) return out;
  if ((config.personal || []).includes(email)) out.add(PERSONAL);
  for (const [name, emails] of Object.entries(config.compartments || {})) if (emails.includes(email)) out.add(name.toLowerCase());
  return out;
}

function refuse(message) {
  process.stderr.write('Vault boundary: ' + message + '\n');
  process.exit(2);
}

function main() {
  const configPath = process.argv[2];
  if (!configPath || !fs.existsSync(configPath)) return;
  let config, input;
  try { config = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch { refuse(configPath + ' is not valid JSON. Fix it to use any tool.'); }
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { refuse('the hook input was not JSON.'); }
  const reached = touched(input, config);
  if (!reached.size) return;

  const log = {};
  const mine = roles(account(input.session_id, log), config);
  const label = [...mine].join('+') || 'unknown';
  const denied = [...reached].filter(([area]) => !mine.has(area));
  const verdict = denied.length ? 'deny' : 'allow';
  const line = [new Date().toISOString(), input.session_id || 'none', label, verdict, [...reached.keys()].join(','), log.how].join(' ');
  try { fs.appendFileSync(path.join(path.dirname(configPath), 'vault-boundary.log'), line + '\n'); } catch {}
  if (!denied.length) return;
  const [area, where] = denied[0];
  const what = area === ALL ? 'every compartment (a search rooted above Machine/Work/)' : area === PERSONAL ? 'the personal vault' : 'compartment ' + area;
  refuse(`this session's account (${label}) may not reach ${what}: ${where}. Work only inside your own area of the vault.`);
}

main();
