#!/usr/bin/env node
// gittree: a tiny git graph viewer + toolbox served on localhost.
// Zero dependencies: needs Node 18+ and git on PATH. Works on Windows, macOS and Linux.
//
//   node gittree.mjs [repoDir] [--port 4780] [--host 127.0.0.1] [--open] [--read-only] [--idle 30]
//
// One server shows any number of repos, each at /r/<id>/. Running gittree again while one is already on
// the port adds this repo to it, so every project can share one port (and one T3 action).

import http from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(HERE, 'ui');
const APP_ID = 'gittree';
const VERSION = '0.3.3';

// ---------- args ----------
function parseArgs(argv) {
  const out = { port: 4780, host: '127.0.0.1', open: false, dir: process.cwd(), anyHost: false, readOnly: false, idle: 30 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' || a === '-p') out.port = Number(argv[++i]);
    else if (a.startsWith('--port=')) out.port = Number(a.slice(7));
    else if (a === '--host') out.host = argv[++i];
    else if (a === '--open' || a === '-o') out.open = true;
    else if (a === '--any-host') out.anyHost = true;
    else if (a === '--read-only') out.readOnly = true;
    else if (a === '--idle') out.idle = Number(argv[++i]);
    else if (a === '--stop') out.stop = true;
    else if (a === '--version' || a === '-v') { console.log(VERSION); process.exit(0); }
    else if (a === '--help' || a === '-h') {
      console.log([
        'usage: gittree [repoDir] [options]',
        '  --port <n>     port to listen on (default 4780)',
        '  --host <addr>  address to bind (default 127.0.0.1)',
        '  --open         open the page in your browser (the new tab replaces one --open made before)',
        '  --read-only    disable every action that changes the repo',
        '  --idle <min>   stop after this many minutes with no page open (default 30, 0 = never)',
        '  --stop         stop the gittree running on the port, with every repo it shows, then exit',
        '  --any-host     accept any Host header (only behind a proxy you trust)',
      ].join('\n'));
      process.exit(0);
    } else if (!a.startsWith('-')) out.dir = path.resolve(a);
  }
  if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) {
    console.error('gittree: bad --port');
    process.exit(2);
  }
  if (!Number.isFinite(out.idle) || out.idle < 0) {
    console.error('gittree: bad --idle');
    process.exit(2);
  }
  return out;
}
const opts = parseArgs(process.argv.slice(2));

// Per-run secret embedded in the page. Every request that changes the repo must echo it,
// so other websites open in the same browser can't drive git through this server (CSRF).
const TOKEN = randomBytes(18).toString('base64url');

// ---------- git ----------
const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0', // reads never take index.lock, so polling can't fight with commits
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
};
// Writes: never open an editor, pager or credential prompt; they'd hang with nobody to answer.
const WRITE_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_SEQUENCE_EDITOR: 'true',
  GIT_MERGE_AUTOEDIT: 'no',
  GIT_PAGER: 'cat',
  PAGER: 'cat',
};
const GIT_FLAGS = ['-c', 'core.quotepath=off', '-c', 'color.ui=false', '-c', 'log.showSignature=false'];

// ---------- repos ----------
// Every request and poll runs inside repoScope.run(repo, ...), so git() and runGit() know which repo
// they're working on without passing it through every function.
const repoScope = new AsyncLocalStorage();
const activeRepo = () => repoScope.getStore();
const repos = new Map(); // id -> repo
const MAX_REPOS = 64;

function samePath(a, b) {
  const norm = (p) => path.resolve(String(p));
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

// Readable and stable across restarts, so a reloaded page finds its repo again: "<folder>-<hash of path>".
function repoId(root) {
  const slug = path.basename(root).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'repo';
  const key = process.platform === 'win32' ? path.resolve(root).toLowerCase() : path.resolve(root);
  return `${slug}-${createHash('sha1').update(key).digest('hex').slice(0, 6)}`;
}

const repoWaiters = new Set(); // pages on / waiting to hear which repo was just opened

// Adds a repo (or finds it) and marks it as the one most recently opened.
function openRepo(root) {
  const id = repoId(root);
  let repo = repos.get(id);
  if (!repo) {
    if (repos.size >= MAX_REPOS) {
      const idle = [...repos.values()].filter((r) => r.clients.size === 0).sort((a, b) => a.openedAt - b.openedAt)[0];
      if (!idle) throw httpError(503, `gittree already has ${MAX_REPOS} repos open`);
      repos.delete(idle.id);
    }
    repo = {
      id, root, name: path.basename(root), clients: new Set(),
      lastRefsSig: null, lastStatusSig: null, polling: false, tick: 0, writeQueue: Promise.resolve(), openedAt: 0,
    };
    repos.set(id, repo);
  }
  repo.openedAt = Date.now();
  for (const wake of repoWaiters) wake(repo);
  repoWaiters.clear();
  return repo;
}

const latestRepo = () => [...repos.values()].sort((a, b) => b.openedAt - a.openedAt)[0] || null;

// T3 opens the preview the moment the action starts, usually before that action has told us which repo
// it's for (npx alone takes a second or two to start). So the page on / asks here and waits for it.
const JUST_OPENED_MS = 1500;
const WAIT_FOR_OPEN_MS = 8000;
function nextRepo() {
  const latest = latestRepo();
  if (latest && Date.now() - latest.openedAt < JUST_OPENED_MS) return Promise.resolve(latest);
  return new Promise((resolve) => {
    const wake = (repo) => { clearTimeout(timer); resolve(repo); };
    const timer = setTimeout(() => { repoWaiters.delete(wake); resolve(latestRepo()); }, WAIT_FOR_OPEN_MS);
    repoWaiters.add(wake);
  });
}

const repoList = () => [...repos.values()].sort((a, b) => b.openedAt - a.openedAt)
  .map((r) => ({ id: r.id, name: r.name, root: r.root }));

function git(args, { cwd = activeRepo()?.root, allowFail = false, maxBuffer = 128 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', [...GIT_FLAGS, ...args], { cwd, env: GIT_ENV, maxBuffer, windowsHide: true, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err && !allowFail) {
          err.message = (stderr || err.message).trim();
          reject(err);
        } else resolve(stdout || ''); // with allowFail, keep whatever git printed (e.g. diff --no-index exits 1)
      });
  });
}

