# gittree

A small git graph viewer and toolbox that runs as a local web page. It shows branches, remotes, tags, stashes, worktrees and the commit graph. From the same page you can check out, branch, merge, rebase, cherry-pick, reset, stage, commit, stash, fetch, pull and push. It's built to sit in [T3 Code](https://github.com/pingdotgg/t3code)'s preview pane next to your agents, and it works in any browser.

![gittree](docs/screenshot.png)

- **No dependencies.** You need Node 18+ and `git`, nothing else. It runs on Windows, macOS and Linux.
- **Live.** New commits, branch moves and working-tree edits show up within about 2 seconds, including ones made by agents or other tools.
- **Safe by default.** It binds to `127.0.0.1` only. Every request that changes the repo has to carry a per-run secret (details below). Destructive actions ask first.
- **Doesn't pile up.** Stop the server from the page, or let it exit by itself after 30 minutes with no page open.
- **Skips T3's internal refs.** "All branches" means branches, remotes and tags. It leaves out T3's `refs/t3/*` checkpoint commits and the stash.

## Run it

```sh
node gittree.mjs                       # the repo in the current directory, on :4780
node gittree.mjs ~/code/myrepo --port 4781 --open
```

| Flag | |
| --- | --- |
| `--port <n>` | port (default 4780) |
| `--open` | open the page in your browser |
| `--read-only` | disable every action that changes the repo |
| `--idle <min>` | exit after this many minutes with no page open (default 30, `0` = never) |
| `--host <addr>` | bind address (default `127.0.0.1`) |

To get a global `gittree` command, run `npm link` in this folder.

## What you can do

- **Right-click a commit:**
  - check out its branch, or the commit itself (detached)
  - create a branch or tag there
  - merge it into the current branch, rebase the current branch onto it, cherry-pick it or revert it
  - reset the current branch to it (soft, mixed or hard)
  - copy its hash or message
- **Right-click a branch, remote branch, tag or stash in the sidebar** (or use its `⋯` button):
  - branches: check out, merge, rebase, pull, push (sets the upstream when there isn't one), force-push with lease, rename, delete, delete from remote
  - tags: push or delete
  - stashes: apply, pop or drop
- **Uncommitted changes:** click the top row to open the changes panel. Stage, unstage or discard each file, see staged and unstaged diffs separately, commit or amend, and mark conflicted files as resolved.
- **Merge or rebase in progress:** a banner lists the conflicted files and offers Continue, Skip or Abort.
- **Toolbar:** Fetch, Pull (fast-forward only) and Push, with ahead/behind counts.
- **Command palette** (`Ctrl/⌘+K`, or `p`): every action above, plus `> args` to run any git command, e.g. `> log --stat -3`.
- **Output log** (`o`): every git command the page ran, with its full output. It opens by itself when a command fails.

Commands never open an editor, a pager or a credential prompt, because nobody is there to answer them. Merges and reverts use git's default messages. Network commands fail fast instead of hanging if your SSH key needs a passphrase that no agent has loaded.

## Use it inside T3 Code (without forking T3)

T3 project actions run a command in T3's terminal and can open a URL in T3's built-in preview pane. They're saved in T3's own settings, not in its code, so they survive T3 updates.

Go to Project → Actions → Add, and fill in:

| Field | Value |
| --- | --- |
| Name | `Git tree` |
| Command | `node /path/to/gittree/gittree.mjs --port 4781` |
| Preview URL | `http://localhost:4781` |
| Open preview automatically | on |

Give each project its own port (4781, 4782, …). The action runs in the project folder, so gittree shows that project's repo. Clicking the action again while gittree is running just reuses the running server.

- **Windows:** `node C:\path\to\gittree\gittree.mjs --port 4781`. If T3 runs your projects through WSL, use the `/mnt/c/...` path instead.
- **macOS / Linux:** `node ~/code/gittree/gittree.mjs --port 4781`.

### Remote T3 (e.g. T3 on a laptop connected to T3 on another machine)

The action runs on the machine that has the repo. T3's preview pane has two browsers:

- **On this computer** (the default). T3 can only send `localhost:4781` to the remote machine when it reaches that machine at a private address (LAN IP, Tailscale `100.x` / `*.ts.net`, `.local`). Through T3's relay, it can't, so the tab loads your own computer's `localhost` and shows nothing.
- **In the environment's browser.** This browser runs on the remote machine and streams to you, so `localhost:4781` is the remote machine and gittree works with no network setup. Use the preview tab's **Open in ⟨environment⟩'s browser** to switch a tab over.

## Security

- It listens on `127.0.0.1` and rejects any `Host` header that isn't localhost, which blocks DNS rebinding.
- Each run makes a random token and embeds it in the page. Every request that changes the repo must send it back in a header, as JSON, from the same origin. Another website open in your browser can't read the page to learn the token, so it can't drive git through gittree (cross-site request forgery). Restarting the server rotates the token.
- Reads run with `GIT_OPTIONAL_LOCKS=0`, so the live polling never takes `index.lock` while you or an agent commits.
- Git runs without a shell (`execFile` with an argument list). Inputs are validated: branch and tag names go through `git check-ref-format`, and values that would be read as options are refused.
- The `> args` console runs whatever git command you type, with your user's permissions. That's the point of it, but it's also why the token matters. Run with `--read-only` if you want a viewer only.

## Keys

| Key | Action |
| --- | --- |
| `↑` `↓` / `j` `k` | move between commits |
| right-click | actions for a commit, branch, tag or stash |
| `Ctrl/⌘+K`, `p` | command palette |
| `/` | search (message, author, hash, branch name); `Enter` / `Shift+Enter` jump between matches |
| `o` | output log |
| `b` | toggle the sidebar |
| `r` | reload |
| `Esc` | close the log / details / sidebar |

## License

MIT
