#!/usr/bin/env node
'use strict';
// usage: node vault-boundary.js <folder>/config.json   (hook input JSON on stdin; exit 2 refuses the call)
// config: {"vault": "/abs/path", "personal": [emails], "compartments": {"<codename>": [emails] | {"path": "/abs/path", "accounts": [emails]}}}
// A compartment without a path lives at <vault>/Machine/Work/<codename>.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const EVERY_COMPARTMENT = '*';
const PERSONAL = 'personal';
const BOUNDARY = 'boundary';
const PAYLOAD_KEYS = new Set(['content', 'new_string', 'old_string', 'newText', 'oldText', 'description', 'prompt', 'new_source']);
const SEARCH_TOOL = /^(Grep|Glob)$|^mcp__.*(search|tree|find|glob|grep)/i;
const SEARCH_COMMAND = /(^|[\s;&|(`])(rg|ag|ack|fd|find|tree|du|rsync|tar|zip)(\s|$)|\bgrep\s[^|;&]*-[a-zA-Z]*[rR]|\bgit\s+(-C\s+\S+\s+)?grep\b|\bls\s[^|;&]*-[a-zA-Z]*R|--recursive|\b(os\.walk|rglob|glob|readdir|readdirSync|scandir|listdir|walk)\b/;
const WALKER_COMMAND = /(^|[\s;&|(`])((\S*\/)?(node|python\d*(\.\d+)?|ruby|perl|php|deno|bun|tsx|npx|sh|bash|zsh|fish|osascript|ditto)(\s|$)|cp\s+(-\S*\s+)*-\S*[rRa]|scp\s+-\S*r|\S*\.(c?js|mjs|ts|py|rb|pl|sh)(\s|$))/;
const GLOB =/[*?[{]/;
const HEREDOC = /(<<-?\s*(['"]?)(\w+)\2[^\n]*)\n[\s\S]*?\n\s*\3(?=\n|$)/g;
const REDIRECT = /\d*&?[<>]+&?\s*[^\s|;&]+/g;
const SHELL_WORD = /(?:[\w.\/~-]|\$\w|\$\{\w+\}|"(?:[\w.\/~ -]|\$\w|\$\{\w+\})*"|'[\w.\/~ -]*')+/.source;
const SETUP_STEP = `(?:(?:mkdir|cd|touch|chmod)(?:[ \\t]+${SHELL_WORD})+|[A-Za-z]=${SHELL_WORD})[ \\t]*(?:&&|;|\\n)[ \\t\\n]*`;
const OPENING_HEREDOC_WRITES = new RegExp(`((?:${SETUP_STEP})*cat[ \\t]*>>?[ \\t]*${SHELL_WORD}[ \\t]*(?<![ \\t>]\\d+)<<[ \\t]*(['"])(\\w+)\\2\\n)(?:[^\\n]*\\n)*?\\3(?:\\n|$)`, 'gy');
const QUOTED = /'[^']*'(?:(?:"'"|\\')'[^']*')*/.source;
const ORCA_MAIL = new RegExp(`^\\s*(?:orca(?:-ide|-dev)?|"\\$\\{ORCA_CLI_COMMAND:-orca\\}")[ \\t]+orchestration[ \\t]+(?:send|reply|ask)(?:[ \\t]+--(?:subject|body|question)[ \\t]+${QUOTED}|[ \\t]+--[a-z-]+(?:[ \\t]+[\\w:.][\\w:.-]*)?)+(?:[ \\t]+2>&1)?(?:[ \\t]*\\|[ \\t]*(?:head|tail)(?:[ \\t]+-(?:n[ \\t]*)?\\d+)?)?\\s*$`);
const MAIL_TEXT = new RegExp(`(--(?:subject|body|question)[ \\t]+)${QUOTED}`, 'g');
const TEST_MATCH = /((?:^|\n|;|&&|\|\||\bif|\bwhile)[ \t]*(?:![ \t]*)?\[\[[ \t]+"?\$\{?\w+\}?"?[ \t]+)=~(?=[ \t][^\n]*\]\])/g;
const AWK_MATCH = /((?:^|[|;&\n]|\bdo )[ \t]*g?awk(?:[ \t]+-F[ \t]*(?:'[^']*'|[^\s'"|;&]+))?[ \t]+'[ \t]*\$\w+[ \t]*)!?~(?=[ \t]*\/(?:\\.|[^\/\\\n'])*\/[ \t]*[{'])/g;
// Every quote before this point is closed, so the next one opens a string.
const CLOSED_QUOTES = /^(?:[^'"\\#<`$]|\$(?!')|\\.|'[^']*'|"(?:[^"\\`$]|\$(?!\()|\\.)*")*$/;
const REDEFINES_AWK = /\balias\b|\bfunction\b|\bg?awk[ \t]*\(/;
const PERSONAL_STATE = path.join(os.homedir(), '.local', 'state', 'lcars');

const key = p => p.normalize('NFC').toLowerCase().replace(/\/+$/, '') || '/';
const cacheDir = () => path.join(process.env.TMPDIR || '/tmp', 'vault-boundary-' + process.getuid());
const under = (p, dir) => p === dir || p.startsWith(dir === '/' ? '/' : dir + '/');

function pathSources(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(v => pathSources(v, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) if (!PAYLOAD_KEYS.has(k)) pathSources(v, out);
  return out;
}

// Blanks what a command only compares or sends, so it is not read as a path the command opens.
function opened(command) {
  const text = command.replace(OPENING_HEREDOC_WRITES, '$1\n$3\n').replace(TEST_MATCH, '$1=')
    .replace(AWK_MATCH, (match, head, at, whole) => (REDEFINES_AWK.test(whole) || !CLOSED_QUOTES.test(whole.slice(0, at)) ? match : head));
  return ORCA_MAIL.test(text) ? text.replace(MAIL_TEXT, "$1''") : text;
}

function words(text, cwd, whole) {
  const home = os.homedir();
  const tilde = w => (w === '~' || w.startsWith('~/') ? home + w.slice(1) : w);
  const s = text.replace(/\$\{?HOME\}?/g, home);
  const quoted = [...s.matchAll(/'([^']*)'/g), ...s.matchAll(/"([^"]*)"/g)].map(m => m[1]);
  const split = whole ? [s.trim()] : s.split(/(?<!\\)[\s'"`;|&()<>{}\[\],=:]+/).map(w => w.replace(/\\(.)/g, '$1'));
  const paths = [...quoted, ...split]
    .filter(w => w && (w.includes('/') || w.startsWith('~') || w === '.' || w === '..'))
    .map(tilde);
  const dirs = [];
  let cur = cwd;
  for (const m of s.matchAll(/(?:^|[\s;&|(])(?:cd|pushd|-C)\s+((?:\\.|'[^']*'|"[^"]*"|[^\s;&|)'"])+)/g)) {
    const word = m[1].replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c) => a ?? b ?? c);
    cur = path.resolve(cur, tilde(word));
    dirs.push(cur);
  }
  return { paths, dirs };
}

const isSearch = command => SEARCH_COMMAND.test(command) || WALKER_COMMAND.test(command);

function searchesCwd(command, cwd) {
  if (/(^|[\s;&|(])(cd|pushd)\s/.test(command)) return false;
  const plain = command.replace(HEREDOC, '$1').replace(/'[^']*'|"[^"]*"/g, q => q.replace(/[|;&<>\n]/g, ' ')).replace(REDIRECT, '');
  return plain.split(/&&|\|\||[;\n]/).map(step => step.split('|')[0])
    .some(first => isSearch(first) && !words(first, cwd, false).paths.some(w => fs.existsSync(path.resolve(cwd, w))));
}

function real(p) {
  let head = p;
  const tail = [];
  while (head !== path.dirname(head)) {
    try { return path.join(fs.realpathSync.native(head), ...tail); } catch { tail.unshift(path.basename(head)); head = path.dirname(head); }
  }
  return p;
}

function areas(p, search, roots, guarded, outside, inVault) {
  const k = key(p);
  if (guarded.some(g => under(k, g))) return [BOUNDARY];
  for (const { name, dir } of outside) if (under(k, dir)) return [name];
  const holds = dir => search && k !== '/' && under(dir, k);
  const state = key(PERSONAL_STATE);
  const held = outside.filter(({ dir }) => holds(dir)).map(({ name }) => name);
  if (holds(state) || roots.some(({ vault }) => holds(vault))) held.push(PERSONAL);
  for (const { vault, work } of roots) {
    if (under(k, work) && k !== work) {
      const name = k.slice(work.length + 1).split('/')[0];
      if (k === work + '/' + name && /\.[a-z0-9]+$/.test(name)) return [PERSONAL];
      return [...held, GLOB.test(name) ? EVERY_COMPARTMENT : name];
    }
    if (inVault && holds(work)) return [...held, PERSONAL, EVERY_COMPARTMENT];
    if (under(k, vault)) return [...held, PERSONAL];
  }
  return under(k, state) ? [PERSONAL] : held;
}

function touched(input, config, configPath) {
  const cwd = input.cwd || process.cwd();
  const tool = input.tool_name || '';
  const toolInput = input.tool_input || {};
  const texts = pathSources(toolInput).map(t => (tool === 'Bash' ? opened(t) : t));
  const search = SEARCH_TOOL.test(tool) || (tool === 'Bash' && isSearch(texts.join('\n')));
  const vault = path.resolve(config.vault);
  const roots = [vault, real(vault)].map(v => ({ vault: key(v), work: key(path.join(v, 'Machine', 'Work')) }));
  const outside = Object.entries(config.compartments || {})
    .filter(([, c]) => c && c.path)
    .flatMap(([name, c]) => [c.path, real(path.resolve(c.path))].map(d => ({ name: name.toLowerCase(), dir: key(path.resolve(d)) })));

  const inVault = Object.values(config.compartments || {}).some((c) => !c?.path);
  const guarded = [path.dirname(configPath), cacheDir()].flatMap(g => [key(g), key(real(g))]);
  const found = texts.map(t => words(t, cwd, tool !== 'Bash'));
  const targets = found.flatMap(f => f.dirs);
  const dirs = [cwd, ...targets];
  const named = found.flatMap(f => f.paths);
  const paths = [...targets];
  for (const w of named) {
    if (path.isAbsolute(w)) paths.push(w);
    else for (const d of dirs) paths.push(path.resolve(d, w));
  }
  const pathless = (tool === 'Grep' || tool === 'Glob') ? !toolInput.path : tool === 'Bash' && !named.length;
  const result = new Map();
  const add = (p, asSearch) => {
    for (const candidate of [p, real(p)]) for (const area of areas(candidate, asSearch, roots, guarded, outside, inVault)) if (!result.has(area)) result.set(area, p);
    const parts = p.split('/');
    const firstGlob = parts.findIndex(part => GLOB.test(part));
    if (firstGlob > 1) add(parts.slice(0, firstGlob).join('/'), true);
  };
  for (const p of paths) add(p, search);
  if (tool === 'Bash' || pathless) add(cwd, search && (pathless || texts.some(t => searchesCwd(t, cwd))));
  return result;
}

function cachedSignedInEmail(session, log) {
  const conf = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
  let recorded = '';
  try { recorded = (JSON.parse(fs.readFileSync(conf, 'utf8')).oauthAccount?.emailAddress || '').toLowerCase(); } catch {}
  const dir = cacheDir();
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
    if (status.loggedIn && status.authMethod === 'claude.ai') email = (status.email || '').toLowerCase();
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
  const has = list => (list || []).some(e => e.toLowerCase() === email);
  if (has(config.personal)) out.add(PERSONAL);
  for (const [name, c] of Object.entries(config.compartments || {})) if (has(Array.isArray(c) ? c : c?.accounts)) out.add(name.toLowerCase());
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
  const reached = touched(input, config, configPath);
  if (!reached.size) return;

  const log = {};
  const mine = roles(cachedSignedInEmail(input.session_id, log), config);
  const label = [...mine].join('+') || 'unknown';
  const denied = [...reached].filter(([area]) => !mine.has(area));
  const verdict = denied.length ? 'deny' : 'allow';
  const line = [new Date().toISOString(), input.session_id || 'none', label, verdict, [...reached.keys()].join(','), log.how].join(' ');
  try { fs.appendFileSync(path.join(path.dirname(configPath), 'vault-boundary.log'), line + '\n'); } catch {}
  if (!denied.length) return;
  const [area, where] = denied[0];
  const what = area === EVERY_COMPARTMENT ? 'every compartment (a search rooted above Machine/Work/)' : area === BOUNDARY ? "the vault boundary's own files" : area === PERSONAL ? 'the personal vault' : 'compartment ' + area;
  refuse(`this session's account (${label}) may not reach ${what}: ${where}. Work only inside your own area of the vault.`);
}

main();