const NETWORK_CMDS = new Set(['fetch', 'pull', 'push', 'clone', 'ls-remote', 'remote']);
const MAX_OUTPUT = 512 * 1024;

// Runs one mutating git command and reports what happened; never throws on a git failure.
function runGit(args) {
  return new Promise((resolve) => {
    const network = NETWORK_CMDS.has(args[0]);
    const child = spawn('git', [...GIT_FLAGS, ...args], {
      cwd: activeRepo().root,
      env: WRITE_ENV,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      // A new session has no terminal, so ssh fails fast instead of waiting on a passphrase prompt.
      detached: network && process.platform !== 'win32',
    });
    let out = '';
    const add = (b) => { if (out.length < MAX_OUTPUT) out += b.toString('utf8'); };
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => { out += `\n[gittree] timed out after ${network ? 300 : 120}s, stopped`; child.kill(); },
      (network ? 300 : 120) * 1000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, code: -1, output: String(e.message) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code, output: out.trimEnd() }); });
  });
}

const US = '\x1f';
const HASH_RE = /^[0-9a-f]{4,64}$/;

async function resolveRepo(dir) {
  return (await git(['rev-parse', '--show-toplevel'], { cwd: dir })).trim();
}

async function getRefs() {
  const fmt = [
    '%(refname)', '%(objectname)', '%(*objectname)', '%(upstream:short)', '%(upstream:track)',
    '%(HEAD)', '%(worktreepath)', '%(committerdate:unix)', '%(*committerdate:unix)', '%(contents:subject)',
  ].join('%1f');
  const [refsOut, headOut, symOut, stashOut, wtOut, remotesOut] = await Promise.all([
    git(['for-each-ref', '--sort=-committerdate', `--format=${fmt}`, 'refs/heads', 'refs/remotes', 'refs/tags']),
    git(['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true }),
    git(['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true }),
    git(['stash', 'list', `--format=%H${US}%gd${US}%at${US}%s`], { allowFail: true }),
    git(['worktree', 'list', '--porcelain'], { allowFail: true }),
    git(['remote'], { allowFail: true }),
  ]);

  const branches = [], remotes = [], tags = [];
  for (const line of refsOut.split('\n')) {
    if (!line) continue;
    const [ref, obj, peeled, upstream, track, head, wtPath, date, pdate, subject] = line.split(US);
    const hash = peeled || obj;
    const when = Number(pdate || date) || 0;
    if (ref.startsWith('refs/heads/')) {
      const t = parseTrack(track);
      branches.push({
        ref, name: ref.slice(11), hash, date: when, subject,
        upstream: upstream || null, ahead: t.ahead, behind: t.behind, gone: t.gone,
        current: head === '*', worktree: wtPath || null,
      });
    } else if (ref.startsWith('refs/remotes/')) {
      const name = ref.slice(13);
      if (name.endsWith('/HEAD')) continue;
      remotes.push({ ref, name, hash, date: when, subject });
    } else if (ref.startsWith('refs/tags/')) {
      tags.push({ ref, name: ref.slice(10), hash, date: when, subject });
    }
  }

  const stashes = stashOut.split('\n').filter(Boolean).map((l) => {
    const [hash, name, date, subject] = l.split(US);
    return { hash, name, date: Number(date), subject };
  });

  const worktrees = [];
  let cur = null;
  for (const line of wtOut.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9), hash: null, branch: null, detached: false }; worktrees.push(cur); }
    else if (!cur) continue;
    else if (line.startsWith('HEAD ')) cur.hash = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line === 'bare') cur.bare = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  const norm = (p) => path.resolve(p).toLowerCase();
  for (const w of worktrees) w.current = norm(w.path) === norm(activeRepo().root);

  const headHash = headOut.trim() || null;
  const headBranch = symOut.trim() || null;
  return {
    head: { hash: headHash, branch: headBranch, detached: !!headHash && !headBranch },
    branches, remotes, tags, stashes, worktrees: worktrees.filter((w) => !w.bare),
    remoteNames: remotesOut.split('\n').map((s) => s.trim()).filter(Boolean),
  };
}

function parseTrack(track) {
  const r = { ahead: 0, behind: 0, gone: false };
  if (!track) return r;
  if (track.includes('gone')) r.gone = true;
  const a = /ahead (\d+)/.exec(track);
  const b = /behind (\d+)/.exec(track);
  if (a) r.ahead = Number(a[1]);
  if (b) r.behind = Number(b[1]);
  return r;
}

// Merge / rebase / cherry-pick / revert in progress, and which files conflict.
async function getRepoState(status) {
  const names = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
  const out = await git(['rev-parse', ...names.flatMap((n) => ['--git-path', n])], { allowFail: true });
  const paths = out.split('\n').filter(Boolean).map((p) => path.resolve(activeRepo().root, p));
  const has = (n) => { const i = names.indexOf(n); return !!paths[i] && existsSync(paths[i]); };
  const op = has('rebase-merge') || has('rebase-apply') ? 'rebase'
    : has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : null;
  const st = status || await getStatus();
  const conflicts = st.files.filter((f) => isConflict(f)).map((f) => f.path);
  return { op, conflicts };
}

const isConflict = (f) => f.x === 'U' || f.y === 'U' || (f.x === 'A' && f.y === 'A') || (f.x === 'D' && f.y === 'D');

async function getLog({ scope, ref, skip, limit }) {
  const args = ['log', '--date-order', `--skip=${skip}`, '-n', String(limit + 1),
    `--format=%H${US}%P${US}%an${US}%ae${US}%at${US}%s`];
  if (scope === 'ref') {
    const refs = await getRefs();
    const known = new Set([...refs.branches, ...refs.remotes, ...refs.tags].map((r) => r.ref));
    if (!known.has(ref)) throw httpError(400, 'unknown ref');
    args.push(ref);
  } else if (scope === 'head') args.push('HEAD');
  else if (scope === 'local') args.push('--branches', '--tags', 'HEAD');
  else args.push('--branches', '--remotes', '--tags', 'HEAD'); // not --all: skips T3's refs/t3 checkpoints, stash, notes
  const out = await git(args, { allowFail: true });
  const commits = [];
  for (const line of out.split('\n')) {
    if (!line) continue;
    const [h, p, an, ae, at, s] = line.split(US);
    commits.push({ h, p: p ? p.split(' ') : [], an, ae, at: Number(at), s });
  }
  const hasMore = commits.length > limit;
  if (hasMore) commits.pop();
  return { commits, hasMore };
}

async function getCommit(hash) {
  if (!HASH_RE.test(hash)) throw httpError(400, 'bad hash');
  const out = await git(['show', '-s', `--format=%H${US}%P${US}%an${US}%ae${US}%at${US}%cn${US}%ce${US}%ct${US}%B`, hash]);
  const [h, p, an, ae, at, cn, ce, ct, ...body] = out.split(US);
  const parents = p ? p.split(' ') : [];
  const [files, containsOut] = await Promise.all([
    getChangedFiles(h, parents),
    git(['branch', '-a', '--contains', h, '--format=%(refname)'], { allowFail: true }),
  ]);
  const containedIn = containsOut.split('\n')
    .filter((r) => r && !r.endsWith('/HEAD') && (r.startsWith('refs/heads/') || r.startsWith('refs/remotes/')))
    .map((r) => r.replace(/^refs\/(heads|remotes)\//, ''));
  return {
    hash: h, parents, author: an, email: ae, date: Number(at), committer: cn, committerEmail: ce,
    committerDate: Number(ct), message: body.join(US).replace(/\s+$/, ''), files,
    containedIn: containedIn.slice(0, 50),
  };
}

function diffBaseArgs(hash, parents) {
  // diff against first parent (like most UIs); root commit diffs against the empty tree.
  return parents.length ? [parents[0], hash] : null;
}

async function getChangedFiles(hash, parents) {
  const base = diffBaseArgs(hash, parents);
  const [ns, nm] = await Promise.all([
    base
      ? git(['diff', '--name-status', '-M', '-z', ...base])
      : git(['diff-tree', '--root', '-r', '-M', '--name-status', '-z', '--no-commit-id', hash]),
    base
      ? git(['diff', '--numstat', '-M', '-z', ...base])
      : git(['diff-tree', '--root', '-r', '-M', '--numstat', '-z', '--no-commit-id', hash]),
  ]);
  const files = parseNameStatus(ns);
  const stats = parseNumstat(nm);
  for (const f of files) {
    const s = stats.get(f.path);
    if (s) Object.assign(f, s);
  }
  return files;
}

function parseNameStatus(out) {
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i < parts.length;) {
    const st = parts[i++];
    if (!st) continue;
    const code = st[0];
    if (code === 'R' || code === 'C') files.push({ status: code, oldPath: parts[i++], path: parts[i++] });
    else files.push({ status: code, path: parts[i++] });
  }
  return files;
}

function parseNumstat(out) {
  const parts = out.split('\0');
  const map = new Map();
  for (let i = 0; i < parts.length;) {
    const rec = parts[i++];
    if (!rec) continue;
    const [a, d, p] = rec.split('\t');
    let file = p;
    if (p === '') { i++; file = parts[i++]; } // rename: "a\td\t\0old\0new"
    const binary = a === '-';
    map.set(file, { add: binary ? 0 : Number(a), del: binary ? 0 : Number(d), binary });
  }
  return map;
}

async function getStatus() {
  const out = await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { allowFail: true });
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i < parts.length;) {
    const rec = parts[i++];
    if (!rec || rec.length < 4) continue;
    const x = rec[0], y = rec[1], p = rec.slice(3);
    const f = { x, y, path: p };
    if (x === 'R' || x === 'C') f.oldPath = parts[i++];
    files.push(f);
  }
  return { files };
}

