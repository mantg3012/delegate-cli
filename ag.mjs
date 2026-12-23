#!/usr/bin/env node
// ag: drive the Antigravity desktop app over CDP. Needs the app started with `ag start`
// (= open -a Antigravity --args --remote-debugging-port=9222 --remote-debugging-address=127.0.0.1).
import { writeFileSync, readdirSync, readFileSync, realpathSync, existsSync, statSync, mkdirSync, rmdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PORT = process.env.AG_PORT || 9222;
// AG_PANE=pane-N scopes every command to one split pane of the window (see ag panes).
// "<window id>/pane-N" as ag panes prints it (pane-N alone means the AG_WINDOW / first window: every window has a pane-1).
const [, PANE_WIN = '', PANE = ''] = (process.env.AG_PANE || '').match(/^(?:([0-9A-F]{4,})\/)?(pane-\d+)$/i) || [];
if (process.env.AG_PANE && !PANE) { console.error(`ag: AG_PANE must look like 6439F9C3/pane-2 (see ag panes), got "${process.env.AG_PANE}"`); process.exit(1); }
if (PANE_WIN && process.env.AG_WINDOW && !PANE_WIN.toUpperCase().startsWith(process.env.AG_WINDOW.toUpperCase())) { console.error(`ag: AG_PANE ${process.env.AG_PANE} is in another window than AG_WINDOW=${process.env.AG_WINDOW}`); process.exit(1); }
const WINDOW = (PANE_WIN || process.env.AG_WINDOW || '').toUpperCase();
// more panes than this per window get too small to follow; open another window instead
const MAX_PANES = 4;
// All UI selectors in one place: fix here when Antigravity updates its UI.
const SEL = {
  input: '[aria-label="Message input"]',
  send: '[data-testid=send-button]',
  queued: '[data-queued-action=send-now]', // "Send now" on each prompt waiting in the queue above the input, oldest first
  stop: '[data-testid=input-cancel-button]', // present only while the agent runs
  newChat: '[data-testid=new-conversation-button]',
  convRow: '[data-testid=conversation-row-sidebar]',
  rowArchive: '[data-testid=conversation-archive-button]', // on each sidebar row; archived chats can be restored in the app
  rowBusy: '[data-testid=status-loading-spinner]',
  convView: '[data-testid=conversation-view]',
  user: '[data-testid=user-message]',
  agent: '[data-testid=agent-response]',
  userText: '[data-testid=user-message-content]',
  worked: '[data-testid=worked-for-collapsible]',
  idleStatus: '[data-testid=idle-status-text]', // "1 task running" / "Waiting for subagent" after a turn that left work going
  turnCards: '[data-testid=turn-cards-container]', // "2 files changed +74 -5 Review" footer
  mention: 'bdi.context-scope-mention', // inline file chips; their flex span adds newlines to innerText
  model: '[data-testid=model-selector-trigger]',
  project: '[data-testid=project-selector-trigger]', // new-chat page only; aria-label "Select project, current: <name>"
  menuProject: '[data-testid=project-selector-item]', // inside the project menu; data-project-name
  // inside the model menu (only while it is open)
  menuModel: '[data-testid=model-selector-item]', // model without effort levels; data-model-label
  menuEffort: '[data-testid=model-selector-effort-group]', // model with effort submenu; data-model-base
  menuOrch: '[data-testid=model-selector-orchestrator]', // Orchestrator (planner + executor); planner submenu on hover, click keeps the planner set in the app
  menuQuota: '[data-testid=quota-progress-circle]', // in the model menu's "View Usage" submenu, one per limit row
  // card the agent shows when it needs an answer (command approval, questions)
  ask: '[data-testid=interaction-takeover-card]',
  askTitle: '[data-testid=ask-question-header-text]',
  askTarget: '[data-testid=permission-target-editor]', // the command being approved
  askWritein: '[data-testid=ask-question-writein]',
  askSubmit: '[data-testid=interaction-continue-button]',
  askSkip: '[data-testid=interaction-skip-button]',
  // split panes: each conversation pane has a title bar with "Project: x" / "Conversation: y" crumbs
  paneEl: '[data-pane-id][data-tiling-pane]',
  crumb: '[data-testid=breadcrumb-segment]',
  paneCascade: '[data-quotable-pane-cascade-id]',
  paneClose: '[data-testid=close-pane-button]', // × in a split pane's title bar
  paneMore: '[data-testid=titlebar-more-actions]', // ⋯ menu in a conversation pane's title bar
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const die = msg => { console.error('ag: ' + msg); process.exit(1); };

// Antigravity keeps one JSON per project, listing its folders.
const PROJECTS_DIR = join(homedir(), '.gemini/config/projects');
const real = p => { try { return realpathSync(p); } catch { return p; } };
function projects() {
  let files; try { files = readdirSync(PROJECTS_DIR).filter(f => f.endsWith('.json')); } catch { return []; }
  return files.flatMap(f => {
    try {
      const p = JSON.parse(readFileSync(join(PROJECTS_DIR, f), 'utf8'));
      const dirs = (p.projectResources?.resources || []).map(r => r.folderUri || r.gitFolder?.folderUri)
        .filter(u => u?.startsWith('file:')).map(u => real(fileURLToPath(u)));
      return p.name ? [{ name: p.name, dirs }] : [];
    } catch { return []; }
  });
}
// the project whose folder is dir or its closest ancestor
function projectFor(dir) {
  const d = real(resolve(dir)); let best, len = -1;
  for (const p of projects()) for (const f of p.dirs)
    if ((d === f || d.startsWith(f.endsWith(sep) ? f : f + sep)) && f.length > len) { best = p; len = f.length; }
  return best;
}
const projectList = () => projects().map(p => `${p.name}\t${p.dirs.join(', ') || '-'}`).join('\n');
const git = (dir, ...a) => { try { return execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
// Create a project for dir (its git root if any) the way the app's New Project dialog does;
// the app picks up new files in PROJECTS_DIR live. The dialog itself needs a native folder picker.
function createProject(dir) {
  const d = real(resolve(dir));
  if (!existsSync(d) || !statSync(d).isDirectory()) return null;
  const top = git(d, 'rev-parse', '--show-toplevel'), root = top || d;
  if (root === homedir() || root === sep) die(`refusing to make ${root} an Antigravity project; cd into a repo or pass --project`);
  const taken = new Set(projects().map(p => p.name.toLowerCase()));
  let name = basename(root);
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${basename(root)}-${i}`;
  const branch = git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '') || git(root, 'branch', '--show-current') || 'main';
  const uri = pathToFileURL(root).href;
  const id = randomUUID();
  mkdirSync(PROJECTS_DIR, { recursive: true });
  writeFileSync(join(PROJECTS_DIR, id + '.json'), JSON.stringify({
    id, name,
    projectResources: { resources: [top ? { gitFolder: { folderUri: uri, defaultBranch: branch } } : { folderUri: uri }] },
    permissionGrants: { v2Migrated: true }, settings: {}, isWorkspaceOnly: false,
  }, null, 2), { flag: 'wx' });
  console.error(`ag: created Antigravity project "${name}" for ${root}`);
  return { name, dirs: [root] };
}
// --project <name|path> | keep; default: the project of the current directory (created if missing). null = do not switch.
function targetProject(v) {
  if (v === 'keep') return null;
  const p = v ? projects().find(x => x.name.toLowerCase() === v.toLowerCase()) || projectFor(v) || createProject(v) : projectFor(process.cwd()) || createProject(process.cwd());
  if (!p) die(`no Antigravity project named or containing "${v}". Pass --project <name|existing dir> | keep.\nProjects:\n${projectList()}`);
  return p;
}

async function connect(pick = x => x.type === 'page' && /^https?:\/\/127\.0\.0\.1:/.test(x.url) && x.id.startsWith(WINDOW)) {
  let list;
  try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); }
  catch { die(`no CDP on 127.0.0.1:${PORT}. Run: ag quit && ag start`); }
  const t = list.find(pick);
  if (!t) die('Antigravity main window not found' + (WINDOW ? ` (window ${WINDOW})` : ''));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('CDP websocket failed')); });
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); pend.get(m.id)?.(m); pend.delete(m.id); };
  const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  // Run fn(S, ...args) inside the page; fn must be self-contained. S holds SEL plus S.one/S.all,
  // which query inside AG_PANE's pane (else the whole window); menus and the sidebar stay on document.
  const scoped = pane => `(S => { const R = S.pane ? document.querySelector(\`\${S.paneEl}[data-pane-id="\${S.pane}"]\`) || (S.pane === 'pane-1' && !document.querySelector(S.paneEl) ? document : null) : document;
    const gone = () => { throw new Error('pane ' + S.pane + ' not found in this window (see ag panes)'); };
    S.one = s => R ? R.querySelector(s) : gone(); S.all = s => R ? R.querySelectorAll(s) : gone(); return S; })(${JSON.stringify({ ...SEL, pane })})`;
  const runIn = pane => async (fn, ...args) => {
    const m = await send('Runtime.evaluate', { expression: `(${fn})(${scoped(pane)},...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (m.error) throw new Error(m.error.message);
    if (m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text);
    return m.result.result.value;
  };
  return { id: t.id, send, run: runIn(PANE), runIn, close: () => ws.close() };
}

// Page-side helpers: serialized into the page, so they must be self-contained.
const pState = S => {
  const card = S.one(S.ask);
  // options are radios; the last one may be a write-in ("No" + free text)
  const ask = card && {
    question: card.querySelector(S.askTitle)?.innerText.trim(),
    command: card.querySelector(S.askTarget)?.value || undefined,
    options: [...card.querySelectorAll('input[type=radio]')].map((r, i) =>
      `${i + 1}. ${r.closest('label')?.innerText.replace(/^\s*\d+\s*/, '').trim() || 'No'}${r.value === '__write_in__' ? ' [+ text]' : ''}`),
  };
  return {
    state: card ? 'waiting-input' : S.one(S.stop) ? 'running' : 'idle',
    // a split window's title is just "Antigravity": read the pane's crumbs instead, as "<chat> - <project>"
    ...(S.pane ? (() => {
      const crumb = k => [...S.all(S.crumb)].map(b => b.getAttribute('aria-label') || '').find(l => l.startsWith(k + ': '))?.slice(k.length + 2);
      const id = S.one(S.paneCascade)?.dataset.quotablePaneCascadeId;
      // an unsplit window keeps its crumbs in the window title bar, outside the pane
      const solo = document.querySelectorAll(S.paneEl).length === 1;
      return { conversation: crumb('Conversation') ? `${crumb('Conversation')} - ${crumb('Project') || 'Outside of Project'}` : solo ? document.title.replace(/ - Antigravity$/, '') : 'Antigravity', url: id ? '/c/' + id : '/' };
    })() : { conversation: document.title.replace(/ - Antigravity$/, ''), url: location.pathname }),
    model: S.one(S.model)?.innerText.trim(),
    project: S.one(S.project)?.innerText.trim(),
    bg: S.one(S.idleStatus)?.innerText.trim(),
    queued: S.all(S.queued).length || undefined,
    ...(ask && { ask }),
  };
};
const pTurns = (S, n) => {
  const view = S.one(S.convView);
  if (!view) return [];
  return [...view.querySelectorAll(`${S.user},${S.agent}`)].slice(-n).map(el => {
    if (el.matches(S.user)) return { role: 'user', text: (el.querySelector(S.userText) || el).innerText.trim() };
    // drop the "Agent said" header and the "Worked for Ns" collapsible
    let text = el.innerText.replace(/^\s*Agent said\s*/, '');
    const worked = el.querySelector(S.worked)?.innerText.trim();
    if (worked) text = text.replace(worked, '');
    const cards = el.querySelector(S.turnCards)?.innerText.trim();
    if (cards) text = text.replace(cards, `[${cards.replace(/\s*\n\s*/g, ' ').replace(/ Review$/, '')}]`);
    // a chip inside a sentence renders as " \nname\n "; join it back into the line
    for (const m of new Set([...el.querySelectorAll(S.mention)].map(e => e.innerText.trim()).filter(Boolean)))
      text = text.split(` \n${m}`).join(` ${m}`).split(`${m}\n `).join(`${m} `);
    return { role: 'agent', text: text.trim() };
  });
};

// Commands the agent runs (foreground or background) are children of language_server, next to the
// MCP servers and the Helper, which are skipped. Shared by every window/conversation of the app.
function agentTasks() {
  const lines = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').filter(Boolean); } catch { return []; } };
  const out = [];
  for (const ls of lines('pgrep', ['-f', 'Antigravity.app/Contents/Resources/bin/language_server']))
    for (const pid of lines('pgrep', ['-P', ls])) {
      const [line] = lines('ps', ['-o', 'etime=,command=', '-p', pid]);
      if (!line || /mcp|Antigravity Helper/i.test(line)) continue;
      const [etime, exe] = line.trim().split(/\s+/);
      out.push(`${basename(exe)} ${etime}`); // name and age only: arguments can hold secrets
    }
  return out;
}

// idle while an agent command still runs means the agent ended its turn on a background task;
// Antigravity wakes it when the task exits, so that is not "done" yet.
// idle-bg: the turn ended but this conversation still has a background command or subagent going (its own
// status line says so); agentTasks() are app-wide and only listed for information.
async function fullState(c) {
  const { bg, ...s } = await c.run(pState);
  if (s.state !== 'idle' || !/running|waiting/i.test(bg || '')) return s;
  const tasks = agentTasks();
  return { ...s, state: 'idle-bg', bg, ...(tasks.length && { tasks }) };
}

async function waitIdle(c, timeoutS, bg = true, over = async () => false) {
  const t0 = Date.now(), GRACE = 90000, SETTLE = 6000;
  let bgEnd = 0, idleAt = 0;
  // the stop button can appear a beat after send; give it 5s to show up
  while (Date.now() - t0 < 5000 && (await c.run(pState)).state === 'idle') await sleep(250);
  while (Date.now() - t0 < timeoutS * 1000) {
    const s = bg ? await fullState(c) : await c.run(pState);
    if (s.state !== 'idle') idleAt = 0;
    if (s.state === 'running') { if (await over()) return { ...s, over: true }; bgEnd = 0; await sleep(500); continue; }
    if (s.state === 'idle-bg') { bgEnd = Date.now(); await sleep(2000); continue; }
    // after a background task exits, give the agent time to wake up before calling it idle
    if (s.state === 'idle' && bgEnd && Date.now() - bgEnd < GRACE) { await sleep(1000); continue; }
    // a steered or queued prompt leaves the chat idle for a moment between two turns
    if (s.state === 'idle') {
      idleAt ||= Date.now();
      if (s.queued || Date.now() - idleAt < SETTLE) { await sleep(500); continue; }
    }
    return s;
  }
  return { ...(await fullState(c)), timeout: true };
}

const key = async (c, k) => { for (const type of ['keyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Enter: 13, Escape: 27 }[k], ...(type === 'keyDown' && k === 'Enter' && { text: '\r' }) }); };

// The focused input, open menus and keys are shared by all panes of a window, so commands that type,
// open a menu or need a focused pane hold this lock; reading and waiting do not.
async function lockWindow(id) {
  const dir = join(tmpdir(), `ag-${id.slice(0, 8)}.lock`), t0 = Date.now();
  for (;;) {
    try { mkdirSync(dir); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // a holder that crashed leaves the lock behind; no command holds it this long
      try { if (Date.now() - statSync(dir).mtimeMs > 60000) rmdirSync(dir); } catch {}
      if (Date.now() - t0 > 120000) die(`window busy: another ag has held ${dir} for 2 min`);
      await sleep(200);
    }
  }
  let held = true;
  const free = () => { if (held) { held = false; try { rmdirSync(dir); } catch {} } };
  process.on('exit', free);
  return free;
}

// Real click into a pane's input so the app treats that pane as focused (new chat, open, split act on it).
async function focusPane(c, pane = PANE) {
  if (!pane) return;
  const p = await c.run((S, pane) => {
    const r = document.querySelector(`${S.paneEl}[data-pane-id="${pane}"] ${S.input}`)?.getBoundingClientRect();
    return r && { x: r.x + 10, y: r.y + r.height / 2 };
  }, pane);
  if (!p) die(`pane ${pane} not found in this window (see ag panes)`);
  for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  await sleep(200);
}

// The sidebar (new chat, opening a chat) navigates the whole window and drops its split layout.
async function noSplit(c, what) {
  const n = await c.run(S => document.querySelectorAll(S.paneEl).length);
  if (n > 1) die(`${what} would replace this window's ${n}-pane split; set AG_PANE=<id> (see ag panes)`);
}

// Click an item of the pane title bar's ⋯ menu (Rename, Pin, …, Split ▸ Split Right / Split Down / Replace with New).
// The menu exists only on a pane that shows a conversation; Split's items show once Split is hovered.
async function paneMenu(c, label) {
  const btn = await c.run(S => { const r = S.one(S.paneMore)?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  if (!btn) die(`pane ${PANE} has no title bar menu (it shows no conversation)`);
  for (const type of ['mousePressed', 'mouseReleased']) await c.send('Input.dispatchMouseEvent', { type, x: btn.x, y: btn.y, button: 'left', clickCount: 1 });
  await sleep(600);
  const items = () => c.run(() => [...document.querySelectorAll('[role=menuitem]')].map(e => e.innerText.trim().split('\n')[0]));
  if (!(await items()).some(t => t.startsWith(label))) {
    const p = await c.run(() => { const r = [...document.querySelectorAll('[role=menuitem]')].find(e => e.innerText.trim() === 'Split')?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    if (p) { for (const dx of [0, 5, 10]) await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + dx, y: p.y }); await sleep(500); }
  }
  const ok = await c.run((S, label) => { const e = [...document.querySelectorAll('[role=menuitem]')].find(e => e.innerText.trim().startsWith(label)); e?.click(); return !!e; }, label);
  if (!ok) { await key(c, 'Escape'); await key(c, 'Escape'); die(`no "${label}" in pane ${PANE}'s menu (UI changed? run ag doctor)`); }
}

// Full id of a chat from a unique prefix of a sidebar row (ag list prints 8 chars), or a full id as is.
async function chatId(c, id) {
  if (!id) die('needs a conversation id (see ag list)');
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return id.toLowerCase();
  const ids = await c.run((S, id) => [...document.querySelectorAll(`${S.convRow}[data-cascade-id^="${CSS.escape(id)}"]`)].map(r => r.dataset.cascadeId), id);
  if (ids.length !== 1) die(ids.length ? `id prefix "${id}" matches ${ids.length} conversations; use more characters` : `conversation not in the sidebar: ${id}; pass its full id`);
  return ids[0];
}

// The pane of this window that shows chat id, if any.
const paneOf = (c, id) => c.run((S, id) => [...document.querySelectorAll(S.paneEl)].find(p => p.querySelector(S.paneCascade)?.dataset.quotablePaneCascadeId === id)?.dataset.paneId, id);

// The window URL lists one chat per pane in layout order (/c/<id>+_new+<id>). Swapping one entry and replaying the
// URL the way Back does loads that chat into that pane; the layout and every pane id stay. Closing a pane or window
// never stops its agent, so this also brings a running chat back.
async function setPaneChat(c, pane, id) {
  const r = await c.run((S, pane, id) => {
    const panes = [...document.querySelectorAll(S.paneEl)].map(p => p.dataset.paneId);
    let segs;
    if (!panes.length) { if (pane !== 'pane-1') return 'the window has no panes'; segs = [id]; }
    else {
      segs = decodeURIComponent(location.pathname).replace(/^\/c\//, '').split('+');
      if (segs.length !== panes.length) return `its URL lists ${segs.length} chats for ${panes.length} panes`;
      if (!panes.includes(pane)) return 'no such pane';
      segs[panes.indexOf(pane)] = id;
    }
    history.pushState(history.state, '', '/c/' + segs.join('%2B'));
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    return 'ok';
  }, pane, id);
  if (r !== 'ok') die(`could not load the chat into ${pane}: ${r}`);
  for (let i = 0; (await paneOf(c, id)) !== pane; i++) { if (i === 20) die(`chat ${id.slice(0, 8)} did not show up in ${pane}`); await sleep(250); }
}

// Pick a project on the new-chat page (the only place the selector exists).
async function selectProject(c, name) {
  const cur = () => c.run(S => S.one(S.project)?.getAttribute('aria-label')?.replace(/^.*current: /, '') ?? null);
  const now = await cur();
  if (now === null) die('project selector not found; it only exists on the new-chat page (ag new)');
  if (now === name) return;
  const pick = () => c.run((S, name) => { const i = document.querySelector(`${S.menuProject}[data-project-name="${CSS.escape(name)}"]`); i?.click(); return !!i; }, name);
  await c.run(S => S.one(S.project).click()); await sleep(800);
  let ok = await pick();
  // a project ag just created can take a moment to reach the menu
  if (!ok) { await key(c, 'Escape'); await sleep(1500); await c.run(S => S.one(S.project).click()); await sleep(800); ok = await pick(); }
  if (!ok) { await key(c, 'Escape'); die(`project "${name}" is not in the app's project menu`); }
  await sleep(500);
  if ((await cur()) !== name) die(`could not switch project to "${name}"`);
}

// Account quota from the model menu's "View Usage" submenu: one line per model family.
async function quota(c) {
  // a click on the trigger toggles: only open the menu if it is not open already
  if (await c.run(S => { if (document.querySelector('[role=menu]')) return false; S.one(S.model).click(); return true; })) await sleep(700);
  const opened = await c.run(() => { const v = [...document.querySelectorAll('[role=menuitem]')].find(e => e.innerText.trim() === 'View Usage'); v?.click(); return !!v; });
  if (!opened) { await key(c, 'Escape'); die('no "View Usage" in the model menu (UI changed? run ag doctor)'); }
  await sleep(1000);
  // each group: label "Gemini Models", rows "<limit name>" + "<N% left>"
  const lines = await c.run(S => [...document.querySelectorAll('[role=group]')].filter(g => g.querySelector(S.menuQuota)).map(g => {
    const name = g.querySelector('[role=presentation]')?.innerText.trim();
    const rows = [...g.children].filter(r => r.querySelector(S.menuQuota)).map(r => r.innerText.trim().split('\n').map(x => x.trim()).filter(Boolean).join(' '));
    return `${name}: ${rows.join(', ')}`;
  }));
  await key(c, 'Escape'); await key(c, 'Escape');
  if (!lines.length) die('Usage panel opened but no limits found (UI changed?)');
  console.log(lines.join('\n'));
}

async function selectModel(c, words) {
  words = [...words];
  const effort = words.length > 1 && /^(low|medium|high|extra)$/i.test(words.at(-1)) ? words.pop().toLowerCase() : '';
  const q = words.join(' ').toLowerCase();
  await c.run(S => S.one(S.model).click()); await sleep(700);
  const models = await c.run(S => [
    ...[...document.querySelectorAll(S.menuEffort)].map(g => ({ name: g.dataset.modelBase, effort: true })),
    ...[...document.querySelectorAll(`${S.menuModel},${S.menuOrch}`)].map(m => ({ name: m.dataset.modelLabel, off: m.getAttribute('aria-disabled') === 'true' })),
  ]);
  const m = q && (models.find(x => x.name.toLowerCase() === q) || models.find(x => x.name.toLowerCase().includes(q)));
  if (!m) {
    await key(c, 'Escape');
    const lines = models.map(x => x.name + (x.effort ? ' (+effort)' : '') + (x.off ? ' (unavailable)' : ''));
    if (q) die(`no model matching "${q}". Models:\n${lines.join('\n')}`);
    console.log(lines.join('\n')); return null;
  }
  if (m.off) { await key(c, 'Escape'); die(m.name + ' is unavailable'); }
  if (m.effort) {
    if (!effort) { await key(c, 'Escape'); die(`${m.name} needs an effort: low|medium|high|extra`); }
    // the effort submenu opens on real pointer hover, not on click()
    const p = await c.run((S, name) => { const r = [...document.querySelectorAll('[role=menuitem]')].find(e => e.innerText.split('\n')[0] === name).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, m.name);
    for (const dx of [0, 5, 10]) await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + dx, y: p.y });
    await sleep(500);
    const ok = await c.run((S, effort) => { const b = [...[...document.querySelectorAll('[role=menu]')].pop().querySelectorAll('[role=menuitemradio]')].find(e => e.innerText.trim().toLowerCase() === effort); b?.click(); return !!b; }, effort);
    if (!ok) { await key(c, 'Escape'); die(`effort "${effort}" not offered for ${m.name}`); }
  } else await c.run((S, name) => [...document.querySelectorAll(`${S.menuModel},${S.menuOrch}`)].find(e => e.dataset.modelLabel === name).click(), m.name);
  await sleep(500);
  return c.run(S => S.one(S.model).innerText.trim());
}


// Neon High costs about twice Helium, so it needs a chat where a cheaper model already failed.
const isTopTier = name => /neon/i.test(name) && /\b(extra|high)\b/i.test(name);
async function checkTier(c, name) {
  if (!isTopTier(name)) return;
  if (!o['after-fail']) die(`"${name}" needs --after-fail <chat id>: the chat where a cheaper model failed at this task. Start with "gemini neon medium" or "${DEFAULT_MODEL}"`);
  const known = await c.run((S, id) => [...document.querySelectorAll(S.convRow)].filter(r => r.dataset.cascadeId.startsWith(id)).length, o['after-fail'].toLowerCase());
  if (known !== 1) die(`--after-fail ${o['after-fail']}: ${known || 'no'} chats in the sidebar match (see ag list)`);
}

// New chats get a known model, never whatever the new-chat page last had (it may be a costly one).
// the picker labels are "Gemini Helium", "Gemini Neon" (no "4" since 2026-12); names match by substring
const DEFAULT_MODEL = 'helium high';
async function newChat(c) {
  if (!PANE) await noSplit(c, 'ag new');
  if (o.model !== 'keep') await checkTier(c, o.model || DEFAULT_MODEL);
  const p = targetProject(o.project);
  // a fresh pane from ag panes --new is already a new chat
  if (!(await c.run(S => !!S.one(S.project)))) {
    if (PANE) await paneMenu(c, 'Replace with New');
    else await c.run(S => document.querySelector(S.newChat).click());
    await sleep(800);
  }
  if (p) await selectProject(c, p.name);
  if (o.model === 'keep') await checkTier(c, await c.run(S => S.one(S.model)?.innerText.trim() || ''));
  const m = o.model === 'keep' ? null : await selectModel(c, (o.model || DEFAULT_MODEL).split(/\s+/));
  return `project: ${p?.name ?? 'unchanged'}, model: ${m ?? 'unchanged'}`;
}

// ag wait --approve <file>: one regex per line, each matched against the whole command. Shell operators never pass,
// so a loose pattern cannot let a second command through.
const readPatterns = f => readFileSync(f, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => new RegExp(`^(?:${l})$`));
const approvable = (cmd, patterns) => !!cmd && !/[;&|<>`$\\\n\r]/.test(cmd) && patterns.some(p => p.test(cmd));
async function approveOnce(c, command) {
  const free = await lockWindow(c.id);
  try {
    // checked again inside the page: the card may have changed since it was read
    const r = await c.run((S, command) => {
      const card = S.one(S.ask), radio = card?.querySelector('input[type=radio]');
      if (!radio || card.querySelector(S.askTarget)?.value.trim() !== command) return 'the question changed';
      const label = radio.closest('label')?.innerText || '';
      if (!/this time|once/i.test(label) || /always/i.test(label)) return `option 1 is not "once": ${label.trim()}`;
      radio.click(); return 'ok';
    }, command);
    if (r !== 'ok') return r;
    await sleep(200);
    await c.run((S, command) => { const card = S.one(S.ask); if (card?.querySelector(S.askTarget)?.value.trim() === command) card.querySelector(S.askSubmit)?.click(); }, command);
    for (let i = 0; i < 20; i++) { await sleep(250); if ((await c.run(S => S.one(S.ask)?.querySelector(S.askTarget)?.value.trim())) !== command) return 'ok'; }
    return 'the card stayed open';
  } finally { free(); }
}

// One pass over every open pane: answers "once" for each command the file allows and leaves every other question alone.
async function approveAll(file) {
  let patterns; try { patterns = readPatterns(file); } catch (e) { die(`cannot use ${file}: ${e.message}`); }
  for (const w of await appWindows()) {
    const c = await connect(x => x.id === w.id);
    try {
      const ids = await c.run(S => [...document.querySelectorAll(S.paneEl)].map(p => p.dataset.paneId));
      for (const id of ids.length ? ids : ['']) {
        const pane = { id: c.id, send: c.send, run: c.runIn(id) }, s = await pane.run(pState), command = s.ask?.command?.trim();
        if (!approvable(command, patterns)) continue;
        console.log(JSON.stringify({ at: `${w.id.slice(0, 8)}/${id || 'pane-1'}`, conversation: s.conversation, command, result: await approveOnce(pane, command) }));
      }
    } finally { c.close(); }
  }
}

// Every open pane of every window, with the folder its project works in. A lane is a linked git worktree.
async function lanes() {
  const out = [], all = projects();
  for (const w of await appWindows()) {
    const c = await connect(x => x.id === w.id);
    try {
      const ids = await c.run(S => [...document.querySelectorAll(S.paneEl)].map(p => p.dataset.paneId));
      for (const id of ids.length ? ids : ['']) {
        const s = await fullState({ run: c.runIn(id) });
        const dir = all.filter(p => s.conversation.endsWith(' - ' + p.name)).sort((a, b) => b.name.length - a.name.length)[0]?.dirs[0];
        const [own, common] = dir ? git(dir, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir').split('\n') : [];
        out.push({ ...s, at: `${w.id.slice(0, 8)}/${id || 'pane-1'}`, dir, repo: common, lane: !!own && own !== common });
      }
    } finally { c.close(); }
  }
  return out;
}
const ago = ms => ms < 5400000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 3600000)} h`;
function lastTest(dir) {
  const root = join(dir, '.ai/artifacts');
  let runs; try { runs = readdirSync(root).map(d => join(root, d, 'devlock-result.txt')).filter(existsSync); } catch { return; }
  const newest = runs.map(f => [statSync(f).mtimeMs, f]).sort((a, b) => b[0] - a[0])[0];
  return newest && `${readFileSync(newest[1], 'utf8').split('\n')[0]} (${ago(Date.now() - newest[0])} ago)`;
}
async function printLanes() {
  let queue = ''; try { queue = execFileSync('devlock', ['status'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  for (const l of await lanes()) {
    const name = l.dir ? basename(l.dir) : 'no project', title = l.conversation.split(' - ')[0].slice(0, 60);
    const changed = l.dir ? git(l.dir, 'status', '--short').split('\n').filter(Boolean).length : 0;
    console.log([`${l.at}`, l.state, name, title, l.model, `${changed} files changed`, l.queued && `${l.queued} unread`].filter(Boolean).join(' · '));
    if (l.ask) console.log(`  asks: ${(l.ask.command || l.ask.question || '').slice(0, 200)}`);
    for (const q of queue.split('\n').filter(q => q.includes(`[${name}]`))) console.log(`  ${q.trim()}`);
    const t = l.dir && lastTest(l.dir); if (t) console.log(`  last: ${t}`);
  }
}
// Reaches the working lanes of the repository in the current folder, never a chat of another project or the main checkout.
async function steerAll(text) {
  if (!text) die('steer --all needs a prompt');
  const repo = git(process.cwd(), 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!repo) die('steer --all must run inside the repository whose lanes it reaches');
  const mine = (await lanes()).filter(l => l.lane && l.repo === repo);
  if (!mine.length) die('no open lane of this repository (see ag lanes)');
  let failed = 0;
  for (const l of mine) {
    const name = `${l.at} ${basename(l.dir)}`;
    if (l.state !== 'running' && l.state !== 'idle-bg') { console.log(`skipped ${name}: ${l.state}`); continue; }
    try {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), 'steer', '--project', l.dir, '--', text], { cwd: l.dir, env: { ...process.env, AG_WINDOW: '', AG_PANE: l.at }, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
      console.log(`sent ${name}`);
    } catch (e) { failed++; console.log(`FAILED ${name}: ${(e.stderr || e.message).trim()}`); }
  }
  process.exit(failed ? 1 : 0);
}

const askText = s => s.ask ? `\n${s.ask.question}${s.ask.command ? `\n$ ${s.ask.command}` : ''}\n${s.ask.options.join('\n')}\n(reply with: ag answer <n>)` : '';

function printTurns(turns, maxChars) {
  for (const t of turns) {
    const txt = t.text.length > maxChars ? t.text.slice(0, maxChars) + `\n…[+${t.text.length - maxChars} chars; all: ag last -n 1 --max-chars ${t.text.length}]` : t.text;
    console.log(`## ${t.role}\n${txt}\n`);
  }
}

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { o._.push(...argv.slice(i + 1)); break; }
    if (['--new', '--no-wait', '--json', '--queue', '--no-bg', '--close', '--all'].includes(a)) o[a.slice(2)] = true;
    else if (a.startsWith('--') || a === '-n') o[a.replace(/^-+/, '')] = argv[++i];
    else o._.push(a);
  }
  return o;
}

const HELP = `ag — control the Antigravity desktop app (CDP on 127.0.0.1:${PORT})
  ag status                      state (idle|idle-bg|running|waiting-input), conversation, model, pending question;
                                 idle-bg = turn ended but this chat still has a background command or subagent going
                                 (bg = its status line, e.g. "1 task running"); tasks = agent commands of the whole app
  ag ask "<prompt>" [--new [--model "<name> <effort>"|keep]] [--no-wait] [--queue] [--timeout 600] [--max-chars 4000] [--project <name|path|keep>]
                                 a leading "/command" (e.g. "/compact <next task>") is picked from the app's command menu
                                 send a prompt; by default waits and prints the agent's reply.
                                 --new picks the Antigravity project that contains the current directory
                                 (or --project) and sets --model (default: helium high; keep = leave as is);
                                 without --new it refuses if the open chat is another project's
  ag project [<name|path>]       list projects (folder, [cwd], [selected]) / select one on the new-chat page
                                 --queue also sends while the agent works: the prompt waits in the app's queue until then
  ag steer ["<prompt>"]          send a prompt the working agent reads now, not after its turn or commands end;
                                 without a prompt: "Send now" for everything already queued (status shows queued: n)
  ag steer --all "<prompt>"       the same for every working lane (linked worktree) of the repo in this folder;
                                 only for the coordinator that owns all of them
  ag lanes [--json]              every open pane: state, folder, model, files changed, unread prompts, devlock job, last test
  ag wait [--timeout 600] [--no-bg] [--approve <file>] [--max-turns <n>] [--max-chars 4000]  wait until the agent stops running, then print
                                 the state, the chat's turns and context, and, when idle, its last reply; --max-turns returns
                                 early, agent still working, after n model turns in this wait; also waits through idle-bg and
                                 90s after the last task exits (the agent usually wakes up); --no-bg returns on plain idle
  ag last [-n 2] [--max-chars 4000]   print the last n turns
  ag list [-n 10]                newest n sidebar conversations (short id, age since last activity or "open", title)
  ag approve <file>              one pass over every open pane: approve once the commands listed in the file, leave the rest
  ag show                        bring the window to the front (with AG_PANE: and focus that pane)
  ag open <conversation-id>      open a conversation (whole window; with AG_PANE: into that pane, layout kept)
  ag new [--project <name|path|keep>] [--model "<name> <effort>"|keep]
                                 start a new conversation in the current directory's project, default model as above
  ag answer <n> ["text"]         answer the pending card: pick option n (e.g. 1 = allow once,
                                 last = No + optional text for the agent); ag answer skip
  ag click "<button text>"       click any button in the conversation
  ag model ["<name>" [low|medium|high|extra]]
                                 no args: list models; else pick one (name can be partial, e.g. helium high)
  ag quota                       account limits left (weekly, 5h) per model family, from the model menu's View Usage
  ag usage [<conversation-id>]   tokens of a conversation from the app's local DB (default: most recently active):
                                 turns, new input, cached %, output, context/limit, minutes since last activity
  ag archive <id> [<id> ...]     archive sidebar chats (restorable in the app); refuses a chat that is open in
                                 any window or pane, or still working
  ag stop                        stop the running agent
  ag screenshot [file.png]       save a screenshot (debug only)
  ag doctor                      check every selector still matches the UI
  ag quit                        quit Antigravity only if every window is idle and no agent command runs
  ag start                       open Antigravity with CDP enabled (macOS; ag quit first if it runs without CDP)
  ag swarm [--max-chars 2000]    Swarm board overview (goal, tasks, blocked workers) of the open swarm
  ag panes [--new|--open <id>|--close]  list the window's split panes (id, state, conversation) / split off a new chat pane
                                 and print its id: splits the biggest pane along its longer side (2 = side by side,
                                 4 = 2x2 grid), at most ${MAX_PANES} per window. Ids are <window>/pane-N;
                                 AG_PANE=<id> ag ... drives that pane (new / open = replace its chat).
                                 --open <chat id>: same split, then load that existing (even running) chat into the new pane.
                                 AG_PANE=<id> ag panes --close: close your pane; its agent keeps working (last pane: window back to new chat).
  ag windows [--new|--close]     list app windows / open a new one and print its id /
                                 AG_WINDOW=<id> ag windows --close: close that window; its agents keep working (reopen: ag panes --open).
                                 AG_WINDOW=<id> ag ... drives that window (default: the first).
                                 Parallel tasks: one pane each in one window, a new window past ${MAX_PANES} panes.`;

const cdpUp = () => fetch(`http://127.0.0.1:${PORT}/json/version`).then(r => r.ok, () => false);

const appRunning = () => { try { execFileSync('pgrep', ['-x', 'Antigravity'], { stdio: 'ignore' }); return true; } catch { return false; } };

// Quits the app only when no agent can lose work: every window idle (with CDP) and no agent command running.
async function quit() {
  if (!appRunning()) { console.log('not running'); return; }
  const busy = agentTasks();
  if (busy.length) die(`agent commands still run (${busy.join(', ')}); wait or stop them first`);
  if (await cdpUp()) {
    for (const w of await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json()).then(l => l.filter(x => x.type === 'page' && /^https?:\/\/127\.0\.0\.1:/.test(x.url)))) {
      const c = await connect(x => x.id === w.id), s = await c.run(pState); c.close();
      if (s.state !== 'idle') die(`window ${w.id.slice(0, 8)} "${s.conversation}" is ${s.state}; not quitting`);
    }
  } else console.error('ag: no CDP, so window states were not checked; only agent commands were');
  execFileSync('osascript', ['-e', 'tell application "Antigravity" to quit']);
  for (let i = 0; i < 60; i++) { if (!appRunning()) { console.log('quit'); return; } await sleep(500); }
  die('Antigravity did not quit within 30s (a dialog may be open)');
}

// Opens the app with the debug flags. Never quits a running app: use ag quit first.
async function start() {
  if (await cdpUp()) { console.log(`already running with CDP on 127.0.0.1:${PORT}`); return; }
  if (process.platform !== 'darwin') die(`ag start is macOS only; launch Antigravity with --remote-debugging-port=${PORT} --remote-debugging-address=127.0.0.1`);
  if (appRunning()) die('Antigravity is running without CDP. Run ag quit, then ag start');
  execFileSync('open', ['-a', 'Antigravity', '--args', `--remote-debugging-port=${PORT}`, '--remote-debugging-address=127.0.0.1']);
  for (let i = 0; i < 60; i++) { if (await cdpUp()) { console.log('ok'); return; } await sleep(500); }
  die(`Antigravity opened but CDP did not answer on 127.0.0.1:${PORT} within 30s`);
}

// Raw protobuf -> {'/1/4/2': n, ...} (varints only, last value wins); nested bytes decoded when they parse.
function pbFields(b, path = '', out = {}, depth = 0) {
  let i = 0;
  const varint = () => { let r = 0, s = 0, x; do { if (i >= b.length) throw 0; x = b[i++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  while (i < b.length) {
    const k = varint(), f = `${path}/${Math.floor(k / 8)}`, wt = k & 7;
    if (wt === 0) out[f] = varint();
    else if (wt === 2) {
      const n = varint(), sub = b.subarray(i, i + n); i += n;
      if (i > b.length) throw 0;
      if (depth < 4) { const t = {}; try { pbFields(sub, f, t, depth + 1); Object.assign(out, t); } catch {} }
    } else if (wt === 1) i += 8; else if (wt === 5) i += 4; else throw 0;
  }
  return out;
}

// Token usage of one conversation from the app's local DB, no CDP needed.
// shortcut: field meanings inferred from data (/1/4/2 new input, /1/4/5 cached, /1/4/3 output, /1/9/10/1 context,
// /1/9/10/4 context limit); recheck with `ag usage` against a fresh chat after an app update.
async function chatUsage(id) {
  if (id && !/^[\w-]+$/.test(id)) die('conversation id looks wrong (see ag list): ' + id);
  const dir = join(homedir(), '.gemini/antigravity/conversations');
  const mtime = f => Math.max(...[f, f + '-wal'].map(x => existsSync(x) ? statSync(x).mtimeMs : 0));
  // shortcut: without an id, takes the most recently active conversation; pass the id from `ag list` when windows run in parallel.
  // ag list prints 8-char ids; accept any unique prefix
  const dbs = readdirSync(dir).filter(f => f.endsWith('.db') && (!id || f.startsWith(id))).map(f => join(dir, f));
  if (id && dbs.length > 1) die(`id prefix "${id}" matches ${dbs.length} conversations; use more characters`);
  const file = dbs.sort((a, b) => mtime(b) - mtime(a))[0];
  if (!file) die('no conversation DB ' + (id || 'in ' + dir));
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  let turns = 0, fresh = 0, cached = 0, out = 0, ctx = 0, limit = 0;
  for (const { data } of db.prepare('SELECT data FROM gen_metadata ORDER BY idx').all()) {
    let m; try { m = pbFields(data); } catch { continue; }
    if (!('/1/4/2' in m)) continue;
    turns++; fresh += m['/1/4/2']; cached += m['/1/4/5'] || 0; out += m['/1/4/3'] || 0;
    ctx = m['/1/9/10/1'] || ctx; limit = m['/1/9/10/4'] || limit;
  }
  db.close();
  const k = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : Math.round(n / 1e3) + 'k';
  const pct = fresh + cached ? Math.round(100 * cached / (fresh + cached)) : 0;
  return { turns, ctx, line: `${basename(file, '.db')}\tturns=${turns} new=${k(fresh)} cached=${pct}% out=${k(out)} ctx=${k(ctx)}/${k(limit)} age=${Math.round((Date.now() - mtime(file)) / 60000)}m` };
}
const COMPACT_AT = 200000;
const usageNote = u => `[turns=${u.turns} ctx=${Math.round(u.ctx / 1e3)}k${u.ctx > COMPACT_AT ? '; long chat: start the next task here with /compact, not before a small fix or an answer' : ''}]`;
// true once `max` model turns were added since the first call; reads the DB at most every 15s
function turnLimit(max, count, now = Date.now) {
  let base, next = 0;
  return async () => {
    if (now() < next) return false;
    next = now() + 15000;
    const n = await count(); base ??= n;
    return n - base >= max;
  };
}

const o = parse(process.argv.slice(2));
const cmd = o._[0];
if (!cmd || cmd === 'help' || o.help) { console.log(HELP); process.exit(0); }
if (cmd === 'start') { await start(); process.exit(0); }
if (cmd === 'quit') { await quit(); process.exit(0); }
if (cmd === 'swarm') {
  // the Swarm board is a plugin iframe with its own CDP target; one per open swarm conversation
  const isBoard = x => x.type === 'iframe' && x.url.startsWith('plugin://swarm');
  if (!(await fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json(), () => [])).some(isBoard)) die('no Swarm board open (open the Swarm UI of the swarm conversation)');
  const c = await connect(isBoard);
  console.log(await c.run((S, n) => (document.querySelector('[data-testid=swarm-overview]') || document.body).innerText.trim().replace(/\n{2,}/g, '\n').slice(0, n), Number(o['max-chars'] || 2000)));
  c.close(); process.exit(0);
}
if (cmd === 'usage' && 'selftest' in o) {
  // {1: {4: {2: 100, 5: 900}, 9: {10: {1: 5000}}}} plus a field-1 string that is not a message
  const m = pbFields(Uint8Array.from([0x0a, 14, 0x22, 5, 0x10, 100, 0x28, 0x84, 0x07, 0x4a, 5, 0x52, 3, 0x08, 0x88, 0x27, 0x12, 2, 0xff, 0xff]));
  if (m['/1/4/2'] !== 100 || m['/1/4/5'] !== 900 || m['/1/9/10/1'] !== 5000) die('selftest failed: ' + JSON.stringify(m));
  let t = 0, n = 40; const over = turnLimit(5, async () => n, () => t), got = [];
  for (const [at, turns] of [[0, 40], [1000, 99], [15000, 44], [30000, 45]]) { t = at; n = turns; got.push(await over()); }
  if (got.join() !== 'false,false,false,true') die('selftest failed: turnLimit ' + got);
  if (usageNote({ turns: 3, ctx: 200000 }).includes('/compact') || !usageNote({ turns: 3, ctx: 200001 }).includes('/compact')) die('selftest failed: usageNote');
  console.log('selftest OK'); process.exit(0);
}
if (cmd === 'usage') { console.log((await chatUsage(o._[1])).line); process.exit(0); }
const appWindows = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then(r => r.json(), () => die(`no CDP on 127.0.0.1:${PORT}; run: ag start`))
  .then(l => l.filter(x => x.type === 'page' && /^https?:\/\/127\.0\.0\.1:/.test(x.url)));
if (cmd === 'windows' && !o.new && !o.close) {
  console.log((await appWindows()).map(x => `${x.id.slice(0, 8)}\t${x.title.replace(/ - Antigravity$/, '')}`).join('\n'));
  process.exit(0);
}
if (cmd === 'approve' && 'selftest' in o) {
  const ok = [/^(?:devlock test( --only \w+(\/\w+){0,2})+)$/], yes = 'devlock test --only A/B';
  const bad = ['devlock test --only A/B; rm x', 'devlock test --only A/B\nrm x', 'x devlock test --only A/B', 'devlock test --only $(x)', '', undefined];
  if (!approvable(yes, ok) || bad.some(b => approvable(b, ok)) || approvable('ls; rm x', [/^(?:.*)$/])) die('selftest failed');
  if (!isTopTier('gemini neon high') || !isTopTier('Gemini Neon Extra High') || isTopTier('gemini neon medium') || isTopTier('helium high') || isTopTier('orchestrator high')) die('model selftest failed');
  console.log('selftest OK'); process.exit(0);
}
if (cmd === 'lanes') { if (o.json) console.log(JSON.stringify(await lanes())); else await printLanes(); process.exit(0); }
if (cmd === 'approve') { if (!o._[1]) die('approve needs a pattern file (see ag wait --approve)'); await approveAll(o._[1]); process.exit(0); }
if (cmd === 'steer' && o.all) await steerAll(o._.slice(1).join(' '));
const c = await connect();
// raw evaluate: c.run itself throws when the pane is missing
if (PANE && !(await c.send('Runtime.evaluate', { expression: `!!document.querySelector('${SEL.paneEl}[data-pane-id="${PANE}"]') || ('${PANE}' === 'pane-1' && !document.querySelector('${SEL.paneEl}'))`, returnByValue: true })).result.result.value) die(`pane ${PANE} not found in this window (see ag panes)`);
const timeout = Number(o.timeout || 600), maxChars = Number(o['max-chars'] || 4000);
const LOCKED = ['ask', 'steer', 'new', 'project', 'model', 'quota', 'answer', 'open', 'panes', 'windows', 'archive', 'show'];
let free = LOCKED.includes(cmd) ? await lockWindow(c.id) : () => {};

try {
  switch (cmd) {
    case 'panes': {
      const panes = () => c.run(S => [...document.querySelectorAll(S.paneEl)].map(p => {
        const r = p.getBoundingClientRect();
        const crumb = k => [...p.querySelectorAll(S.crumb)].map(b => b.getAttribute('aria-label') || '').find(l => l.startsWith(k + ': '))?.slice(k.length + 2);
        return { id: p.dataset.paneId, area: r.width * r.height, wide: r.width >= r.height,
          state: p.querySelector(S.ask) ? 'waiting-input' : p.querySelector(S.stop) ? 'running' : 'idle',
          conversation: crumb('Conversation') ? `${crumb('Conversation')} - ${crumb('Project') || 'Outside of Project'}` : p.querySelector(S.paneCascade) ? document.title.replace(/ - Antigravity$/, '') : 'new chat' };
      }));
      let list = await panes();
      const claim = join(tmpdir(), `ag-${c.id.slice(0, 8)}.pane-1`);
      if (o.close) {
        // a session closes only its own pane; its agent keeps working and the chat stays in the sidebar
        if (!PANE) die('panes --close needs AG_PANE=<your pane id>; it never guesses the pane');
        const chat = await c.run(S => S.one(S.paneCascade)?.dataset.quotablePaneCascadeId);
        if (list.length > 1) {
          await c.run(S => S.one(S.paneClose).click());
          for (let i = 0; (await panes()).some(p => p.id === PANE); i++) { if (i === 20) die(`${PANE} did not close`); await sleep(250); }
        } else {
          // the last pane cannot close: put the window back on the empty new-chat page for the next ag panes --new
          if (list.length) { await c.run(S => document.querySelector(S.newChat).click()); await sleep(800); }
          rmSync(claim, { force: true });
        }
        console.log(`closed ${c.id.slice(0, 8)}/${PANE}` + (chat ? ` (its agent keeps working; reopen: ag panes --open ${chat.slice(0, 8)})` : '')); break;
      }
      const open = o.open && await chatId(c, o.open);
      if (open) { const at = await paneOf(c, open); if (at) { console.log(`${c.id.slice(0, 8)}/${at}`); break; } }
      if (!o.new && !open) { console.log(list.map(p => `${c.id.slice(0, 8)}/${p.id}\t${p.state}\t${p.conversation}`).join('\n')); break; }
      if (!list.length) {
        // a window on the new-chat page has no panes and cannot split: the first caller takes the page as pane-1
        // (it becomes a real pane once its first prompt is sent); a later caller waits for that, then splits
        const claimed = () => { try { return Date.now() - statSync(claim).mtimeMs < 180000; } catch { return false; } };
        if (!claimed()) { if (open) await setPaneChat(c, 'pane-1', open); else writeFileSync(claim, ''); console.log(`${c.id.slice(0, 8)}/pane-1`); break; }
        free();
        for (let i = 0; !list.length; i++) {
          if (i === 90) die(`window ${c.id.slice(0, 8)} is still empty: another session took pane-1 but sent nothing; retry later`);
          await sleep(2000); list = await panes();
        }
        free = await lockWindow(c.id); list = await panes();
      }
      if (list.length >= MAX_PANES) die(`window already has ${list.length} panes (max ${MAX_PANES}); open another with ag windows --new`);
      // biggest pane, split along its longer side: keeps every pane close to the same size and shape
      const big = list.reduce((a, b) => b.area > a.area ? b : a);
      await focusPane(c, big.id);
      // Cmd+D = Split Right, Cmd+Shift+D = Split Down (pane menu); 2 = macOS key code for D
      for (const type of ['rawKeyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'd', code: 'KeyD', windowsVirtualKeyCode: 68, nativeVirtualKeyCode: 2, modifiers: big.wide ? 4 : 4 | 8 });
      const before = new Set(list.map(p => p.id));
      for (let i = 0; ; i++) {
        const id = (await c.run(S => [...document.querySelectorAll(S.paneEl)].map(p => p.dataset.paneId))).find(x => !before.has(x));
        if (id) { if (open) await setPaneChat(c, id, open); console.log(`${c.id.slice(0, 8)}/${id}`); break; }
        if (i === 20) die(`no new pane appeared; split ${big.id} from its title bar menu (Split Right / Split Down)`);
        await sleep(250);
      }
      break;
    }

    case 'windows': {
      if (o.close) {
        // close only an explicitly named window; its agents keep working and every chat stays in the sidebar
        if (!process.env.AG_WINDOW) die('windows --close needs AG_WINDOW=<id> (see ag windows); it never guesses the window');
        if ((await appWindows()).length < 2) die('this is the last window; leave it open (ag quit closes the app)');
        const chats = await c.run(S => [...document.querySelectorAll(S.paneCascade)].map(e => e.dataset.quotablePaneCascadeId.slice(0, 8)));
        free(); c.send('Runtime.evaluate', { expression: 'window.close()' }); // the page dies before it can answer
        for (let i = 0; ; i++) {
          await sleep(250);
          if (!(await appWindows()).some(w => w.id === c.id)) break;
          if (i === 20) die(`window ${c.id.slice(0, 8)} did not close (a dialog may be open)`);
        }
        console.log('closed ' + c.id.slice(0, 8) + (chats.length ? ` (agents keep working; chats: ${chats.join(' ')}; reopen each with ag panes --open <id>)` : '')); break;
      }
      // the app opens a window on Cmd+Shift+N from its page's before-input-event, which CDP key events reach
      const before = new Set((await appWindows()).map(x => x.id));
      for (const type of ['rawKeyDown', 'keyUp']) await c.send('Input.dispatchKeyEvent', { type, key: 'N', code: 'KeyN', windowsVirtualKeyCode: 78, nativeVirtualKeyCode: 45, modifiers: 4 | 8 }); // 45 = macOS key code for N; without it the app ignores the key
      for (let i = 0; i < 20; i++) {
        const w = (await appWindows()).find(x => !before.has(x.id));
        if (w) {
          // print only once the app has loaded in it, so the next ag call finds its page and input
          for (let j = 0; ; j++) {
            const ready = await connect(x => x.id === w.id).then(async n => { try { return await n.run(S => !!document.querySelector(S.input) && !!document.querySelector(S.newChat)); } catch { return false; } finally { n.close(); } }, () => false);
            if (ready) break;
            if (j === 40) die(`window ${w.id.slice(0, 8)} opened but the app did not load in it within 20s`);
            await sleep(500);
          }
          console.log(w.id.slice(0, 8)); break;
        }
        if (i === 19) die('no new window appeared; press Cmd+Shift+N in the app');
        await sleep(500);
      }
      break;
    }

    case 'status': { const { url, ...s } = await fullState(c); console.log(JSON.stringify(s)); break; }

    case 'new': {
      console.log(`ok (${await newChat(c)})`); break;
    }

    case 'project': {
      if (!o._[1]) {
        const here = projectFor(process.cwd())?.name;
        const cur = await c.run(S => S.one(S.project)?.getAttribute('aria-label')?.replace(/^.*current: /, ''));
        console.log(projects().map(p => `${p.name}\t${p.dirs.join(', ') || '-'}${p.name === here ? '\t[cwd]' : ''}${p.name === cur ? '\t[selected]' : ''}`).join('\n'));
        break;
      }
      const p = targetProject(o._.slice(1).join(' '));
      await selectProject(c, p.name); console.log(p.name); break;
    }

    case 'steer':
    case 'ask': {
      const text = o._.slice(1).join(' '), steer = cmd === 'steer';
      // steer clicks "Send now" on every queued prompt, oldest first, so the agent reads them without waiting for its turn or commands to end
      const sendNow = async () => {
        let n = await c.run(S => S.all(S.queued).length), sent = 0;
        while (n) {
          let left = n;
          // a click right after the prompt lands in the queue can be ignored, so click again while it is still there
          for (let i = 0; left >= n && i < 5; i++) {
            await c.run(S => S.one(S.queued)?.click());
            const t0 = Date.now();
            while (left >= n && Date.now() - t0 < 3000) { await sleep(250); left = await c.run(S => S.all(S.queued).length); }
          }
          if (left >= n) die(`"Send now" did not take a prompt off the queue (${n} left)`);
          sent += n - left; n = left;
        }
        return sent;
      };
      if (steer && o.new) die('steer works on the open chat; use ag ask --new');
      if (steer && !text) { const n = await sendNow(); if (!n) die('no queued prompt in this chat'); console.log(`sent now (${n})`); break; }
      if (!text) die('ask needs a prompt');
      if (o.model && !o.new) die('--model only applies with --new; to change the open chat\'s model use ag model');
      if (o.new) console.error(`ag: new chat (${await newChat(c)})`);
      const before = await c.run(pState);
      const push = steer || o.queue;
      if (before.state !== 'idle' && !(push && before.state === 'running')) die(`agent is ${before.state}; use ag wait / ag stop first${before.state === 'running' ? ', ag ask --queue or ag steer' : ''}`);
      // a prompt sent while an agent command runs sits in Antigravity's queue until that command exits
      const bg = await fullState(c);
      if (bg.state === 'idle-bg' && !push) die(`agent turn ended but its work still runs (${bg.bg}); the app would queue this prompt until they exit. Use ag wait, --queue to send anyway, or ag steer to have it read now`);
      if (!o.new && o.project !== 'keep') {
        // the window title is "<conversation> - <project>"; refuse to send work for one repo into another repo's chat
        const want = targetProject(o.project);
        const has = projects().find(x => before.conversation.endsWith(' - ' + x.name));
        if (before.url === '/') await selectProject(c, want.name);
        else if (has && has.name !== want.name) die(`open conversation is in project "${has.name}", not "${want.name}". Use --new, ag open <id>, or --project keep`);
      }
      const prevAgents = await c.run(S => S.all(S.agent).length);
      await c.run(S => { const i = S.one(S.input); if (!i) throw new Error('input not found'); i.focus(); document.execCommand('selectAll'); });
      // a leading "/command" only works when picked from the app's menu; typed as plain text the agent just reads it
      const slash = text.match(/^\/([\w-]+)(?=\s|$)/)?.[1];
      let rest = text;
      if (slash) {
        await c.send('Input.insertText', { text: '/' + slash });
        let picked = false;
        for (let i = 0; i < 12 && !picked; i++) {
          await sleep(250);
          picked = await c.run((S, n) => document.querySelector('[role=option][aria-selected=true]')?.innerText.split('\n')[0].trim() === n, slash);
        }
        if (picked) {
          await key(c, 'Enter'); await sleep(200); rest = '';
          // after the command chip, insertText keeps only the first line; a paste keeps them all
          await c.run((S, v) => { const d = new DataTransfer(); d.setData('text/plain', v); S.one(S.input).dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }, text.slice(slash.length + 1));
        }
        else {
          if (slash === 'compact') die('no /compact in the app\'s command menu; nothing sent');
          console.error(`ag: no /${slash} in the app's command menu, sent as plain text`);
          await c.run(S => { S.one(S.input).focus(); document.execCommand('selectAll'); });
        }
      }
      if (rest) await c.send('Input.insertText', { text: rest });
      await sleep(300);
      // the home page (new chat) has no send button; Enter submits there
      const clicked = await c.run(S => { const b = S.one(S.send); b?.click(); return !!b; });
      if (!clicked) await key(c, 'Enter');
      if (steer) {
        // an idle agent takes the prompt at once; a busy one queues it a moment later
        if (bg.state !== 'idle') for (let i = 0; i < 20 && !(await c.run(S => S.all(S.queued).length)); i++) await sleep(250);
        await sendNow(); console.log('sent now'); break;
      }
      free(); // sent: other panes may type while this one waits
      if (o['no-wait']) { console.log('sent'); break; }
      const s = await waitIdle(c, timeout);
      // a new conversation starts with 0 turns, so only print turns added by this prompt
      const added = (await c.run(S => S.all(S.agent).length)) - (o.new ? 0 : prevAgents);
      printTurns((await c.run(pTurns, 1)).filter(() => added > 0), maxChars);
      if (s.state !== 'idle' || s.timeout) console.log(`[state: ${s.state}${s.timeout ? ', timed out' : ''}]` + askText(s));
      break;
    }

    case 'wait': {
      const patterns = o.approve ? readPatterns(o.approve) : [], end = Date.now() + timeout * 1000;
      const max = 'max-turns' in o ? Number(o['max-turns']) : 0;
      if ('max-turns' in o && !(Number.isInteger(max) && max > 0)) die('--max-turns needs a whole number above 0');
      // a split window without AG_PANE lists several chats in its URL: no single id
      const chat = (await c.run(pState)).url?.match(/^\/c\/([\w-]+)$/)?.[1];
      if (max && !chat) die('--max-turns: cannot tell which chat this is; set AG_PANE');
      const over = max ? turnLimit(max, async () => (await chatUsage(chat)).turns) : undefined;
      let s, note = '';
      for (;;) {
        s = await waitIdle(c, Math.max(1, (end - Date.now()) / 1000), !o['no-bg'], over);
        const command = s.ask?.command?.trim();
        if (s.state !== 'waiting-input' || s.timeout || !approvable(command, patterns)) break;
        const r = await approveOnce(c, command);
        if (r !== 'ok') { s = await fullState(c); note = `\nnot approved: ${r}`; break; }
        console.log(`approved once: ${command}`);
      }
      console.log(s.state + (s.tasks ? ` [${s.tasks.join(', ')}]` : '') + (s.timeout ? ' (timed out)' : '') + (s.over ? ` (over ${max} turns in this wait; still working)` : '') + askText(s) + note);
      // information only: a missing or changed DB must not fail a finished wait
      if (chat && s.state !== 'waiting-input') try { console.log(usageNote(await chatUsage(chat))); } catch {}
      // the reply comes with the state, so the caller needs no second command to read it
      if (s.state === 'idle' && !s.timeout) printTurns(await c.run(pTurns, 1), maxChars);
      break;
    }

    case 'show': {
      // a pane that shows a question has no input to click; its window still comes to the front
      if (PANE && await c.run((S, pane) => document.querySelectorAll(S.paneEl).length > 1 && !!document.querySelector(`${S.paneEl}[data-pane-id="${pane}"] ${S.input}`), PANE)) await focusPane(c);
      await c.send('Page.bringToFront'); execFileSync('open', ['-a', 'Antigravity']); console.log('ok'); break;
    }

    case 'last': printTurns(await c.run(pTurns, Number(o.n || 2)), maxChars); break;

    case 'list': {
      // second line of a row is its age (6m, 2h); the open row shows none
      const rows = await c.run(S => [...document.querySelectorAll(S.convRow)].map(r => {
        // drop the ⌘N shortcut badge the first rows carry
        const l = r.innerText.split('\n').map(s => s.trim()).filter(s => s && !/^⌘\d$/.test(s));
        return `${r.dataset.cascadeId.slice(0, 8)}\t${r.dataset.selected === 'true' ? 'open' : l.length > 1 ? l.at(-1) : '-'}\t${l[0]}`;
      }));
      console.log(rows.slice(0, Number(o.n || 10)).join('\n')); break;
    }

    case 'open': {
      const id = o._[1]; if (!id) die('open needs a conversation id (see ag list)');
      if (PANE) {
        // replace this pane's chat, keeping the layout; a chat shown twice would be confusing, so point to it instead
        const full = await chatId(c, id), at = await paneOf(c, full);
        if (at === PANE) { console.log('ok (already open in this pane)'); break; }
        if (at) die(`conversation is open in ${at}; use AG_PANE=${c.id.slice(0, 8)}/${at}`);
        await setPaneChat(c, PANE, full); console.log('ok'); break;
      }
      await noSplit(c, 'ag open');
      // ag list prints 8-char ids; accept any unique prefix of the full id
      const n = await c.run((S, id) => { const a = document.querySelectorAll(`${S.convRow}[data-cascade-id^="${CSS.escape(id)}"] a`); if (a.length === 1) a[0].click(); return a.length; }, id);
      if (n !== 1) die(n ? `id prefix "${id}" matches ${n} conversations; use more characters` : 'conversation not found in sidebar: ' + id);
      await sleep(1200); console.log('ok'); break;
    }

    case 'archive': {
      const ids = o._.slice(1); if (!ids.length) die('archive needs conversation ids (see ag list)');
      // every window's URL lists the chats it shows: /c/<id>[+<id>...] (one per pane)
      const shown = (await appWindows()).flatMap(w => decodeURIComponent(new URL(w.url).pathname).replace(/^\/c\//, '').split('+'));
      for (const id of ids) {
        const r = await c.run((S, id) => {
          const rows = document.querySelectorAll(`${S.convRow}[data-cascade-id^="${CSS.escape(id)}"]`);
          if (rows.length !== 1) return { n: rows.length };
          const row = rows[0];
          return { n: 1, full: row.dataset.cascadeId, title: row.innerText.split('\n')[0].trim(), busy: !!row.querySelector(S.rowBusy) };
        }, id);
        if (r.n !== 1) die(r.n ? `id prefix "${id}" matches ${r.n} conversations; use more characters` : `conversation not in the sidebar: ${id}`);
        if (shown.includes(r.full)) die(`${id} "${r.title}" is open in a window or pane; close it there first`);
        if (r.busy) die(`${id} "${r.title}" is still working; ag stop or wait first`);
        await c.run((S, full) => document.querySelector(`${S.convRow}[data-cascade-id="${full}"] ${S.rowArchive}`).click(), r.full);
        let gone = false;
        for (let i = 0; i < 20 && !gone; i++) { await sleep(200); gone = await c.run((S, full) => !document.querySelector(`${S.convRow}[data-cascade-id="${full}"]`), r.full); }
        if (!gone) die(`${id} "${r.title}" is still in the sidebar after Archive (UI changed? run ag doctor)`);
        console.log(`archived ${r.full.slice(0, 8)}\t${r.title}`);
      }
      break;
    }

    case 'click': {
      const label = o._.slice(1).join(' '); if (!label) die('click needs button text');
      const r = await c.run((S, label) => {
        const scope = S.one(S.convView) || document;
        const all = [...scope.querySelectorAll('button')];
        const name = b => (b.innerText.trim() || b.getAttribute('aria-label') || '').split('\n')[0];
        // prefer exact match, newest first
        const b = all.reverse().find(b => name(b).toLowerCase() === label.toLowerCase()) || all.find(b => name(b).toLowerCase().includes(label.toLowerCase()));
        if (!b) return null; b.click(); return name(b);
      }, label);
      if (!r) die(`no button matching "${label}" (see ag status)`);
      console.log('clicked: ' + r); break;
    }

    case 'answer': {
      const pick = o._[1], text = o._.slice(2).join(' ');
      if (!pick) die('answer needs an option number or "skip" (see ag status)');
      const r = await c.run((S, pick) => {
        const card = S.one(S.ask);
        if (!card) return 'no pending question';
        if (pick === 'skip') { card.querySelector(S.askSkip).click(); return 'ok'; }
        const radio = card.querySelectorAll('input[type=radio]')[Number(pick) - 1];
        if (!radio) return `no option ${pick}`;
        radio.click();
        if (radio.value === '__write_in__') card.querySelector(S.askWritein)?.focus();
        return 'ok';
      }, pick);
      if (r !== 'ok') die(r);
      if (pick !== 'skip') {
        if (text) await c.send('Input.insertText', { text }); // only lands in the write-in box, which has focus
        await sleep(200);
        await c.run(S => S.one(S.ask)?.querySelector(S.askSubmit)?.click());
      }
      console.log('ok'); break;
    }

    case 'quota': await quota(c); break;

    case 'model': { await checkTier(c, o._.slice(1).join(' ')); const m = await selectModel(c, o._.slice(1).join(' ').split(/\s+/).filter(Boolean)); if (m) console.log(m); break; }

    case 'stop': {
      const ok = await c.run(S => { const b = S.one(S.stop); if (b) b.click(); return !!b; });
      console.log(ok ? 'stopped' : 'not running'); break;
    }

    case 'screenshot': {
      const f = o._[1] || `ag-${Date.now()}.png`;
      const m = await c.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(f, Buffer.from(m.result.data, 'base64')); console.log(f); break;
    }

    case 'doctor': {
      // conversation-only selectors are only checked when a conversation is open
      const r = await c.run(S => Object.fromEntries(Object.entries(S).filter(([k, v]) => k !== 'pane' && typeof v === 'string').map(([k, v]) => [k, S.all(v).length])));
      const inConv = r.convView > 0;
      const optional = new Set(['stop', 'send', 'worked', 'turnCards', 'mention', 'idleStatus', 'paneMore', 'rowBusy', 'queued', 'paneClose', ...(PANE ? ['paneEl', 'newChat', 'convRow'] : []),...Object.keys(r).filter(k => /^(ask|menu)/.test(k)),...(inConv ? ['project'] : ['convView', 'user', 'userText', 'agent', 'crumb', 'paneCascade', 'paneEl'])]);
      let bad = 0;
      for (const [k, n] of Object.entries(r)) if (!n && !optional.has(k)) { bad++; console.log(`FAIL ${k}: ${SEL[k]}`); }
      if (bad) process.exitCode = 1; else console.log(`ok: all ${Object.keys(r).length} selectors match`); break;
    }

    default: die(`unknown command "${cmd}"\n\n${HELP}`);
  }
} finally { free(); c.close(); }
