// gittree client: commit graph, branch sidebar, commit details, and git actions. No dependencies.
import { esc, openMenu, closeMenu, dialog, confirmDialog, palette, splitArgs } from './ui.js';

const $ = (id) => document.getElementById(id);
const ROW_H = 26;
const LANE_W = 14;
const GRAPH_PAD = 8;
const MAX_LANES_SHOWN = 22;
const PAGE = 500;
const COLORS = ['#4f9cf7', '#f2994a', '#2fb36b', '#e5534b', '#b07ce8', '#22b5b0', '#e8b730', '#e66aa8'];
const TOKEN = document.querySelector('meta[name="gittree-token"]')?.content || '';
const READONLY = document.querySelector('meta[name="gittree-readonly"]')?.content === '1';

const store = {
  get(k, d) { try { const v = localStorage.getItem('gittree:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gittree:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const state = {
  repo: null,
  commits: [],
  hasMore: false,
  loading: false,
  rows: [],
  rowIndex: new Map(),
  refsByHash: new Map(),
  scope: 'all',
  ref: null,
  status: { files: [] },
  selected: null,
  search: '',
  matchSet: new Set(),
  matches: [],
  matchIdx: -1,
  sidebarOpen: store.get('sidebar', true) && window.innerWidth > 980,
  collapsed: store.get('collapsed', { tags: true, stashes: false, remotes: false, worktrees: false }),
  detailToken: 0,
  openFiles: new Set(),
  busy: false,
  log: [],
  stopped: false,
  commitDraft: '',
};
let rendered = { start: -1, end: -1 };

// ---------- utils ----------
async function api(url) {
  const r = await fetch(url, { cache: 'no-store' });
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
  if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

function relDate(sec) {
  if (!sec) return '';
  const d = Date.now() / 1000 - sec;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  if (d < 86400 * 7) return `${Math.floor(d / 86400)}d ago`;
  const dt = new Date(sec * 1000);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}
const absDate = (sec) => (sec ? new Date(sec * 1000).toLocaleString() : '');
const short = (h) => (h ? h.slice(0, 7) : '');

let toastTimer;
// ---------- theme ----------
// 'system' follows the browser's light/dark preference; T3's server-side preview browser reports light.
const THEMES = ['system', 'dark', 'light'];
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const btn = $('btnTheme');
  if (btn) btn.title = `Theme: ${t} (t)`;
}
function setTheme(t) {
  state.theme = THEMES.includes(t) ? t : 'system';
  store.set('theme', state.theme);
  applyTheme(state.theme);
  toast(`Theme: ${state.theme}`, 1400);
}
const nextTheme = () => setTheme(THEMES[(THEMES.indexOf(state.theme) + 1) % THEMES.length]);

// ---------- repos ----------
// One server shows every repo it was given, each at /r/<id>/; this page is one of them.
const parentDir = (root) => root.replace(/[\\/]+$/, '').split(/[\\/]/).slice(-2, -1)[0] || '';
// replace(), not a new history entry, so a tab that --open made can still close itself (see claimOpenedTab).
const goRepo = (id) => location.replace(`../${encodeURIComponent(id)}/`);

async function repoMenu() {
  let list = state.repo?.repos || [];
  try { list = (await api('api/repos')).repos; } catch { /* go with what the last load had */ }
  const here = state.repo?.id;
  const items = [...list].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({
    label: r.name, hint: r.id === here ? 'current' : parentDir(r.root), disabled: r.id === here, action: () => goRepo(r.id),
  }));
  const at = $('repoBtn').getBoundingClientRect();
  openMenu(at.left, at.bottom + 4, [{ heading: 'Open in gittree' }, ...items, 'sep', { heading: 'Run Git tree in a project to add it' }]);
}

// `gittree --open` adds ?opened=1 to the tab it opens. When it opens a newer one (the Git tree action ran in
// another project), tabs it opened before close, so running the action again and again doesn't pile up tabs.
// A browser lets a page close its own tab only while the tab has one history entry, hence goRepo's replace().
// Tabs you opened yourself never close.
function claimOpenedTab() {
  let fresh = false;
  let mine = false;
  try {
    fresh = new URLSearchParams(location.search).has('opened');
    if (fresh) {
      sessionStorage.setItem('gittree:opened', '1'); // survives reloads and repo switches in this tab
      history.replaceState(null, '', location.pathname);
    }
    mine = sessionStorage.getItem('gittree:opened') === '1';
  } catch { /* storage unavailable */ }
  if (typeof BroadcastChannel === 'undefined') return;
  const me = Math.random().toString(36).slice(2);
  const channel = new BroadcastChannel('gittree');
  channel.onmessage = (e) => {
    if (e.data?.type !== 'opened' || e.data.from === me || !mine) return;
    if (state.busy || state.commitDraft.trim() || document.querySelector('.modal-back')) return; // would lose something
    window.close();
  };
  if (fresh) channel.postMessage({ type: 'opened', from: me });
}

function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  toast(`Copied ${text.length > 24 ? text.slice(0, 24) + '…' : text}`);
}

const ICON = {
  chev: '<svg class="chev" viewBox="0 0 16 16" width="10" height="10"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  filter: '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M2 3h12l-4.5 5.5V13l-3 1.5V8.5z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  branch: '<svg viewBox="0 0 16 16" width="12" height="12"><g fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 3-7 2-7 4.5"/></g></svg>',
  tag: '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M2 2h6l6 6-6 6-6-6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="5.5" cy="5.5" r="1" fill="currentColor"/></svg>',
  folder: '<svg viewBox="0 0 16 16" width="11" height="11"><path d="M1.5 3.5h5l1.5 2h6.5v7.5h-13z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
};

// ---------- actions ----------
const curBranch = () => state.repo?.head?.branch || null;
const curBranchInfo = () => state.repo?.branches.find((b) => b.name === curBranch()) || null;

// Run a server action. Every git command it ran lands in the output log.
async function act(op, args = {}, { label } = {}) {
  if (READONLY) { toast('gittree is in read-only mode'); return null; }
  if (state.busy) { toast('Another git command is still running…'); return null; }
  state.busy = true;
  setBusyUi(true);
  toast(`${label || op}…`, 0);
  let res;
  try {
    const r = await fetch('api/action', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gittree-token': TOKEN },
      body: JSON.stringify({ op, args }),
    });
    res = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
    if (!r.ok || res.error) throw new Error(res.error || `HTTP ${r.status}`);
  } catch (e) {
    addLog({ cmd: label || op, ok: false, output: e.message });
    toast(`✗ ${e.message}`, 5000);
    state.busy = false;
    setBusyUi(false);
    return null;
  }
  for (const s of res.steps) addLog(s);
  state.busy = false;
  setBusyUi(false);
  if (res.ok) toast(`✓ ${label || res.steps.at(-1)?.cmd || op}`);
  else {
    const last = res.steps.at(-1);
    toast(`✗ ${firstLine(last?.output) || 'git failed'}`, 6000);
    openLog(true);
  }
  await loadAll({ keepCount: true });
  return res;
}

const firstLine = (s) => (s || '').split('\n').find((l) => l.trim() && !l.startsWith('hint:'))?.trim() || '';

function setBusyUi(on) {
  for (const id of ['btnFetch', 'btnPull', 'btnPush']) $(id).disabled = on;
}

function addLog(entry) {
  state.log.push({ ...entry, at: Date.now() });
  if (state.log.length > 100) state.log.shift();
  if (!entry.ok && $('log').hidden) $('logBadge').hidden = false;
  renderLog();
}

function renderLog() {
  const body = $('logBody');
  if (!state.log.length) { body.innerHTML = '<div class="log-empty">Nothing yet. Actions you run here show their git command and output.</div>'; return; }
  body.innerHTML = state.log.map((e) => `<div class="log-entry"><div class="log-cmd"><span class="st ${e.ok ? 'ok' : 'fail'}">${e.ok ? '✓' : '✗'}</span><span>${esc(e.cmd)}</span><span class="when">${new Date(e.at).toLocaleTimeString()}</span></div>${e.output ? `<div class="log-out">${esc(e.output)}</div>` : ''}</div>`).join('');
  body.scrollTop = body.scrollHeight;
}

function openLog(open = $('log').hidden) {
  $('log').hidden = !open;
  if (open) { $('logBadge').hidden = true; renderLog(); }
}

// --- dialogs for actions ---
async function newBranchAt(at, label) {
  const v = await dialog({
    title: `New branch at ${label}`,
    fields: [
      { name: 'name', label: 'Branch name', placeholder: 'feature/my-change' },
      { name: 'checkout', type: 'checkbox', label: 'Check it out', value: true },
    ],
    confirm: 'Create branch',
  });
  if (v?.name.trim()) act('branchCreate', { name: v.name.trim(), at, checkout: v.checkout }, { label: `Create branch ${v.name.trim()}` });
}