const MAX_DIFF = 400 * 1024;
async function getDiff({ hash, file, oldPath, side }) {
  if (!file) throw httpError(400, 'missing file');
  const paths = oldPath && oldPath !== file ? [file, oldPath] : [file];
  let out;
  if (hash === 'WIP') {
    const st = await getStatus();
    const f = st.files.find((x) => x.path === file);
    const hasHead = (await git(['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true })).trim();
    if (f && f.x === '?' && f.y === '?') {
      out = await git(['diff', '--no-index', '--', '/dev/null', file], { allowFail: true });
    } else if (side === 'staged') {
      out = await git(['diff', '-M', '--cached', '--', ...paths], { allowFail: true });
    } else if (side === 'unstaged') {
      out = await git(['diff', '-M', '--', ...paths], { allowFail: true });
    } else {
      out = await git(['diff', '-M', ...(hasHead ? ['HEAD'] : ['--cached']), '--', ...paths], { allowFail: true });
    }
  } else {
    if (!HASH_RE.test(hash)) throw httpError(400, 'bad hash');
    const p = (await git(['show', '-s', '--format=%P', hash])).trim();
    const parents = p ? p.split(' ') : [];
    const base = diffBaseArgs(hash, parents);
    out = base
      ? await git(['diff', '-M', ...base, '--', ...paths])
      : await git(['show', '--format=', '-M', hash, '--', ...paths]);
  }
  let truncated = false;
  if (out.length > MAX_DIFF) { out = out.slice(0, MAX_DIFF); truncated = true; }
  return { diff: out, truncated };
}

// ---------- actions (everything that changes the repo) ----------
const bad = (msg) => httpError(400, msg);
const str = (v, what) => {
  if (typeof v !== 'string' || !v || v.length > 1024 || /[\0\r\n]/.test(v)) throw bad(`bad ${what}`);
  if (v.startsWith('-')) throw bad(`${what} can't start with "-"`);
  return v;
};
const paths = (v) => {
  if (!Array.isArray(v) || !v.length || v.length > 2000) throw bad('bad paths');
  return v.map((p) => { if (typeof p !== 'string' || !p || /[\0]/.test(p)) throw bad('bad path'); return p; });
};

async function checkRefFormat(name, kind) {
  const args = kind === 'branch' ? ['check-ref-format', '--branch', name] : ['check-ref-format', `refs/tags/${name}`];
  try { await git(args); } catch { throw bad(`"${name}" isn't a valid ${kind} name`); }
}

// A commit-ish the UI may target: a hash, or a ref that exists right now.
function target(v, refs) {
  const s = str(v, 'target');
  if (s === 'HEAD' || HASH_RE.test(s)) return s;
  const all = [...refs.branches, ...refs.remotes, ...refs.tags];
  const hit = all.find((r) => r.ref === s || r.name === s);
  if (!hit) throw bad(`unknown ref: ${s}`);
  return hit.ref;
}

function pickRemote(refs, wanted) {
  if (wanted) { if (!refs.remoteNames.includes(wanted)) throw bad(`unknown remote: ${wanted}`); return wanted; }
  if (refs.remoteNames.includes('origin')) return 'origin';
  if (refs.remoteNames.length) return refs.remoteNames[0];
  throw bad('this repo has no remotes');
}

function localBranch(refs, name) {
  const b = refs.branches.find((x) => x.name === name);
  if (!b) throw bad(`unknown branch: ${name}`);
  return b;
}

async function isMergeCommit(hash) {
  const p = (await git(['show', '-s', '--format=%P', hash])).trim();
  return p.split(' ').filter(Boolean).length > 1;
}

// Each op returns one or more git argument lists, run in order (stopping at the first failure).
const OPS = {
  async fetch() { return [['fetch', '--all', '--prune']]; },
  async pull(a, refs) {
    if (!refs.head.branch) throw bad('HEAD is detached; check out a branch to pull');
    const b = localBranch(refs, refs.head.branch);
    if (!b.upstream) throw bad(`${b.name} has no upstream branch; push it first`);
    const mode = { rebase: '--rebase', merge: '--no-rebase' }[a.mode] || '--ff-only';
    return [['pull', mode]];
  },
  async push(a, refs) {
    const name = a.branch ? str(a.branch, 'branch') : refs.head.branch;
    if (!name) throw bad('HEAD is detached; nothing to push');
    const b = localBranch(refs, name);
    const force = a.force ? ['--force-with-lease'] : [];
    if (b.upstream) {
      const remote = refs.remoteNames.find((r) => b.upstream.startsWith(`${r}/`));
      if (!remote) return [['push', ...force]];
      return [['push', ...force, remote, `refs/heads/${b.name}:refs/heads/${b.upstream.slice(remote.length + 1)}`]];
    }
    return [['push', ...force, '-u', pickRemote(refs, a.remote), `refs/heads/${b.name}:refs/heads/${b.name}`]];
  },
  async checkout(a, refs) {
    const t = str(a.target, 'target');
    const local = refs.branches.find((b) => b.name === t || b.ref === t);
    if (local) return [['switch', local.name]];
    const remote = refs.remotes.find((r) => r.name === t || r.ref === t);
    if (remote) {
      const short = remote.name.slice(remote.name.indexOf('/') + 1);
      if (refs.branches.some((b) => b.name === short)) return [['switch', short]];
      return [['switch', '-c', short, '--track', remote.ref]];
    }
    return [['switch', '--detach', target(t, refs)]];
  },
  async branchCreate(a, refs) {
    const name = str(a.name, 'branch name');
    await checkRefFormat(name, 'branch');
    const at = a.at ? target(a.at, refs) : 'HEAD';
    return [a.checkout ? ['switch', '-c', name, at] : ['branch', name, at]];
  },
  async branchRename(a, refs) {
    const from = localBranch(refs, str(a.from, 'branch')).name;
    const to = str(a.to, 'new name');
    await checkRefFormat(to, 'branch');
    return [['branch', '-m', from, to]];
  },
  async branchDelete(a, refs) {
    const b = localBranch(refs, str(a.name, 'branch'));
    if (b.current) throw bad(`can't delete ${b.name}: it's checked out`);
    return [['branch', a.force ? '-D' : '-d', b.name]];
  },
  async remoteBranchDelete(a, refs) {
    const r = refs.remotes.find((x) => x.name === str(a.name, 'remote branch'));
    if (!r) throw bad(`unknown remote branch: ${a.name}`);
    const remote = refs.remoteNames.find((n) => r.name.startsWith(`${n}/`));
    if (!remote) throw bad(`can't tell which remote ${r.name} belongs to`);
    return [['push', remote, '--delete', `refs/heads/${r.name.slice(remote.length + 1)}`]];
  },
  async tagCreate(a, refs) {
    const name = str(a.name, 'tag name');
    await checkRefFormat(name, 'tag');
    const at = a.at ? target(a.at, refs) : 'HEAD';
    const msg = typeof a.message === 'string' && a.message.trim() ? a.message : null;
    return [msg ? ['tag', '-a', name, '-m', msg, at] : ['tag', name, at]];
  },
  async tagDelete(a, refs) {
    const t = refs.tags.find((x) => x.name === str(a.name, 'tag'));
    if (!t) throw bad(`unknown tag: ${a.name}`);
    return [['tag', '-d', t.name]];
  },
  async tagPush(a, refs) {
    const t = refs.tags.find((x) => x.name === str(a.name, 'tag'));
    if (!t) throw bad(`unknown tag: ${a.name}`);
    return [['push', pickRemote(refs, a.remote), `refs/tags/${t.name}`]];
  },
  async merge(a, refs) {
    const ff = { 'no-ff': ['--no-ff'], 'ff-only': ['--ff-only'] }[a.ff] || [];
    return [['merge', '--no-edit', ...ff, target(a.target, refs)]];
  },
  async rebase(a, refs) { return [['rebase', target(a.onto, refs)]]; },
  async cherryPick(a) {
    const h = str(a.hash, 'hash');
    if (!HASH_RE.test(h)) throw bad('bad hash');
    return [['cherry-pick', ...(await isMergeCommit(h) ? ['-m', '1'] : []), h]];
  },
  async revert(a) {
    const h = str(a.hash, 'hash');
    if (!HASH_RE.test(h)) throw bad('bad hash');
    return [['revert', '--no-edit', ...(await isMergeCommit(h) ? ['-m', '1'] : []), h]];
  },
  async reset(a, refs) {
    const mode = ['soft', 'mixed', 'hard'].includes(a.mode) ? a.mode : 'mixed';
    return [['reset', `--${mode}`, target(a.target, refs)]];
  },
  async stashPush(a) {
    const msg = typeof a.message === 'string' && a.message.trim() ? ['-m', a.message.trim()] : [];
    return [['stash', 'push', ...(a.untracked ? ['--include-untracked'] : []), ...msg]];
  },
  async stashApply(a) { return [['stash', 'apply', stashName(a.name)]]; },
  async stashPop(a) { return [['stash', 'pop', stashName(a.name)]]; },
  async stashDrop(a) { return [['stash', 'drop', stashName(a.name)]]; },
  async stage(a) { return [['add', '-A', '--', ...paths(a.paths)]]; },
  async stageAll() { return [['add', '-A']]; },
  async unstage(a, refs) {
    return [refs.head.hash ? ['restore', '--staged', '--', ...paths(a.paths)] : ['rm', '--cached', '-r', '-q', '--', ...paths(a.paths)]];
  },
  async unstageAll(a, refs) { return [refs.head.hash ? ['reset', '-q'] : ['rm', '--cached', '-r', '-q', '.']]; },
  async discard(a, refs) {
    const st = await getStatus();
    const cmds = [];
    for (const p of paths(a.paths)) {
      const f = st.files.find((x) => x.path === p);
      if (!f) continue;
      if (f.x === '?') cmds.push(['clean', '-f', '-q', '--', p]);
      else if (f.x === 'A' || !refs.head.hash) cmds.push(['rm', '-f', '-q', '--', p]);
      else cmds.push(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...(f.oldPath ? [f.oldPath, p] : [p])]);
    }
    if (!cmds.length) throw bad('nothing to discard');
    return cmds;
  },
  async commit(a) {
    const msg = typeof a.message === 'string' ? a.message.trim() : '';
    if (!msg && !a.amend) throw bad('write a commit message first');
    return [['commit', ...(a.all ? ['-a'] : []), ...(a.amend ? ['--amend'] : []), ...(msg ? ['-m', msg] : ['--no-edit'])]];
  },
  async sequence(a) {
    const { op } = await getRepoState();
    if (!op) throw bad('no merge, rebase, cherry-pick or revert is in progress');
    const step = ['abort', 'continue', 'skip'].includes(a.step) ? a.step : 'abort';
    if (op === 'merge') return [step === 'continue' ? ['commit', '--no-edit'] : ['merge', '--abort']];
    return [[op, `--${step}`]];
  },
  async raw(a) {
    let argv = a.argv;
    if (!Array.isArray(argv) || !argv.length || argv.length > 64 || argv.some((x) => typeof x !== 'string' || x.length > 8192 || x.includes('\0'))) {
      throw bad('bad command');
    }
    if (argv[0] === 'git') argv = argv.slice(1);
    if (!argv.length) throw bad('bad command');
    return [argv];
  },
};

function stashName(v) {
  if (typeof v !== 'string' || !/^stash@\{\d+\}$/.test(v)) throw bad('bad stash name');
  return v;
}

function runAction(op, args) {
  // one write at a time per repo, in click order
  const repo = activeRepo();
  const job = repo.writeQueue.then(() => repoScope.run(repo, async () => {
    const fn = OPS[op];
    if (!fn) throw bad(`unknown action: ${op}`);
    const refs = await getRefs();
    const cmds = await fn(args || {}, refs);
    const steps = [];
    for (const c of cmds) {
      const r = await runGit(c);
      steps.push({ cmd: `git ${c.map(shellQuote).join(' ')}`, ...r });
      if (!r.ok) break;
    }
    repo.lastRefsSig = null; // force the next poll to re-baseline, and tell every open page now
    broadcast(repo, 'refs', {});
    broadcast(repo, 'status', {});
    return { ok: steps.every((s) => s.ok), steps };
  }));
  repo.writeQueue = job.catch(() => {});
  return job;
}

const shellQuote = (s) => (/^[\w@%+=:,./{}^~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

// ---------- live updates (SSE + polling only while someone is watching) ----------

async function refsSignature() {
  const [refs, head, sym] = await Promise.all([
    git(['for-each-ref', '--format=%(refname) %(objectname)'], { allowFail: true }),
    git(['rev-parse', '-q', '--verify', 'HEAD'], { allowFail: true }),
    // symbolic-ref too, so switching between two branches at the same commit still counts
    git(['symbolic-ref', '-q', 'HEAD'], { allowFail: true }),
  ]);
  return refs + '|' + head + '|' + sym;
}

async function poll(repo) {
  if (repo.polling || repo.clients.size === 0) return;
  repo.polling = true;
  try {
    const sig = await refsSignature();
    if (repo.lastRefsSig !== null && sig !== repo.lastRefsSig) broadcast(repo, 'refs', {});
    repo.lastRefsSig = sig;
    if (repo.tick++ % 2 === 0) {
      const st = await git(['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { allowFail: true });
      if (repo.lastStatusSig !== null && st !== repo.lastStatusSig) broadcast(repo, 'status', {});
      repo.lastStatusSig = st;
    }
  } catch { /* repo may be mid-operation; try again next tick */ }
  repo.polling = false;
}
setInterval(() => { for (const repo of repos.values()) repoScope.run(repo, () => poll(repo)); }, 1500).unref();
const watched = () => [...repos.values()].some((r) => r.clients.size > 0);

// Stop by itself once nobody has had a page open for a while, so servers don't pile up.
let lastSeen = Date.now();
if (opts.idle > 0) {
  setInterval(() => {
    if (watched()) { lastSeen = Date.now(); return; }
    if (Date.now() - lastSeen > opts.idle * 60_000) {
      console.log(`gittree: no page open for ${opts.idle} min, stopping`);
      shutdown();
    }
  }, 15_000).unref();
}

function shutdown() {
  for (const repo of repos.values()) {
    broadcast(repo, 'bye', {});
    for (const res of repo.clients) res.end();
  }
  server.close();
  setTimeout(() => process.exit(0), 150).unref();
}

function broadcast(repo, event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of repo.clients) res.write(msg);
}

// ---------- http ----------
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function hostAllowed(req) {
  if (opts.anyHost) return true;
  const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
}

function tokenOk(req) {
  const got = Buffer.from(String(req.headers['x-gittree-token'] || ''));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && timingSafeEqual(got, want);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin fetches from some browsers omit it; the token still guards
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

function readJson(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(httpError(413, 'request too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(bad('bad JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const htmlCache = new Map();
async function serveHtml(res, name, { readOnly = false } = {}) {
  if (!htmlCache.has(name)) htmlCache.set(name, await readFile(path.join(UI_DIR, name), 'utf8'));
  const html = htmlCache.get(name)
    .replace('<meta name="gittree-token" content="">', `<meta name="gittree-token" content="${TOKEN}">`)
    .replace('<meta name="gittree-readonly" content="">', `<meta name="gittree-readonly" content="${readOnly ? '1' : ''}">`);
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(html);
}

function checkWrite(req) {
  if (!tokenOk(req) || !sameOrigin(req)) throw httpError(403, 'forbidden: reload the page');
  if (!String(req.headers['content-type'] || '').includes('application/json')) throw httpError(415, 'expected JSON');
}

const server = http.createServer(async (req, res) => {
  // Block DNS rebinding: only answer requests addressed to localhost.
  if (!hostAllowed(req)) { res.writeHead(403); res.end('forbidden host'); return; }
  lastSeen = Date.now();
  const url = new URL(req.url, 'http://localhost');
  try {
    const m = /^\/r\/([a-z0-9._-]+)(\/.*)?$/.exec(url.pathname);
    if (!m) return await handleRoot(req, res, url);
    const repo = repos.get(m[1]);
    const rest = (m[2] || '/').slice(1);
    if (!repo) {
      if (rest.startsWith('api/')) throw httpError(404, 'this repo isn\'t open in gittree any more; run the Git tree action again');
      res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end('<!doctype html><meta charset="utf-8"><title>gittree</title><body style="font:14px system-ui;padding:24px">'
        + '<b>gittree isn\'t showing this repo right now.</b><p>Run the Git tree action in its project, or '
        + '<a href="../../">see the repos that are open</a>.</p>');
      return;
    }
    if (!m[2]) { res.writeHead(301, { location: `${repo.id}/` }); res.end(); return; }
    return await repoScope.run(repo, () => handleRepo(req, res, repo, rest, url.searchParams));
  } catch (err) {
    sendJson(res, err.status || 500, { error: err.message || String(err) });
  }
});

// Requests outside /r/<id>/: the page that picks a repo, and the calls a second gittree uses to add its repo.
async function handleRoot(req, res, url) {
  if (req.method === 'POST') {
    if (url.pathname !== '/api/open') throw httpError(404, 'not found: reload the page');
    checkWrite(req);
    const body = await readJson(req);
    const dir = body.path;
    if (typeof dir !== 'string' || !dir || dir.length > 4096 || dir.includes('\0')) throw bad('bad path');
    let root;
    try { root = await resolveRepo(path.resolve(dir)); } catch { throw bad(`not a git repository: ${dir}`); }
    const repo = openRepo(root);
    console.log(`gittree: opened ${root}`);
    return sendJson(res, 200, { id: repo.id, root, path: `r/${repo.id}/` });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'method not allowed');
  if (url.pathname === '/api/ping') {
    // root is the latest repo, for gittree 0.2 and older, which compare it with their own
    return sendJson(res, 200, { app: APP_ID, version: VERSION, readOnly: opts.readOnly, root: latestRepo()?.root ?? null, repos: repoList() });
  }
  if (url.pathname === '/api/repos') return sendJson(res, 200, { repos: repoList() });
  if (url.pathname === '/api/next') {
    const repo = await nextRepo();
    return sendJson(res, 200, { id: repo?.id ?? null });
  }
  if (url.pathname === '/' || url.pathname === '/index.html') return await serveHtml(res, 'open.html');
  throw httpError(404, 'not found');
}

async function handleRepo(req, res, repo, rest, q) {
  if (req.method === 'POST') {
    if (rest !== 'api/action') throw httpError(404, 'not found');
    checkWrite(req);
    const body = await readJson(req);
    if (body.op === 'shutdown') {
      console.log(body.from === 'cli' ? 'gittree: stopped by gittree --stop' : 'gittree: stopped from the page');
      sendJson(res, 200, { ok: true, steps: [] });
      shutdown();
      return;
    }
    if (opts.readOnly) throw httpError(403, 'gittree is running with --read-only');
    return sendJson(res, 200, await runAction(String(body.op || ''), body.args));
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'method not allowed');
  if (rest === 'api/repo') {
    const [refs, status] = await Promise.all([getRefs(), getStatus()]);
    const state = await getRepoState(status);
    return sendJson(res, 200, {
      app: APP_ID, version: VERSION, id: repo.id, root: repo.root, name: repo.name, readOnly: opts.readOnly,
      openRepos: repos.size, repos: repoList(), state, ...refs,
    });
  }
  if (rest === 'api/repos') return sendJson(res, 200, { id: repo.id, repos: repoList() }); // for the repo switcher
  if (rest === 'api/log') {
    const scope = ['all', 'local', 'head', 'ref'].includes(q.get('scope')) ? q.get('scope') : 'all';
    const skip = Math.max(0, Number(q.get('skip')) || 0);
    const limit = Math.min(5000, Math.max(1, Number(q.get('limit')) || 400));
    return sendJson(res, 200, await getLog({ scope, ref: q.get('ref') || '', skip, limit }));
  }
  if (rest === 'api/commit') return sendJson(res, 200, await getCommit(q.get('hash') || ''));
  if (rest === 'api/status') {
    const status = await getStatus();
    return sendJson(res, 200, { ...status, state: await getRepoState(status) });
  }
  if (rest === 'api/diff') {
    return sendJson(res, 200, await getDiff({ hash: q.get('hash') || '', file: q.get('file'), oldPath: q.get('oldPath'), side: q.get('side') }));
  }
  if (rest === 'api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    repo.clients.add(res);
    const ka = setInterval(() => res.write(': ka\n\n'), 20000);
    req.on('close', () => { clearInterval(ka); repo.clients.delete(res); });
    return;
  }
  if (rest === '' || rest === 'index.html') return await serveHtml(res, 'index.html', { readOnly: opts.readOnly });
  // static UI
  const file = path.join(UI_DIR, path.normalize(rest));
  if (!file.startsWith(UI_DIR + path.sep)) throw httpError(404, 'not found');
  const body = await readFile(file).catch(() => { throw httpError(404, 'not found'); });
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

// Under WSL the browser is on the Windows side, and xdg-open usually isn't installed.
const IS_WSL = process.platform === 'linux' && (!!process.env.WSL_DISTRO_NAME || /microsoft/i.test(os.release()));

// "?opened" tells the page it's a tab this command opened, so a newer one can replace it (see app.js).
function openBrowser(url) {
  const target = `${url}?opened=1`; // our URLs never carry a query, and only [a-z0-9:/._-] reach cmd's start
  const tries = process.platform === 'win32' ? [['cmd', ['/c', 'start', '', target]]]
    : process.platform === 'darwin' ? [['open', [target]]]
    : IS_WSL ? [['cmd.exe', ['/c', 'start', '', target]], ['/mnt/c/Windows/System32/cmd.exe', ['/c', 'start', '', target]], ['wslview', [target]]]
    : [['xdg-open', [target]]];
  const run = (i) => {
    if (i >= tries.length) { console.error(`gittree: couldn't open a browser; open ${url} yourself`); return; }
    try {
      const child = spawn(tries[i][0], tries[i][1], { stdio: 'ignore', detached: true, windowsHide: true });
      child.on('error', () => run(i + 1)); // not installed: try the next one
      child.unref();
    } catch { run(i + 1); }
  };
  run(0);
}

// The port is taken. If it's a gittree, hand it this repo instead of starting a second server.
// Returns the exit code.
async function joinRunning(root) {
  const base = `http://127.0.0.1:${opts.port}`;
  const shown = `http://localhost:${opts.port}`;
  let other = null;
  try {
    const j = await (await fetch(`${base}/api/ping`)).json();
    if (j.app === APP_ID) other = j;
  } catch { /* not ours */ }
  if (!other) {
    console.error(`gittree: port ${opts.port} is in use by another program; pass --port <n>`);
    return 1;
  }
  if (!Array.isArray(other.repos)) { // gittree 0.2 and older: one repo per server
    if (samePath(other.root, root)) { console.log(`gittree is already running on ${shown} (${root})`); return 0; }
    console.error(`gittree: port ${opts.port} has an older gittree (${other.version || 'unknown version'}) showing ${other.root}, `
      + 'which can\'t add other repos. Stop it with the power button in its toolbar, then run this again.');
    return 1;
  }
  if (opts.readOnly && !other.readOnly) {
    console.error(`gittree: the gittree on port ${opts.port} isn't read-only; pass --port <n> to start a read-only one`);
    return 1;
  }
  try {
    // The token lives in the page, like it does for the browser.
    const page = await (await fetch(`${base}/`)).text();
    const token = /<meta name="gittree-token" content="([^"]*)">/.exec(page)?.[1] || '';
    const r = await fetch(`${base}/api/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gittree-token': token },
      body: JSON.stringify({ path: root }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    console.log(`gittree is already running on ${shown}; showing ${root}${other.readOnly ? '  (read-only)' : ''}`);
    console.log(`  ${shown}/${j.path}`);
    if (opts.open) openBrowser(`${shown}/${j.path}`);
    return 0;
  } catch (e) {
    console.error(`gittree: couldn't add ${root} to the gittree on port ${opts.port}: ${e.message}`);
    return 1;
  }
}

// --stop: ask the gittree on the port to shut down, the same request its power button sends.
// Returns the exit code.
async function stopRunning() {
  const base = `http://127.0.0.1:${opts.port}`;
  // A free port can refuse or just hang (WSL's mirrored networking), so give up quickly either way.
  const ping = (ms) => fetch(`${base}/api/ping`, { signal: AbortSignal.timeout(ms) });
  let res;
  try { res = await ping(3000); } catch {
    console.log(`gittree: no gittree is running on port ${opts.port}`);
    return 0;
  }
  const other = await res.json().then((j) => (j?.app === APP_ID ? j : null), () => null);
  if (!other) {
    console.error(`gittree: port ${opts.port} is in use by another program, not gittree`);
    return 1;
  }
  // 0.3 and later serve each repo under r/<id>/; 0.2 served its one repo at the root.
  const repos = Array.isArray(other.repos) ? other.repos : null;
  const action = repos ? (repos[0] && `${base}/r/${repos[0].id}/api/action`) : `${base}/api/action`;
  try {
    if (!action) throw new Error('it has no repo open to send the request through');
    const page = await (await fetch(`${base}/`)).text(); // the token lives in the page, like it does for the browser
    const token = /<meta name="gittree-token" content="([^"]*)">/.exec(page)?.[1] || '';
    const r = await fetch(action, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gittree-token': token },
      body: JSON.stringify({ op: 'shutdown', from: 'cli' }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
  } catch (e) {
    console.error(`gittree: couldn't stop the gittree on port ${opts.port}: ${e.message}`);
    return 1;
  }
  for (let i = 0; i < 20; i++) { // it exits a moment after answering
    await new Promise((resolve) => setTimeout(resolve, 100));
    try { await ping(300); } catch { break; }
  }
  const what = repos ? `${repos.length} repo${repos.length === 1 ? '' : 's'}` : other.root;
  console.log(`gittree: stopped the server on port ${opts.port} (${what})`);
  return 0;
}

async function main() {
  if (opts.stop) process.exit(await stopRunning());
  let root;
  try {
    root = await resolveRepo(opts.dir);
  } catch {
    console.error(`gittree: not a git repository: ${opts.dir}`);
    process.exit(1);
  }
  server.on('error', (err) => {
    if (err.code !== 'EADDRINUSE') { console.error(err); process.exit(1); }
    joinRunning(root).then((code) => process.exit(code));
  });
  const repo = openRepo(root);
  server.listen(opts.port, opts.host, () => {
    const port = server.address().port;
    console.log(`gittree ${VERSION}  http://localhost:${port}  ->  ${root}${opts.readOnly ? '  (read-only)' : ''}`);
    console.log('Ctrl+C to stop');
    if (opts.open) openBrowser(`http://localhost:${port}/r/${repo.id}/`);
  });
}
main();
