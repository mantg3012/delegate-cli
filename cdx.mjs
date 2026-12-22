#!/usr/bin/env node
// cdx: drive threads of the Codex desktop app from the shell. Sends with `codex queue` (the app runs the
// message in that thread, visible in its window); reads state read-only from ~/.codex/*.sqlite.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const HOME = process.env.CODEX_HOME || join(homedir(), '.codex');
const MODEL = process.env.CODEX_MODEL || 'gpt-6.2-sol', EFFORT = process.env.CODEX_EFFORT || 'medium';
const TERMINAL = ['completed', 'failed', 'interrupted'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const die = msg => { console.error('cdx: ' + msg); process.exit(1); };

// the app versions its DB files (state_5, thread_history_1, queue_1): open the newest of each
const db = base => {
  const f = readdirSync(HOME).filter(n => new RegExp(`^${base}_\\d+\\.sqlite$`).test(n))
    .sort((a, b) => +a.match(/\d+/)[0] - +b.match(/\d+/)[0]).pop();
  if (!f) die(`no ${base}_*.sqlite in ${HOME}; is the Codex app installed and opened once?`);
  return new DatabaseSync(join(HOME, f), { readOnly: true });
};
const state = db('state'), hist = db('thread_history'), queue = db('queue');

const thread = prefix => {
  const rows = state.prepare('SELECT * FROM threads WHERE id LIKE ? AND archived = 0').all(prefix + '%');
  if (rows.length !== 1) die(rows.length ? `id prefix "${prefix}" matches ${rows.length} threads; use more characters` : 'thread not found: ' + prefix);
  return rows[0];
};
const turns = id => hist.prepare('SELECT turn_id, status, final_agent_item_id FROM thread_turns WHERE thread_id = ? ORDER BY rollout_ordinal').all(id);
const queued = id => queue.prepare('SELECT count(*) n FROM queued_items WHERE thread_id = ?').get(id).n;
const items = (id, turn) => hist.prepare('SELECT item_id, item_type, item_json FROM thread_items WHERE thread_id = ? AND turn_id = ? ORDER BY rollout_ordinal').all(id, turn);
const text = it => { const j = JSON.parse(it.item_json); return j.text ?? (j.content || []).map(c => c.text || '').join('').trim(); };
function reply(id, t) {
  const all = items(id, t.turn_id).filter(i => i.item_type === 'agentMessage');
  return text(all.find(i => i.item_id === t.final_agent_item_id) || all.at(-1) || { item_json: '{"text":""}' });
}
const stateOf = id => { const t = turns(id).at(-1); return t?.status === 'inProgress' ? 'running' : queued(id) ? 'queued' : 'idle'; };
const age = s => { const m = Math.round((Date.now() / 1000 - s) / 60); return m < 60 ? m + 'm' : m < 2880 ? Math.round(m / 60) + 'h' : Math.round(m / 1440) + 'd'; };

// wait until the thread has more than `base` turns and the last one has ended
async function waitTurn(id, base, timeoutS) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutS * 1000) {
    const ts = turns(id), last = ts.at(-1);
    if (ts.length > base && TERMINAL.includes(last.status) && !queued(id)) return last;
    await sleep(1000);
  }
  die(`still running after ${timeoutS}s (a command may wait for approval in the Codex app); later: cdx wait ${id.slice(0, 8)}`);
}

async function send(id, msg) {
  const base = turns(id).length;
  try { execFileSync('codex', ['queue', '--thread', id, '--message', msg], { stdio: ['ignore', 'ignore', 'pipe'] }); }
  catch (e) { die('codex queue failed: ' + String(e.stderr || e.message).trim().split('\n').pop()); }
  // the app runs queued messages only for threads it has loaded; if nothing picks it up, open the thread
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    if (turns(id).length > base || !queued(id) || stateOf(id) === 'running') return base;
  }
  execFileSync('open', [`codex://threads/${id}`]);
  console.error('cdx: opened the thread in the Codex app to wake it');
  return base;
}

// a new thread keeps the model of its first turn: run a tiny first turn with the chosen model, then name it
async function create(cwd, model, effort, name) {
  const p = spawn('codex', ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '', done;
  const wait = {}, finished = new Promise(ok => (done = ok));
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.id != null && wait[m.id]) wait[m.id](m);
      else if (m.method === 'turn/completed') done(m.params);
    }
  });
  let n = 0;
  const call = (method, params) => new Promise((ok, bad) => {
    const id = n++; wait[id] = m => m.error ? bad(new Error(`${method}: ${m.error.message}`)) : ok(m.result);
    p.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
  try {
    await call('initialize', { clientInfo: { name: 'cdx', version: '1' } });
    p.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const { thread: t } = await call('thread/start', { cwd, model, config: { model_reasoning_effort: effort } });
    await call('turn/start', { threadId: t.id, model, effort, input: [{ type: 'text', text: 'Reply with the single word: ready', text_elements: [] }] });
    const r = await Promise.race([finished, new Promise(ok => setTimeout(ok, 120000, null).unref())]);
    if (!r) throw new Error('first turn did not finish within 120s');
    await call('thread/name/set', { threadId: t.id, name });
    return t.id;
  } catch (e) { die('could not create the thread: ' + e.message); }
  finally { p.kill(); }
}

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-wait') o.noWait = true;
    else if (a === '--all') o.all = true;
    else if (a.startsWith('--')) o[a.slice(2)] = argv[++i];
    else if (a === '-n') o.n = argv[++i];
    else o._.push(a);
  }
  return o;
}