async function newTagAt(at, label) {
  const v = await dialog({
    title: `New tag at ${label}`,
    fields: [
      { name: 'name', label: 'Tag name', placeholder: 'v1.2.0' },
      { name: 'message', label: 'Message (optional, makes an annotated tag)', type: 'textarea', rows: 2 },
    ],
    confirm: 'Create tag',
  });
  if (v?.name.trim()) act('tagCreate', { name: v.name.trim(), at, message: v.message }, { label: `Create tag ${v.name.trim()}` });
}

async function resetTo(target, label) {
  const cur = curBranch() || 'HEAD';
  const v = await dialog({
    title: `Reset ${cur} to ${label}`,
    message: `Moves <b>${esc(cur)}</b> to <code>${esc(label)}</code>. Commits after it stay reachable from other branches or the reflog.`,
    fields: [{
      name: 'mode', label: 'Mode', type: 'select', value: 'mixed',
      options: [
        { value: 'soft', label: 'Soft: keep changes staged' },
        { value: 'mixed', label: 'Mixed: keep changes, unstaged' },
        { value: 'hard', label: 'Hard: throw away all uncommitted changes' },
      ],
    }],
    confirm: 'Reset',
    danger: true,
  });
  if (!v) return;
  if (v.mode === 'hard' && state.status.files.length
    && !await confirmDialog('Discard uncommitted changes?', `${state.status.files.length} changed file(s) will be lost. This can't be undone.`, { confirm: 'Discard and reset', danger: true })) return;
  act('reset', { target, mode: v.mode }, { label: `Reset ${cur} (${v.mode}) to ${label}` });
}

async function rebaseOnto(target, label) {
  const cur = curBranch();
  if (!cur) return toast('Check out a branch first');
  if (await confirmDialog(`Rebase ${cur} onto ${label}?`, `Rewrites <b>${esc(cur)}</b>'s commits on top of <code>${esc(label)}</code>. If it was already pushed you'll need a force push.`, { confirm: 'Rebase' })) {
    act('rebase', { onto: target }, { label: `Rebase ${cur} onto ${label}` });
  }
}

function mergeInto(target, label) {
  const cur = curBranch();
  if (!cur) return toast('Check out a branch first');
  act('merge', { target }, { label: `Merge ${label} into ${cur}` });
}

async function deleteBranch(b) {
  const v = await dialog({
    title: `Delete branch ${b.name}?`,
    message: b.upstream ? `Only the local branch. <code>${esc(b.upstream)}</code> on the remote stays.` : 'This branch has no upstream; unmerged commits on it will only be in the reflog.',
    fields: [{ name: 'force', type: 'checkbox', label: 'Delete even if it isn’t merged', value: false }],
    confirm: 'Delete',
    danger: true,
  });
  if (v) act('branchDelete', { name: b.name, force: v.force }, { label: `Delete branch ${b.name}` });
}

async function renameBranch(b) {
  const v = await dialog({ title: `Rename ${b.name}`, fields: [{ name: 'to', label: 'New name', value: b.name }], confirm: 'Rename' });
  if (v?.to.trim() && v.to.trim() !== b.name) act('branchRename', { from: b.name, to: v.to.trim() }, { label: `Rename ${b.name} → ${v.to.trim()}` });
}

async function stashChanges() {
  const v = await dialog({
    title: 'Stash changes',
    fields: [
      { name: 'message', label: 'Message (optional)', placeholder: 'what were you doing?' },
      { name: 'untracked', type: 'checkbox', label: 'Include untracked files', value: true },
    ],
    confirm: 'Stash',
  });
  if (v) act('stashPush', { message: v.message, untracked: v.untracked }, { label: 'Stash changes' });
}

async function pushBranch(name, { force = false } = {}) {
  if (force && !await confirmDialog(`Force push ${name}?`, 'Overwrites the remote branch with yours (<code>--force-with-lease</code>: refuses if someone else pushed since your last fetch).', { confirm: 'Force push', danger: true })) return;
  act('push', { branch: name, force }, { label: `${force ? 'Force push' : 'Push'} ${name}` });
}

async function stopServer() {
  const others = (state.repo?.openRepos || 1) - 1;
  const alsoOthers = others > 0 ? ` It's also showing ${others} other repo${others > 1 ? 's' : ''}, which stop${others > 1 ? '' : 's'} too.` : '';
  if (!await confirmDialog('Stop the gittree server?', `This page stops working until you start it again (Git tree action, or <code>node gittree.mjs</code>).${alsoOthers}`, { confirm: 'Stop server', danger: true })) return;
  try {
    await fetch('api/action', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gittree-token': TOKEN }, body: JSON.stringify({ op: 'shutdown' }) });
  } catch { /* it's going away */ }
  showStopped();
}

let events = null;
function showStopped() {
  state.stopped = true;
  events?.close();
  $('live').classList.remove('on');
  $('stopped').hidden = false;
}

// ---------- context menus ----------
const ro = (items) => (READONLY ? items.filter((it) => it === 'sep' || it.heading || it.safe) : items);

function commitMenu(c, x, y) {
  if (c.wip) return wipMenu(x, y);
  const cur = curBranch();
  const refs = state.refsByHash.get(c.h) || [];
  const locals = refs.filter((r) => r.kind === 'branch' && !r.current);
  const localNames = new Set(state.repo.branches.map((b) => b.name));
  // a remote branch whose local twin exists is checked out through the local one
  const remotes = refs.filter((r) => r.kind === 'remote' && !localNames.has(r.name.slice(r.name.indexOf('/') + 1)));
  const named = refs.find((r) => r.kind === 'branch' || r.kind === 'remote');
  const label = named ? named.name : short(c.h);
  const isHead = c.h === state.repo?.head?.hash;
  openMenu(x, y, ro([
    { heading: `${short(c.h)} · ${c.s}` },
    ...locals.map((b) => ({ label: `Checkout ${b.name}`, action: () => act('checkout', { target: b.name }, { label: `Checkout ${b.name}` }) })),
    ...remotes.map((r) => ({ label: `Checkout ${r.name} as local branch`, action: () => act('checkout', { target: r.name }, { label: `Checkout ${r.name}` }) })),
    !isHead && { label: 'Checkout this commit (detached)', action: () => act('checkout', { target: c.h }, { label: `Checkout ${short(c.h)}` }) },
    'sep',
    { label: 'New branch here…', action: () => newBranchAt(c.h, short(c.h)) },
    { label: 'New tag here…', action: () => newTagAt(c.h, short(c.h)) },
    'sep',
    cur && !isHead && { label: `Merge into ${cur}`, action: () => mergeInto(named?.kind === 'branch' || named?.kind === 'remote' ? named.name : c.h, label) },
    cur && !isHead && { label: `Rebase ${cur} onto this`, action: () => rebaseOnto(c.h, label) },
    cur && !isHead && { label: `Cherry-pick onto ${cur}`, action: () => act('cherryPick', { hash: c.h }, { label: `Cherry-pick ${short(c.h)}` }) },
    { label: 'Revert this commit', action: () => act('revert', { hash: c.h }, { label: `Revert ${short(c.h)}` }) },
    !isHead && { label: `Reset ${cur || 'HEAD'} to here…`, danger: true, action: () => resetTo(c.h, short(c.h)) },
    'sep',
    { label: 'Copy hash', hint: short(c.h), safe: true, action: () => copy(c.h) },
    { label: 'Copy message', safe: true, action: () => copy(c.s) },
  ]));
}

function wipMenu(x, y) {
  openMenu(x, y, ro([
    { heading: 'Uncommitted changes' },
    { label: 'Commit…', action: () => select('WIP', { focusCommit: true }) },
    { label: 'Stage all', action: () => act('stageAll', {}, { label: 'Stage all' }) },
    { label: 'Unstage all', action: () => act('unstageAll', {}, { label: 'Unstage all' }) },
    { label: 'Stash changes…', action: stashChanges },
  ]));
}

function branchMenu(b, x, y) {
  const cur = curBranch();
  const isCur = b.current;
  openMenu(x, y, ro([
    { heading: b.name },
    !isCur && { label: `Checkout ${b.name}`, action: () => act('checkout', { target: b.name }, { label: `Checkout ${b.name}` }) },
    !isCur && cur && { label: `Merge ${b.name} into ${cur}`, action: () => mergeInto(b.name, b.name) },
    !isCur && cur && { label: `Rebase ${cur} onto ${b.name}`, action: () => rebaseOnto(b.name, b.name) },
    'sep',
    isCur && b.upstream && { label: 'Pull', hint: b.behind ? `↓${b.behind}` : '', action: () => act('pull', {}, { label: `Pull ${b.name}` }) },
    { label: b.upstream ? 'Push' : 'Push and set upstream', hint: b.ahead ? `↑${b.ahead}` : '', action: () => pushBranch(b.name) },
    b.upstream && { label: 'Force push (with lease)…', danger: true, action: () => pushBranch(b.name, { force: true }) },
    'sep',
    { label: 'New branch from here…', action: () => newBranchAt(b.name, b.name) },
    { label: 'Rename…', action: () => renameBranch(b) },
    !isCur && { label: 'Delete…', danger: true, action: () => deleteBranch(b) },
    'sep',
    { label: 'Show only this branch', safe: true, action: () => setScope('ref', b.ref) },
    { label: 'Copy name', safe: true, action: () => copy(b.name) },
  ]));
}

function remoteMenu(r, x, y) {
  const cur = curBranch();
  openMenu(x, y, ro([
    { heading: r.name },
    { label: 'Checkout as local branch', action: () => act('checkout', { target: r.name }, { label: `Checkout ${r.name}` }) },
    cur && { label: `Merge into ${cur}`, action: () => mergeInto(r.name, r.name) },
    cur && { label: `Rebase ${cur} onto ${r.name}`, action: () => rebaseOnto(r.name, r.name) },
    { label: 'New branch from here…', action: () => newBranchAt(r.name, r.name) },
    'sep',
    {
      label: 'Delete from remote…', danger: true,
      action: async () => {
        if (await confirmDialog(`Delete ${r.name} from the remote?`, 'Removes the branch on the server for everyone. Local branches are untouched.', { confirm: 'Delete remote branch', danger: true })) {
          act('remoteBranchDelete', { name: r.name }, { label: `Delete ${r.name}` });
        }
      },
    },
    'sep',
    { label: 'Show only this branch', safe: true, action: () => setScope('ref', r.ref) },
    { label: 'Copy name', safe: true, action: () => copy(r.name) },
  ]));
}

function tagMenu(t, x, y) {
  openMenu(x, y, ro([
    { heading: `tag ${t.name}` },
    { label: 'Checkout (detached)', action: () => act('checkout', { target: t.ref }, { label: `Checkout ${t.name}` }) },
    { label: 'New branch from here…', action: () => newBranchAt(t.ref, t.name) },
    { label: 'Push tag to remote', action: () => act('tagPush', { name: t.name }, { label: `Push tag ${t.name}` }) },
    {
      label: 'Delete tag…', danger: true,
      action: async () => {
        if (await confirmDialog(`Delete tag ${t.name}?`, 'Deletes the local tag only. A pushed tag stays on the remote.', { confirm: 'Delete tag', danger: true })) {
          act('tagDelete', { name: t.name }, { label: `Delete tag ${t.name}` });
        }
      },
    },
    'sep',
    { label: 'Show only this tag', safe: true, action: () => setScope('ref', t.ref) },
    { label: 'Copy name', safe: true, action: () => copy(t.name) },
  ]));
}

function stashMenu(s, x, y) {
  openMenu(x, y, ro([
    { heading: s.name },
    { label: 'View', safe: true, action: () => { state.selected = s.hash; showDetails(s.hash); render(true); } },
    { label: 'Apply', action: () => act('stashApply', { name: s.name }, { label: `Apply ${s.name}` }) },
    { label: 'Pop (apply and drop)', action: () => act('stashPop', { name: s.name }, { label: `Pop ${s.name}` }) },
    {
      label: 'Drop…', danger: true,
      action: async () => {
        if (await confirmDialog(`Drop ${s.name}?`, `“${esc(s.subject)}” will be deleted.`, { confirm: 'Drop stash', danger: true })) {
          act('stashDrop', { name: s.name }, { label: `Drop ${s.name}` });
        }
      },
    },
  ]));
}

function worktreeMenu(w, x, y) {
  openMenu(x, y, [
    { heading: w.path },
    w.hash && { label: 'Jump to its commit', safe: true, action: () => jumpTo(w.hash) },
    { label: 'Copy path', safe: true, action: () => copy(w.path) },
  ]);
}

// ---------- command palette ----------
function branchPicker(title, run, { includeRemotes = true, excludeCurrent = true } = {}) {
  const repo = state.repo;
  const items = [
    ...repo.branches.filter((b) => !(excludeCurrent && b.current)).map((b) => ({ label: b.name, hint: relDate(b.date), run: () => run(b.name) })),
    ...(includeRemotes ? repo.remotes.map((r) => ({ label: r.name, hint: 'remote', run: () => run(r.name) })) : []),
  ];
  palette({ placeholder: title, items });
}

function openPalette() {
  if (!state.repo) return;
  closeMenu();
  const cur = curBranch();
  const b = curBranchInfo();
  const w = (it) => (READONLY ? null : it);
  const items = [
    w({ label: 'Fetch all remotes', hint: 'fetch --all --prune', keywords: 'update', run: () => act('fetch', {}, { label: 'Fetch' }) }),
    w(cur && { label: `Pull ${cur}`, hint: 'fast-forward only', run: () => act('pull', {}, { label: `Pull ${cur}` }) }),
    w(cur && { label: `Pull ${cur} (rebase)`, hint: 'pull --rebase', run: () => act('pull', { mode: 'rebase' }, { label: `Pull --rebase ${cur}` }) }),
    w(cur && { label: `Pull ${cur} (merge)`, hint: 'pull --no-rebase', run: () => act('pull', { mode: 'merge' }, { label: `Pull --no-rebase ${cur}` }) }),
    w(cur && { label: `Push ${cur}`, hint: b?.upstream ? '' : 'sets upstream', run: () => pushBranch(cur) }),
    w(cur && b?.upstream && { label: `Force push ${cur} (with lease)…`, danger: true, run: () => pushBranch(cur, { force: true }) }),
    w({ label: 'Checkout branch…', keywords: 'switch', run: () => branchPicker('Checkout branch…', (n) => act('checkout', { target: n }, { label: `Checkout ${n}` })) }),
    w({ label: 'New branch from HEAD…', keywords: 'create', run: () => newBranchAt('HEAD', cur || short(state.repo.head.hash)) }),
    w(cur && { label: `Merge branch into ${cur}…`, run: () => branchPicker(`Merge into ${cur}…`, (n) => mergeInto(n, n)) }),
    w(cur && { label: `Rebase ${cur} onto…`, run: () => branchPicker(`Rebase ${cur} onto…`, (n) => rebaseOnto(n, n)) }),
    w({ label: 'Commit…', keywords: 'save', run: () => select('WIP', { focusCommit: true }) }),
    w({ label: 'Stash changes…', run: stashChanges }),
    w({ label: 'Stage all changes', keywords: 'add', run: () => act('stageAll', {}, { label: 'Stage all' }) }),
    w({ label: 'Unstage all changes', run: () => act('unstageAll', {}, { label: 'Unstage all' }) }),
    ...(state.repo.repos || []).filter((r) => r.id !== state.repo.id).map((r) => ({
      label: `Switch to ${r.name}`, hint: parentDir(r.root), keywords: 'repo project open', run: () => goRepo(r.id),
    })),
    { label: 'Show all branches', run: () => setScope('all') },
    { label: 'Show local branches', run: () => setScope('local') },
    { label: 'Show current branch only', run: () => setScope('head') },
    { label: 'Toggle sidebar', hint: 'b', run: () => setSidebar(!state.sidebarOpen) },
    { label: 'Toggle output log', hint: 'o', run: () => openLog() },
    ...THEMES.map((t) => ({
      label: `Theme: ${t}`, hint: state.theme === t ? 'current' : (t === 'system' ? 'follow the browser' : ''),
      keywords: 'appearance color mode dark light', run: () => setTheme(t),
    })),
    { label: 'Reload', hint: 'r', run: () => loadAll({ keepCount: true }) },
    w({ label: 'Run a git command…', hint: '> args', keywords: 'console terminal raw', run: () => setTimeout(() => openPaletteWith('> '), 0) }),
    { label: 'Stop gittree server', danger: true, keywords: 'quit exit shutdown close', run: stopServer },
  ].filter(Boolean);
  palette({
    placeholder: READONLY ? 'Type a command…' : 'Type a command, or "> status" to run git',
    items,
    extra: READONLY ? null : rawItem,
  });
}

function rawItem(q) {
  const m = /^\s*(?:>|git\s)\s*(.*)$/.exec(q);
  if (!m || !m[1].trim()) return [];
  const argv = splitArgs(m[1].trim().replace(/^git\s+/, ''));
  return [{ label: `Run: git ${m[1].trim().replace(/^git\s+/, '')}`, hint: 'Enter', run: () => runRaw(argv) }];
}

function openPaletteWith(text) {
  openPalette();
  const input = document.querySelector('.palette-input');
  if (input) { input.value = text; input.dispatchEvent(new Event('input')); }
}

async function runRaw(argv) {
  const res = await act('raw', { argv }, { label: `git ${argv.join(' ')}` });
  if (res) openLog(true);
}

// ---------- data loading ----------
function logUrl(skip, limit) {
  const p = new URLSearchParams({ scope: state.scope, skip, limit });
  if (state.scope === 'ref') p.set('ref', state.ref);
  return `api/log?${p}`;
}

async function loadAll({ keepCount = false } = {}) {
  if (state.stopped) return;
  const limit = keepCount ? Math.min(5000, Math.max(PAGE, state.commits.length)) : PAGE;
  try {
    const [repo, log, status] = await Promise.all([api('api/repo'), api(logUrl(0, limit)), api('api/status')]);
    state.repo = repo;
    state.commits = log.commits;
    state.hasMore = log.hasMore;
    state.status = status;
    if (state.scope === 'ref' && !allRefs().some((r) => r.ref === state.ref)) {
      setScope('all'); // the filtered branch was deleted
      return;
    }
    rebuild();
    if (state.selected === 'WIP') showDetails('WIP', { quiet: true });
  } catch (e) {
    toast(`Error: ${e.message}`);
  }
}

async function loadMore() {
  if (state.loading || !state.hasMore) return;
  state.loading = true;
  try {
    const log = await api(logUrl(state.commits.length, PAGE));
    const seen = new Set(state.commits.map((c) => c.h));
    state.commits.push(...log.commits.filter((c) => !seen.has(c.h)));
    state.hasMore = log.hasMore;
    rebuild({ keepScroll: true });
  } catch (e) {
    toast(`Error: ${e.message}`);
  } finally {
    state.loading = false;
  }
}

async function refreshStatus() {
  if (state.stopped) return;
  try {
    const status = await api('api/status');
    const before = JSON.stringify(state.status);
    state.status = status;
    if (JSON.stringify(status) !== before) {
      rebuild({ keepScroll: true });
      if (state.selected === 'WIP') showDetails('WIP', { quiet: true });
    }
  } catch { /* transient */ }
}

const allRefs = () => (state.repo ? [...state.repo.branches, ...state.repo.remotes, ...state.repo.tags] : []);

// ---------- graph layout ----------
function scopeShowsHead() {
  if (state.scope !== 'ref') return true;
  const b = state.repo?.branches.find((x) => x.ref === state.ref);
  return !!b && b.current;
}

function computeLayout() {
  const list = [];
  const head = state.repo?.head?.hash;
  const files = state.status?.files || [];
  if (files.length && head && scopeShowsHead()) {
    list.push({ h: 'WIP', p: [head], s: wipSummary(files), an: '', ae: '', at: 0, wip: true });
  }
  list.push(...state.commits);

  const lanes = [];
  const colors = [];
  let colorN = 0;
  let maxL = 1;
  const rows = [];
  const free = (from) => {
    for (let k = from; k < lanes.length; k++) if (lanes[k] == null) return k;
    return lanes.length;
  };

  for (const c of list) {
    const before = lanes.slice();
    const beforeC = colors.slice();
    let i = lanes.indexOf(c.h);
    if (i === -1) { // a branch tip: start a new lane
      i = free(0);
      lanes[i] = c.h;
      colors[i] = colorN++ % COLORS.length;
    }
    const color = colors[i];
    const conv = [];
    for (let j = 0; j < lanes.length; j++) if (j !== i && lanes[j] === c.h) conv.push(j);

    const parentLanes = [];
    if (c.p.length === 0) {
      lanes[i] = null;
    } else {
      const k0 = lanes.indexOf(c.p[0]);
      if (k0 !== -1 && k0 !== i) { lanes[i] = null; parentLanes.push(k0); } // first parent already drawn elsewhere
      else { lanes[i] = c.p[0]; parentLanes.push(i); }
      for (let n = 1; n < c.p.length; n++) {
        let k = lanes.indexOf(c.p[n]);
        if (k === -1) {
          k = free(i + 1);
          lanes[k] = c.p[n];
          colors[k] = colorN++ % COLORS.length;
        }
        parentLanes.push(k);
      }
    }
    for (const j of conv) lanes[j] = null;
    while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
    colors.length = Math.max(lanes.length, 0);

    maxL = Math.max(maxL, before.length, lanes.length, i + 1);
    rows.push({ c, lane: i, color, before, beforeC, after: lanes.slice(), afterC: colors.slice(), parentLanes });
  }
  state.rows = rows;
  state.rowIndex = new Map(rows.map((r, idx) => [r.c.h, idx]));
  const shown = Math.min(maxL, MAX_LANES_SHOWN);
  document.documentElement.style.setProperty('--graph-w', `${GRAPH_PAD * 2 + shown * LANE_W}px`);
  state.graphW = GRAPH_PAD * 2 + shown * LANE_W;
}

function wipSummary(files) {
  const staged = files.filter((f) => f.x !== ' ' && f.x !== '?').length;
  const untracked = files.filter((f) => f.x === '?').length;
  const changed = files.length - untracked;
  const parts = [];
  if (changed) parts.push(`${changed} changed`);
  if (staged) parts.push(`${staged} staged`);
  if (untracked) parts.push(`${untracked} untracked`);
  return `Uncommitted changes (${parts.join(', ')})`;
}

const lx = (j) => GRAPH_PAD + j * LANE_W + LANE_W / 2;

function seg(x1, y1, x2, y2, col, dashed) {
  const d = x1 === x2
    ? `M${x1} ${y1}V${y2}`
    : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
  return `<path d="${d}" stroke="${col}"${dashed ? ' stroke-dasharray="2 3"' : ''}/>`;
}

function rowSvg(r) {
  const mid = ROW_H / 2;
  const xi = lx(r.lane);
  const h = r.c.h;
  let out = '';
  r.before.forEach((v, j) => {
    if (v == null) return;
    const col = COLORS[r.beforeC[j]];
    out += v === h ? seg(lx(j), 0, xi, mid, col) : seg(lx(j), 0, lx(j), mid, col);
  });
  r.after.forEach((v, k) => {
    if (v == null) return;
    const col = COLORS[r.afterC[k]];
    if (r.before[k] === v && v !== h) out += seg(lx(k), mid, lx(k), ROW_H, col);
    if (r.parentLanes.includes(k)) out += seg(xi, mid, lx(k), ROW_H, col, r.c.wip);
  });
  const col = COLORS[r.color];
  let node;
  if (r.c.wip) {
    node = `<circle cx="${xi}" cy="${mid}" r="4" fill="var(--bg)" stroke="${col}" stroke-width="1.6" stroke-dasharray="2 2"/>`;
  } else if (h === state.repo?.head?.hash) {
    node = `<circle cx="${xi}" cy="${mid}" r="6" fill="var(--bg)" stroke="${col}" stroke-width="2"/><circle cx="${xi}" cy="${mid}" r="3" fill="${col}"/>`;
  } else if (r.c.p.length > 1) {
    node = `<circle cx="${xi}" cy="${mid}" r="4" fill="var(--bg)" stroke="${col}" stroke-width="2"/>`;
  } else {
    node = `<circle cx="${xi}" cy="${mid}" r="4" fill="${col}" stroke="var(--bg)" stroke-width="1.5"/>`;
  }
  return `<svg width="${state.graphW}" height="${ROW_H}" fill="none" stroke-width="2">${out}${node}</svg>`;
}

// ---------- refs ----------
function buildRefsByHash() {
  const m = new Map();
  const add = (h, x) => { if (!m.has(h)) m.set(h, []); m.get(h).push(x); };
  const repo = state.repo;
  if (!repo) return m;
  const remoteAt = new Map(repo.remotes.map((r) => [r.name, r.hash]));
  const absorbed = new Set();
  for (const b of repo.branches) {
    const merged = b.upstream && remoteAt.get(b.upstream) === b.hash ? b.upstream : null;
    if (merged) absorbed.add(merged);
    add(b.hash, { kind: 'branch', name: b.name, current: b.current, remote: merged ? merged.slice(0, merged.indexOf('/')) : null, ref: b.ref });
  }
  for (const r of repo.remotes) if (!absorbed.has(r.name)) add(r.hash, { kind: 'remote', name: r.name, ref: r.ref });
  for (const t of repo.tags) add(t.hash, { kind: 'tag', name: t.name, ref: t.ref });
  if (repo.head.detached) add(repo.head.hash, { kind: 'head', name: 'HEAD' });
  for (const list of m.values()) {
    const rank = (x) => (x.current ? 0 : x.kind === 'head' ? 1 : x.kind === 'branch' ? 2 : x.kind === 'remote' ? 3 : 4);
    list.sort((a, b) => rank(a) - rank(b));
  }
  return m;
}

function refPill(x, color) {
  const style = `style="--rc:${color}"`;
  if (x.kind === 'tag') return `<span class="ref tag" title="tag ${esc(x.name)}">${ICON.tag}${esc(x.name)}</span>`;
  if (x.kind === 'head') return `<span class="ref headless head" ${style} title="detached HEAD">HEAD</span>`;
  if (x.kind === 'remote') return `<span class="ref remote-only" ${style} title="${esc(x.name)}">${esc(x.name)}</span>`;
  const remote = x.remote ? ` <span class="remote">${esc(x.remote)}</span>` : '';
  const title = `${x.current ? 'HEAD → ' : ''}${x.name}${x.remote ? ` (in sync with ${x.remote})` : ''}`;
  return `<span class="ref${x.current ? ' head' : ''}" ${style} title="${esc(title)}">${esc(x.name)}${remote}</span>`;
}

function refsHtml(hash, color, max = 3) {
  const list = state.refsByHash.get(hash);
  if (!list) return '';
  const shown = list.slice(0, max).map((x) => refPill(x, color)).join('');
  const more = list.length > max
    ? `<span class="ref tag" title="${esc(list.slice(max).map((x) => x.name).join(', '))}">+${list.length - max}</span>`
    : '';
  return shown + more;
}

// ---------- rendering ----------
function rebuild({ keepScroll = true } = {}) {
  state.refsByHash = buildRefsByHash();
  computeLayout();
  applySearch(false);
  renderHeader();
  renderBanner();
  renderSidebar();
  if (!keepScroll) $('scroller').scrollTop = 0;
  render(true);
  const empty = $('empty');
  empty.hidden = state.rows.length > 0;
  if (!state.rows.length) empty.textContent = 'No commits yet.';
}

function render(force = false) {
  const sc = $('scroller');
  const total = state.rows.length;
  $('spacerY').style.height = `${total * ROW_H}px`;
  const start = Math.max(0, Math.floor(sc.scrollTop / ROW_H) - 20);
  const end = Math.min(total, Math.ceil((sc.scrollTop + sc.clientHeight) / ROW_H) + 20);
  if (!force && start === rendered.start && end === rendered.end) return;
  rendered = { start, end };
  const rowsEl = $('rows');
  rowsEl.style.transform = `translateY(${start * ROW_H}px)`;
  let html = '';
  for (let i = start; i < end; i++) html += rowHtml(state.rows[i], i);
  rowsEl.innerHTML = html;
  if (state.hasMore && end > total - 60) loadMore();
}

function rowHtml(r, idx) {
  const c = r.c;
  const cls = ['row'];
  if (c.h === state.selected) cls.push('sel');
  if (c.wip) cls.push('wip');
  if (c.h === state.repo?.head?.hash) cls.push('head-row');
  if (state.search && !c.wip) cls.push(state.matchSet.has(c.h) ? 'match' : 'dim');
  return `<div class="${cls.join(' ')}" data-i="${idx}">${rowSvg(r)}`
    + `<div class="cell msg">${c.wip ? '' : refsHtml(c.h, COLORS[r.color])}<span class="msg-text" title="${esc(c.s)}">${esc(c.s)}</span></div>`
    + `<div class="cell author" title="${esc(c.ae)}">${esc(c.an)}</div>`
    + `<div class="cell date" title="${esc(absDate(c.at))}">${esc(relDate(c.at))}</div>`
    + `<div class="cell hash">${c.wip ? '' : short(c.h)}</div></div>`;
}

function renderHeader() {
  const repo = state.repo;
  if (!repo) return;
  $('repoName').textContent = repo.name;
  if ($('repoBtn')) $('repoBtn').title = `${repo.root}\nClick to switch repo`;
  else $('repoName').title = repo.root; // a running server still has the old page cached
  document.title = `${repo.name} · gittree`;
  const head = repo.head;
  const b = curBranchInfo();
  let html = '';
  if (head.branch) {
    html = `${ICON.branch}<b>${esc(head.branch)}</b>`;
    if (b?.ahead) html += `<span class="badge ahead" title="ahead of ${esc(b.upstream)}">↑${b.ahead}</span>`;
    if (b?.behind) html += `<span class="badge behind" title="behind ${esc(b.upstream)}">↓${b.behind}</span>`;
    if (b?.gone) html += '<span class="badge gone" title="upstream branch was deleted">gone</span>';
    if (b && !b.upstream) html += '<span class="badge" title="no upstream branch">local</span>';
  } else if (head.hash) {
    html = `${ICON.branch}detached at <b>${short(head.hash)}</b>`;
  }
  $('headPill').innerHTML = html;
  $('pullCount').textContent = b?.behind ? String(b.behind) : '';
  $('pushCount').textContent = b?.ahead ? String(b.ahead) : '';
  $('btnPush').title = !b ? 'Check out a branch to push' : b.upstream ? `Push ${b.name} to ${b.upstream}` : `Push ${b.name} and set its upstream`;
  $('btnPull').title = !b?.upstream ? 'Current branch has no upstream to pull from' : `Pull ${b.upstream} into ${b.name} (fast-forward only)`;

  const sel = $('scope');
  const refOpt = sel.querySelector('option[data-ref]');
  if (state.scope === 'ref') {
    const name = allRefs().find((r) => r.ref === state.ref)?.name || state.ref;
    const opt = refOpt || document.createElement('option');
    opt.dataset.ref = '1';
    opt.value = 'ref';
    opt.textContent = `Only: ${name}`;
    if (!refOpt) sel.appendChild(opt);
  } else if (refOpt) refOpt.remove();
  sel.value = state.scope;
}

function renderBanner() {
  const st = state.repo?.state || state.status?.state;
  const el = $('banner');
  if (!st?.op) { el.hidden = true; return; }
  const names = { merge: 'Merge', rebase: 'Rebase', 'cherry-pick': 'Cherry-pick', revert: 'Revert' };
  const n = st.conflicts.length;
  const files = n ? `<span class="files" title="${esc(st.conflicts.join('\n'))}">${esc(st.conflicts.join(', '))}</span>` : '<span class="files">no conflicts left</span>';
  const btns = READONLY ? '' : [
    `<button class="btn btn-sm" data-seq="continue"${n ? ' disabled title="Resolve and stage the conflicted files first"' : ''}>Continue</button>`,
    st.op === 'rebase' ? '<button class="btn btn-sm" data-seq="skip">Skip commit</button>' : '',
    '<button class="btn btn-sm btn-danger" data-seq="abort">Abort</button>',
  ].join('');
  el.innerHTML = `<b>${names[st.op] || st.op} in progress</b><span>${n ? `${n} conflicted file${n > 1 ? 's' : ''}:` : ''}</span>${files}${btns}`;
  el.hidden = false;
}

function sbSection(key, title, count, body) {
  const collapsed = state.collapsed[key] ? ' collapsed' : '';
  return `<div class="sb-section${collapsed}" data-key="${key}"><button class="sb-head" data-toggle="${key}">${ICON.chev}${esc(title)}<span class="count">${count}</span></button><div class="sb-list">${body}</div></div>`;
}

const moreBtn = '<button class="sb-more" data-more title="Actions">⋯</button>';

function renderSidebar() {
  const repo = state.repo;
  if (!repo) return;
  const norm = (p) => (p || '').replace(/\\/g, '/').toLowerCase();
  const thisWt = norm(repo.root);
  const branches = [...repo.branches].sort((a, b) => (b.current - a.current) || (b.date - a.date));
  const bHtml = branches.map((b) => {
    const badges = [];
    if (b.ahead) badges.push(`<span class="badge ahead" title="${b.ahead} ahead of ${esc(b.upstream)}">↑${b.ahead}</span>`);
    if (b.behind) badges.push(`<span class="badge behind" title="${b.behind} behind ${esc(b.upstream)}">↓${b.behind}</span>`);
    if (b.gone) badges.push('<span class="badge gone" title="upstream was deleted">gone</span>');
    if (b.worktree && norm(b.worktree) !== thisWt) badges.push(`<span class="badge wt" title="checked out in worktree ${esc(b.worktree)}">${ICON.folder}</span>`);
    const tip = `${b.name}\n${b.upstream ? `tracks ${b.upstream}` : 'no upstream'}\n${relDate(b.date)} · ${b.subject}\nRight-click for actions`;
    return `<div class="sb-item${b.current ? ' current' : ''}" data-kind="branch" data-name="${esc(b.name)}" data-hash="${b.hash}" data-ref="${esc(b.ref)}" title="${esc(tip)}"><span class="dot"></span><span class="sb-name">${esc(b.name)}</span>${badges.join('')}<button class="sb-filter" data-filter="${esc(b.ref)}" title="Show only this branch">${ICON.filter}</button>${moreBtn}</div>`;
  }).join('') || '<div class="sb-empty">none</div>';

  const groups = new Map();
  for (const r of repo.remotes) {
    const remote = r.name.slice(0, r.name.indexOf('/'));
    if (!groups.has(remote)) groups.set(remote, []);
    groups.get(remote).push(r);
  }
  let rHtml = '';
  for (const [remote, list] of groups) {
    rHtml += `<div class="sb-group">${esc(remote)}</div>`;
    rHtml += list.map((r) => `<div class="sb-item" data-kind="remote" data-name="${esc(r.name)}" data-hash="${r.hash}" data-ref="${esc(r.ref)}" title="${esc(`${r.name}\n${relDate(r.date)} · ${r.subject}`)}"><span class="dot"></span><span class="sb-name">${esc(r.name.slice(remote.length + 1))}</span><span class="sb-sub">${esc(relDate(r.date))}</span><button class="sb-filter" data-filter="${esc(r.ref)}" title="Show only this branch">${ICON.filter}</button>${moreBtn}</div>`).join('');
  }

  const tHtml = repo.tags.map((t) => `<div class="sb-item" data-kind="tag" data-name="${esc(t.name)}" data-hash="${t.hash}" data-ref="${esc(t.ref)}" title="${esc(t.subject)}"><span class="dot"></span><span class="sb-name">${esc(t.name)}</span><span class="sb-sub">${esc(relDate(t.date))}</span>${moreBtn}</div>`).join('') || '<div class="sb-empty">none</div>';

  const sHtml = repo.stashes.map((s) => `<div class="sb-item" data-kind="stash" data-name="${esc(s.name)}" data-stash="${s.hash}" title="${esc(s.subject)}"><span class="dot"></span><span class="sb-name">${esc(s.subject.replace(/^(WIP on|On) [^:]+: /, ''))}</span><span class="sb-sub">${esc(relDate(s.date))}</span>${moreBtn}</div>`).join('');

  const wHtml = repo.worktrees.map((w, i) => {
    const base = w.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
    const label = w.branch || (w.hash ? `detached ${short(w.hash)}` : '');
    return `<div class="sb-item${w.current ? ' current' : ''}" data-kind="worktree" data-i="${i}" data-hash="${w.hash || ''}" title="${esc(w.path)}"><span class="dot"></span><span class="sb-name">${esc(base)}</span><span class="sb-sub">${esc(label)}</span>${moreBtn}</div>`;
  }).join('');

  let html = sbSection('branches', 'Branches', repo.branches.length, bHtml);
  if (repo.remotes.length) html += sbSection('remotes', 'Remotes', repo.remotes.length, rHtml);
  html += sbSection('tags', 'Tags', repo.tags.length, tHtml);
  if (repo.stashes.length) html += sbSection('stashes', 'Stashes', repo.stashes.length, sHtml);
  if (repo.worktrees.length > 1) html += sbSection('worktrees', 'Worktrees', repo.worktrees.length, wHtml);
  $('sidebar').innerHTML = html;
}

function sidebarMenu(item, x, y) {
  const repo = state.repo;
  const name = item.dataset.name;
  switch (item.dataset.kind) {
    case 'branch': { const b = repo.branches.find((v) => v.name === name); if (b) branchMenu(b, x, y); break; }
    case 'remote': { const r = repo.remotes.find((v) => v.name === name); if (r) remoteMenu(r, x, y); break; }
    case 'tag': { const t = repo.tags.find((v) => v.name === name); if (t) tagMenu(t, x, y); break; }
    case 'stash': { const s = repo.stashes.find((v) => v.name === name); if (s) stashMenu(s, x, y); break; }
    case 'worktree': { const w = repo.worktrees[Number(item.dataset.i)]; if (w) worktreeMenu(w, x, y); break; }
    default:
  }
}

function setSidebar(open) {
  state.sidebarOpen = open;
  $('layout').classList.toggle('no-sidebar', !open);
  if (window.innerWidth > 980) store.set('sidebar', open);
}

// ---------- selection & details ----------
function select(hash, { scroll = true, details = true, focusCommit = false } = {}) {
  state.selected = hash;
  render(true);
  if (scroll) scrollToHash(hash);
  if (details) showDetails(hash).then(() => { if (focusCommit) $('details').querySelector('#commitMsg')?.focus(); });
}

function scrollToHash(hash) {
  const idx = state.rowIndex.get(hash);
  if (idx == null) return;
  const sc = $('scroller');
  const top = idx * ROW_H;
  if (top < sc.scrollTop + ROW_H || top > sc.scrollTop + sc.clientHeight - ROW_H * 2) {
    sc.scrollTop = Math.max(0, top - sc.clientHeight / 3);
  }
}

function jumpTo(hash, ref) {
  if (!hash) return;
  if (state.rowIndex.has(hash)) { select(hash); return; }
  if (ref) { setScope('ref', ref).then(() => select(hash)); return; }
  showDetails(hash);
}

async function setScope(scope, ref = null) {
  state.scope = scope;
  state.ref = ref;
  if (scope !== 'ref') store.set('scope', scope);
  state.commits = [];
  await loadAll();
  $('scroller').scrollTop = 0;
  render(true);
}

function closeDetails() {
  $('details').hidden = true;
  state.selected = null;
  state.detailToken++;
  render(true);
}

async function showDetails(hash, { quiet = false } = {}) {
  const det = $('details');
  const token = ++state.detailToken;
  if (!quiet) state.openFiles = new Set();
  det.hidden = false;
  if (!quiet) det.innerHTML = '<div class="d-head"><span class="d-title muted">Loading…</span></div>';
  try {
    if (hash === 'WIP') {
      if (token !== state.detailToken) return;
      const draft = det.querySelector('#commitMsg');
      if (draft) state.commitDraft = draft.value;
      const hadFocus = document.activeElement?.id === 'commitMsg';
      renderWipDetails(state.status);
      if (hadFocus) det.querySelector('#commitMsg')?.focus();
    } else {
      const c = await api(`api/commit?hash=${encodeURIComponent(hash)}`);
      if (token !== state.detailToken) return;
      renderCommitDetails(c);
    }
    for (const key of state.openFiles) {
      const el = det.querySelector(`.file[data-key="${CSS.escape(key)}"]`);
      if (el) toggleDiff(el, true);
    }
  } catch (e) {
    if (token === state.detailToken) det.innerHTML = `<div class="d-head"><span class="d-title">Error</span><button class="icon-btn" data-close>${ICON.close}</button></div><div class="d-body muted">${esc(e.message)}</div>`;
  }
}

function fileRow(f, hash, { side = '', actions = '' } = {}) {
  const slash = f.path.lastIndexOf('/');
  const dir = slash >= 0 ? f.path.slice(0, slash + 1) : '';
  const name = f.path.slice(slash + 1);
  const from = f.oldPath && f.oldPath !== f.path ? `<span class="dir">${esc(f.oldPath)} → </span>` : '';
  const nums = f.binary ? '<span class="muted">bin</span>'
    : f.add != null ? `<span class="a">+${f.add}</span> <span class="d">−${f.del}</span>` : '';
  const key = `${hash}:${side}:${f.path}`;
  // direction:rtl on .fpath keeps the filename visible when long; the bdi stops punctuation flipping
  return `<div class="file" data-key="${esc(key)}" data-hash="${esc(hash)}" data-side="${side}" data-file="${esc(f.path)}" data-old="${esc(f.oldPath || '')}" title="${esc(f.oldPath ? `${f.oldPath} → ${f.path}` : f.path)}"><span class="fstat ${esc(f.status)}">${esc(f.status)}</span><span class="fpath"><bdi>${from}<span class="dir">${esc(dir)}</span>${esc(name)}</bdi></span>${actions ? `<span class="f-acts">${actions}</span>` : ''}<span class="fnum">${nums}</span></div>`;
}

function renderCommitDetails(c) {
  const [subject, ...rest] = c.message.split('\n');
  const body = rest.join('\n').trim();
  const row = state.rows[state.rowIndex.get(c.hash)];
  const color = row ? COLORS[row.color] : COLORS[0];
  const add = c.files.reduce((s, f) => s + (f.add || 0), 0);
  const del = c.files.reduce((s, f) => s + (f.del || 0), 0);
  const parents = c.parents.map((p) => `<a class="link mono" data-goto="${p}">${short(p)}</a>`).join(', ') || '<span class="muted">none (root commit)</span>';
  const contained = c.containedIn.length
    ? c.containedIn.slice(0, 12).map(esc).join(', ') + (c.containedIn.length > 12 ? ` <span class="muted">+${c.containedIn.length - 12} more</span>` : '')
    : '<span class="muted">no branch</span>';
  const committer = c.committer !== c.author || c.committerEmail !== c.email
    ? `<dt>Committer</dt><dd>${esc(c.committer)} <span class="muted">&lt;${esc(c.committerEmail)}&gt;</span></dd>` : '';
  const refs = refsHtml(c.hash, color, 99);
  $('details').innerHTML = `
    <div class="d-head"><span class="d-title mono">${c.hash.slice(0, 10)}</span><button class="copy" data-copy="${c.hash}">copy hash</button><button class="icon-btn" data-commit-menu="${c.hash}" title="Actions">⋯</button><button class="icon-btn" data-close title="Close (Esc)">${ICON.close}</button></div>
    <div class="d-body">
      <p class="d-subject">${esc(subject)}</p>
      ${refs ? `<div class="d-refs">${refs}</div>` : ''}
      ${body ? `<pre class="d-msg">${esc(body)}</pre>` : ''}
      <dl class="d-meta">
        <dt>Author</dt><dd>${esc(c.author)} <span class="muted">&lt;${esc(c.email)}&gt;</span></dd>
        <dt>Date</dt><dd>${esc(absDate(c.date))} <span class="muted">(${esc(relDate(c.date))})</span></dd>
        ${committer}
        <dt>Parents</dt><dd>${parents}</dd>
        <dt>Branches</dt><dd>${contained}</dd>
      </dl>
      <div class="d-section-title">Files changed (${c.files.length})${c.parents.length > 1 ? ' <span class="muted">vs first parent</span>' : ''}<span class="tot"><span style="color:var(--add)">+${add}</span> <span style="color:var(--del)">−${del}</span></span></div>
      <div class="files">${c.files.map((f) => fileRow(f, c.hash)).join('') || '<div class="file muted">No file changes</div>'}</div>
    </div>`;
}

function splitStatus(files) {
  const conflicts = [], staged = [], unstaged = [];
  for (const f of files) {
    if (f.x === 'U' || f.y === 'U' || (f.x === 'A' && f.y === 'A') || (f.x === 'D' && f.y === 'D')) { conflicts.push({ status: '!', path: f.path }); continue; }
    if (f.x === '?') { unstaged.push({ status: 'U', path: f.path, untracked: true }); continue; }
    if (f.x !== ' ') staged.push({ status: f.x, path: f.path, oldPath: f.oldPath });
    if (f.y !== ' ') unstaged.push({ status: f.y, path: f.path });
  }
  return { conflicts, staged, unstaged };
}

function renderWipDetails(st) {
  const { conflicts, staged, unstaged } = splitStatus(st.files);
  const branch = curBranch();
  const act1 = (k, label, title, danger = false) => `<button class="f-act${danger ? ' danger' : ''}" data-fact="${k}" title="${title}">${label}</button>`;
  const stageBtns = READONLY ? '' : act1('stage', '+', 'Stage') + act1('discard', '↺', 'Discard changes', true);
  const unstageBtns = READONLY ? '' : act1('unstage', '−', 'Unstage');
  const conflictBtns = READONLY ? '' : act1('stage', '✓', 'Mark resolved (stage)');
  const commitBox = READONLY ? '' : `
      <div class="commit-box">
        <textarea id="commitMsg" placeholder="Commit message (Ctrl/⌘+Enter to commit)">${esc(state.commitDraft)}</textarea>
        <div class="commit-row">
          <label><input type="checkbox" id="commitAmend"> Amend last commit</label>
          <button class="btn btn-primary" id="commitBtn"${conflicts.length ? ' disabled title="Resolve conflicts first"' : ''}>${staged.length ? `Commit ${staged.length} staged` : unstaged.length ? `Stage all &amp; commit` : 'Commit'}</button>
        </div>
      </div>`;
  const section = (title, list, side, actions, extra = '', cls = '') => (list.length ? `
      <div class="d-section-title ${cls}">${title} (${list.length})<span class="tot">${extra}</span></div>
      <div class="files">${list.map((f) => fileRow(f, 'WIP', { side, actions })).join('')}</div>` : '');
  const bulk = (k, label) => (READONLY ? '' : `<button class="btn btn-sm" data-bulk="${k}">${label}</button>`);
  $('details').innerHTML = `
    <div class="d-head"><span class="d-title">Uncommitted changes${branch ? ` on ${esc(branch)}` : ''}</span><button class="icon-btn" data-close title="Close (Esc)">${ICON.close}</button></div>
    <div class="d-body">
      ${commitBox}
      ${section('Conflicts', conflicts, 'unstaged', conflictBtns, '', 'conflict')}
      ${section('Staged', staged, 'staged', unstageBtns, bulk('unstageAll', 'Unstage all'))}
      ${section('Changes', unstaged, 'unstaged', stageBtns, `${bulk('stashPush', 'Stash…')} ${bulk('stageAll', 'Stage all')}`)}
      ${!st.files.length ? '<p class="muted">Working tree is clean.</p>' : ''}
    </div>`;
}

async function doCommit() {
  const msgEl = $('details').querySelector('#commitMsg');
  const amend = $('details').querySelector('#commitAmend')?.checked;
  const message = msgEl?.value.trim() || '';
  if (!message && !amend) { toast('Write a commit message first'); msgEl?.focus(); return; }
  const { staged, unstaged, conflicts } = splitStatus(state.status.files);
  if (conflicts.length) { toast('Resolve conflicts first'); return; }
  if (amend && !await confirmDialog('Amend the last commit?', 'Replaces the last commit. If it was already pushed you’ll need a force push.', { confirm: 'Amend' })) return;
  if (!staged.length && unstaged.length) {
    const r = await act('stageAll', {}, { label: 'Stage all' });
    if (!r?.ok) return;
  }
  const res = await act('commit', { message, amend }, { label: amend ? 'Amend commit' : 'Commit' });
  if (res?.ok) state.commitDraft = '';
}

async function fileAction(kind, el) {
  const p = el.dataset.file;
  if (kind === 'stage') return act('stage', { paths: [p] }, { label: `Stage ${p}` });
  if (kind === 'unstage') return act('unstage', { paths: [p] }, { label: `Unstage ${p}` });
  if (kind === 'discard') {
    if (await confirmDialog(`Discard changes to ${p}?`, 'The file goes back to the last commit (or is deleted if it’s new). This can’t be undone.', { confirm: 'Discard', danger: true })) {
      act('discard', { paths: [p] }, { label: `Discard ${p}` });
    }
  }
  return null;
}

async function toggleDiff(el, forceOpen = false) {
  const next = el.nextElementSibling;
  const key = el.dataset.key;
  if (next && next.classList.contains('diff')) {
    if (forceOpen) return;
    next.remove();
    el.classList.remove('open');
    state.openFiles.delete(key);
    return;
  }
  state.openFiles.add(key);
  el.classList.add('open');
  const box = document.createElement('div');
  box.className = 'diff';
  box.innerHTML = '<div class="note">Loading…</div>';
  el.after(box);
  try {
    const p = new URLSearchParams({ hash: el.dataset.hash, file: el.dataset.file });
    if (el.dataset.old) p.set('oldPath', el.dataset.old);
    if (el.dataset.side) p.set('side', el.dataset.side);
    const { diff, truncated } = await api(`api/diff?${p}`);
    box.innerHTML = renderDiff(diff, truncated);
  } catch (e) {
    box.innerHTML = `<div class="note">${esc(e.message)}</div>`;
  }
}

function renderDiff(text, truncated) {
  if (!text.trim()) return '<div class="note">No textual changes (binary, mode change, or empty file).</div>';
  const lines = text.split('\n');
  const MAX = 4000;
  let html = '';
  let started = false;
  for (let i = 0; i < lines.length && i < MAX; i++) {
    const l = lines[i];
    if (!started) {
      if (l.startsWith('@@')) started = true;
      else if (l.startsWith('Binary files')) { html += `<div class="note">${esc(l)}</div>`; continue; }
      else continue; // skip "diff --git", "index", "---", "+++" headers
    }
    const cls = l.startsWith('@@') ? 'hunk' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l[0] === '\\' ? 'meta' : '';
    html += `<div class="ln ${cls}">${esc(l) || ' '}</div>`;
  }
  if (lines.length > MAX || truncated) html += '<div class="note">Diff truncated.</div>';
  return html || '<div class="note">No textual changes.</div>';
}

// ---------- search ----------
function applySearch(jump) {
  const q = state.search.trim().toLowerCase();
  state.matchSet = new Set();
  state.matches = [];
  if (q) {
    state.rows.forEach((r, idx) => {
      const c = r.c;
      if (c.wip) return;
      const refs = state.refsByHash.get(c.h);
      if (c.s.toLowerCase().includes(q) || c.an.toLowerCase().includes(q) || c.ae.toLowerCase().includes(q)
        || c.h.startsWith(q) || (refs && refs.some((x) => x.name.toLowerCase().includes(q)))) {
        state.matchSet.add(c.h);
        state.matches.push(idx);
      }
    });
  }
  if (jump) state.matchIdx = -1;
  updateSearchCount();
}

function updateSearchCount() {
  const el = $('searchCount');
  if (!state.search.trim()) { el.textContent = ''; return; }
  const n = state.matches.length;
  el.textContent = n === 0 ? (state.hasMore ? '0 loaded' : '0') : state.matchIdx >= 0 ? `${state.matchIdx + 1}/${n}` : `${n}`;
}

function nextMatch(dir = 1) {
  const n = state.matches.length;
  if (!n) return;
  state.matchIdx = (state.matchIdx + dir + n) % n;
  updateSearchCount();
  select(state.rows[state.matches[state.matchIdx]].c.h);
}

// ---------- events ----------
function bind() {
  const sc = $('scroller');
  sc.addEventListener('scroll', () => { closeMenu(); render(); });
  window.addEventListener('resize', () => render(true));

  $('rows').addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    const r = state.rows[Number(row.dataset.i)];
    if (r) select(r.c.h, { scroll: false });
  });
  $('rows').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.row');
    const r = row && state.rows[Number(row.dataset.i)];
    if (!r) return;
    e.preventDefault();
    select(r.c.h, { scroll: false, details: r.c.h !== state.selected });
    commitMenu(r.c, e.clientX, e.clientY);
  });

  $('sidebar').addEventListener('click', (e) => {
    const toggle = e.target.closest('[data-toggle]');
    if (toggle) {
      const key = toggle.dataset.toggle;
      state.collapsed[key] = !state.collapsed[key];
      store.set('collapsed', state.collapsed);
      toggle.parentElement.classList.toggle('collapsed', state.collapsed[key]);
      return;
    }
    const filter = e.target.closest('[data-filter]');
    if (filter) { e.stopPropagation(); setScope('ref', filter.dataset.filter); closeSidebarIfOverlay(); return; }
    const item = e.target.closest('.sb-item');
    if (!item) return;
    if (e.target.closest('[data-more]')) {
      const r = e.target.closest('[data-more]').getBoundingClientRect();
      sidebarMenu(item, r.left, r.bottom + 2);
      return;
    }
    if (item.dataset.stash) { state.selected = item.dataset.stash; showDetails(item.dataset.stash); render(true); }
    else jumpTo(item.dataset.hash, item.dataset.ref);
    closeSidebarIfOverlay();
  });
  $('sidebar').addEventListener('contextmenu', (e) => {
    const item = e.target.closest('.sb-item');
    if (!item) return;
    e.preventDefault();
    sidebarMenu(item, e.clientX, e.clientY);
  });

  $('details').addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) { closeDetails(); return; }
    const cp = e.target.closest('[data-copy]');
    if (cp) { copy(cp.dataset.copy); return; }
    const cm = e.target.closest('[data-commit-menu]');
    if (cm) {
      const r = cm.getBoundingClientRect();
      const row = state.rows[state.rowIndex.get(cm.dataset.commitMenu)];
      const c = row?.c || { h: cm.dataset.commitMenu, s: '', p: [] };
      commitMenu(c, r.left - 180, r.bottom + 2);
      return;
    }
    const go = e.target.closest('[data-goto]');
    if (go) { jumpTo(go.dataset.goto); return; }
    if (e.target.closest('#commitBtn')) { doCommit(); return; }
    const bulk = e.target.closest('[data-bulk]');
    if (bulk) {
      const k = bulk.dataset.bulk;
      if (k === 'stashPush') stashChanges();
      else act(k, {}, { label: k === 'stageAll' ? 'Stage all' : 'Unstage all' });
      return;
    }
    const fact = e.target.closest('[data-fact]');
    if (fact) { e.stopPropagation(); fileAction(fact.dataset.fact, fact.closest('.file')); return; }
    const file = e.target.closest('.file[data-file]');
    if (file) toggleDiff(file);
  });
  $('details').addEventListener('input', (e) => { if (e.target.id === 'commitMsg') state.commitDraft = e.target.value; });
  $('details').addEventListener('keydown', (e) => {
    if (e.target.id === 'commitMsg' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doCommit(); }
  });

  $('banner').addEventListener('click', (e) => {
    const b = e.target.closest('[data-seq]');
    if (!b) return;
    const step = b.dataset.seq;
    const op = state.repo?.state?.op || 'operation';
    if (step === 'abort') {
      confirmDialog(`Abort the ${op}?`, 'Puts the branch back the way it was before it started.', { confirm: `Abort ${op}`, danger: true })
        .then((ok) => ok && act('sequence', { step }, { label: `Abort ${op}` }));
    } else act('sequence', { step }, { label: `${step[0].toUpperCase()}${step.slice(1)} ${op}` });
  });

  $('btnFetch').addEventListener('click', () => act('fetch', {}, { label: 'Fetch' }));
  $('btnPull').addEventListener('click', () => {
    const b = curBranchInfo();
    if (!b) return toast('Check out a branch first');
    if (!b.upstream) return toast(`${b.name} has no upstream; push it first`);
    act('pull', {}, { label: `Pull ${b.name}` });
  });
  $('btnPush').addEventListener('click', () => {
    const b = curBranchInfo();
    if (!b) return toast('Check out a branch first');
    pushBranch(b.name);
  });
  $('btnPalette').addEventListener('click', openPalette);
  $('repoBtn')?.addEventListener('click', repoMenu);
  $('btnLog').addEventListener('click', () => openLog());
  $('btnTheme')?.addEventListener('click', nextTheme); // missing if a running server still has the old page cached
  // another gittree tab changed it
  window.addEventListener('storage', (e) => { if (e.key === 'gittree:theme') { state.theme = store.get('theme', 'system'); applyTheme(state.theme); } });
  $('logClose').addEventListener('click', () => openLog(false));
  $('logClear').addEventListener('click', () => { state.log = []; renderLog(); });
  $('btnStop').addEventListener('click', stopServer);

  $('toggleSidebar').addEventListener('click', () => setSidebar(!state.sidebarOpen));
  $('scope').addEventListener('change', (e) => {
    if (e.target.value !== 'ref') setScope(e.target.value);
  });

  let searchTimer;
  $('search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = e.target.value;
      applySearch(true);
      render(true);
    }, 100);
  });
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); state.search = e.target.value; if (!state.matches.length) applySearch(true); nextMatch(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.target.value = ''; state.search = ''; applySearch(true); render(true); e.target.blur(); }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
    if (document.querySelector('.modal-back, .palette-back')) return;
    if (e.target.matches('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); $('search').focus(); $('search').select(); }
    else if (e.key === 'Escape') {
      if (!$('log').hidden) openLog(false);
      else if (!$('details').hidden) closeDetails();
      else if (state.sidebarOpen && window.innerWidth <= 980) setSidebar(false);
    } else if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); moveSel(1); }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); moveSel(-1); }
    else if (e.key === 'b') setSidebar(!state.sidebarOpen);
    else if (e.key === 'o') openLog();
    else if (e.key === 't') nextTheme();
    else if (e.key === 'r') loadAll({ keepCount: true });
    else if (e.key === ':' || e.key === 'p') openPalette();
  });
}