const HELP = `cdx — drive Codex desktop app threads (send with codex queue, read ~/.codex)
  cdx new [--model ${MODEL}] [--effort ${EFFORT}] [--name "<title>"] ["<prompt>"] [--no-wait] [--timeout 600]
                                 new thread in this folder, shown in the app; prints its id, then sends the prompt.
                                 Runs one tiny first turn ("ready") so the thread keeps the model and effort.
                                 Defaults: CODEX_MODEL / CODEX_EFFORT env, else ${MODEL} ${EFFORT}
  cdx send <id> "<prompt>" [--no-wait] [--timeout 600]
                                 queue a prompt into the thread (opens it in the app if the app has not loaded it),
                                 wait for the turn to end and print the reply. A running thread takes it after its turn
  cdx wait <id> [--timeout 600]  wait until the thread is idle, print the last reply
  cdx last <id> [-n 1]           print the last n turns
  cdx status <id>                state (idle|queued|running), turns, model, folder, title
  cdx list [-n 10] [--all]         newest app threads of this folder (--all: every folder)
  cdx open <id>                  show the thread in the app
Ids: any unique prefix (8 chars as in cdx list). Approvals: answer them in the Codex app; cdx cannot.
Errors print "cdx: <reason>" and exit 1.`;

const o = parse(process.argv.slice(2)), [cmd, arg] = o._, timeout = +(o.timeout || 600);
const printTurn = (id, t) => console.log(t.status === 'completed' ? reply(id, t) : `[turn ${t.status}] ${reply(id, t)}`.trim());

if (!cmd || cmd === 'help' || o.help) { console.log(HELP); process.exit(0); }
if (cmd === 'new') {
  const model = o.model || MODEL, effort = o.effort || EFFORT, prompt = o._[1];
  let models = [];
  try { models = JSON.parse(readFileSync(join(HOME, 'models_cache.json'), 'utf8')).models.map(m => m.slug); } catch {}
  if (models.length && !models.includes(model)) die(`unknown model ${model}; known: ${models.join(', ')}`);
  const id = await create(realpathSync(process.cwd()), model, effort, o.name || (prompt || 'cdx').slice(0, 60));
  console.log(`thread ${id}`);
  if (!prompt) process.exit(0);
  const base = await send(id, prompt);
  if (o.noWait) process.exit(0);
  printTurn(id, await waitTurn(id, base, timeout));
} else if (cmd === 'list') {
  const cwd = realpathSync(process.cwd());
  const rows = state.prepare(`SELECT id, cwd, COALESCE(name, title) title, updated_at FROM threads WHERE archived = 0 AND source = 'vscode'
    ${o.all ? '' : 'AND (cwd = ? OR cwd LIKE ?)'} ORDER BY updated_at DESC LIMIT ?`)
    .all(...(o.all ? [] : [cwd, cwd + '/%']), +(o.n || 10));
  console.log(rows.map(r => `${r.id.slice(0, 8)}\t${age(r.updated_at)}\t${stateOf(r.id)}\t${r.title.replace(/\s+/g, ' ').slice(0, 70)}${o.all ? '\t' + r.cwd : ''}`).join('\n') || '(no app threads for this folder; cdx list --all)');
} else {
  if (!arg) die(`${cmd} needs a thread id (see cdx list)`);
  const t = thread(arg), id = t.id;
  if (cmd === 'send') {
    if (!o._[2]) die('send needs a prompt');
    const base = await send(id, o._[2]);
    if (!o.noWait) printTurn(id, await waitTurn(id, base, timeout));
  } else if (cmd === 'wait') {
    const n = turns(id).length; // a queued message not yet started adds one more turn
    printTurn(id, await waitTurn(id, stateOf(id) === 'queued' ? n : n - 1, timeout));
  } else if (cmd === 'last') {
    for (const tn of turns(id).slice(-(+o.n || 1))) {
      const u = items(id, tn.turn_id).find(i => i.item_type === 'userMessage');
      console.log(`## user\n${u ? text(u) : ''}\n## codex${tn.status === 'completed' ? '' : ` [${tn.status}]`}\n${reply(id, tn)}`);
    }
  } else if (cmd === 'status') {
    console.log(`${stateOf(id)}\tturns ${turns(id).length}\t${t.model} ${t.reasoning_effort || ''}\t${t.cwd}\t${(t.name || t.title).replace(/\s+/g, ' ').slice(0, 70)}`);
  } else if (cmd === 'open') execFileSync('open', [`codex://threads/${id}`]);
  else die(`unknown command ${cmd}; cdx help`);
}