function closeSidebarIfOverlay() {
  if (window.innerWidth <= 980) setSidebar(false);
}

let moveTimer;
function moveSel(dir) {
  const cur = state.rowIndex.get(state.selected);
  const idx = cur == null ? 0 : Math.max(0, Math.min(state.rows.length - 1, cur + dir));
  const h = state.rows[idx]?.c.h;
  if (!h) return;
  select(h, { details: false });
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => showDetails(h), 120); // don't fetch details for every row while holding a key
}

function connectLive() {
  const live = $('live');
  events = new EventSource('api/events');
  events.onopen = () => { live.classList.add('on'); live.title = 'Live: updates when refs or files change'; };
  events.onerror = () => { live.classList.remove('on'); live.title = 'Disconnected, retrying…'; };
  let t;
  events.addEventListener('refs', () => { clearTimeout(t); t = setTimeout(() => loadAll({ keepCount: true }), 150); });
  events.addEventListener('status', () => refreshStatus());
  events.addEventListener('bye', showStopped);
}

// ---------- boot ----------
(async function boot() {
  if (READONLY) document.body.classList.add('readonly');
  claimOpenedTab();
  state.theme = store.get('theme', 'system');
  applyTheme(state.theme);
  const saved = store.get('scope', 'all');
  state.scope = ['all', 'local', 'head'].includes(saved) ? saved : 'all';
  setSidebar(state.sidebarOpen);
  bind();
  renderLog();
  await loadAll();
  connectLive();
})();
