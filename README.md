# gittree

A small git graph viewer and toolbox that runs as a local web page. It shows branches, remotes, tags, stashes, worktrees and the commit graph. From the same page you can check out, branch, merge, rebase, cherry-pick, reset, stage, commit, stash, fetch, pull and push. It's built to sit in [T3 Code](https://github.com/pingdotgg/t3code)'s preview pane next to your agents, and it works in any browser.

![gittree](docs/screenshot.png)

- **No dependencies.** You need Node 18+ and `git`, nothing else. It runs on Windows, macOS and Linux.
- **Live.** New commits, branch moves and working-tree edits show up within a few seconds, including ones made by agents or other tools.
- **Safe by default.** It binds to `127.0.0.1` only. Every request that changes the repo has to carry a per-run secret (see [Security](#security)). Destructive actions ask first.
- **Doesn't pile up.** Stop the server from the page, or let it exit by itself after 30 minutes with no page open.
- **Skips T3's internal refs.** "All branches" means branches, remotes and tags. It leaves out T3's `refs/t3/*` checkpoint commits and the stash.

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Use it in T3 Code](#use-it-in-t3-code)
- [Share it with your team](#share-it-with-your-team)
- [Command-line options](#command-line-options)
- [What you can do](#what-you-can-do)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [How it works](#how-it-works)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Contributing](#contributing)

## Requirements

- Node.js 18 or newer. Check with `node --version`.
- `git` on your `PATH`.
- Windows, macOS or Linux, including WSL.

## Install

Pick one. All three run the same single file, and there's nothing to build.

### Option 1: run it from GitHub with npx (nothing to install)

```sh
cd ~/code/myrepo
npx -y github:dkuzmyk/gittree#v0.2.1
```

Then open http://localhost:4780. The `-y` skips npx's "Ok to proceed?" question.

`#v0.2.1` picks the release. The latest one is on the [releases page](https://github.com/dkuzmyk/gittree/releases). Without a tag, npx takes whatever is on `main` the first time and then keeps reusing that copy without checking GitHub again.

### Option 2: clone it

```sh
git clone https://github.com/dkuzmyk/gittree.git ~/code/gittree
node ~/code/gittree/gittree.mjs ~/code/myrepo
```

Use this if you want a fixed copy, need to work offline, or want to change the code.

### Option 3: a global `gittree` command

```sh
npm install -g github:dkuzmyk/gittree#v0.2.1
gittree ~/code/myrepo
```

If you already have a clone, running `npm link` inside it does the same thing and picks up your local edits.

### Updating

| Installed with | How to update |
| --- | --- |
| npx | Change the tag in the command to the newer release, e.g. `#v0.2.1` to `#v0.3.0`. If you left the tag off, delete the `_npx` folder inside npm's cache (`npm config get cache` prints where that is), and the next run downloads the latest `main`. |
| clone | `git pull` in the gittree folder, or `git checkout <tag>` for a specific release. |
| global | Run `npm install -g github:dkuzmyk/gittree#<tag>` with the newer tag. |

A server that's already running keeps the old code. Stop it with the power button at the right end of the toolbar, then start it again.

## Use it in T3 Code

T3 project actions run a command in T3's terminal and can open a URL in T3's built-in preview pane. They're stored in your own T3 settings, not in T3's code and not in the project's repo. That means:

- they survive T3 updates, and
- everyone sets them up once per project. They aren't shared through git.

### Add the action

1. Open the project in T3.
2. Go to Project → Actions → Add.
3. Fill in:

   | Field | Value |
   | --- | --- |
   | Name | `Git tree` |
   | Command | `npx -y github:dkuzmyk/gittree#v0.2.1 --port 4781` |
   | Preview URL | `http://localhost:4781` |
   | Open preview automatically | on |

4. Run the action. The terminal prints something like `gittree 0.2.1  http://localhost:4781  ->  /path/to/your/repo`, and the preview pane opens on it.

The action runs in the project folder, so gittree shows that project's repo. You don't need to pass a path.

If you installed gittree another way, use the matching command:

| Installed with | Command |
| --- | --- |
| npx | `npx -y github:dkuzmyk/gittree#v0.2.1 --port 4781` |
| clone (macOS, Linux, WSL) | `node ~/code/gittree/gittree.mjs --port 4781` |
| clone (Windows) | `node C:\path\to\gittree\gittree.mjs --port 4781` |
| global | `gittree --port 4781` |

If T3 runs your projects through WSL, the command runs inside WSL. Use a Linux path (`/mnt/c/...`) and the Node that's installed in WSL.

### Give each project its own port

Use a different port for each project: 4781, 4782, and so on. When the port is already taken, gittree checks what's on it:

- **A gittree for the same repo:** it prints `gittree is already running on http://localhost:4781` and exits, and the preview shows the running one. That's why clicking the action twice is harmless.
- **A gittree for a different repo:** it stops with `port 4781 is already used by gittree for a different repo`. The preview would show the other project, so pick another port for this one.
- **Some other program:** it stops with `port 4781 is in use by another program`.

### Worktrees

gittree shows the folder it was started in. Worktrees of the same repo share branches and history, but each one has its own uncommitted changes. The sidebar lists every worktree; right-click one to jump to its commit or copy its path.

If you start gittree in a worktree while one is already running on that port for another worktree of the same repo, it reuses the running one and says so. To see the uncommitted changes in a particular worktree, start gittree there on a port of its own:

```sh
node ~/code/gittree/gittree.mjs /path/to/worktree --port 4791
```

### Remote T3

This covers setups like T3 on a laptop connected to T3 on another machine. The action runs on the machine that has the repo. T3's preview pane has two browsers:

- **On this computer** (the default). T3 can only send `localhost:4781` to the remote machine when it reaches that machine at a private address (LAN IP, Tailscale `100.x` / `*.ts.net`, `.local`). Through T3's relay it can't, so the tab loads your own computer's `localhost` and shows nothing.
- **In the environment's browser.** This browser runs on the remote machine and streams to you, so `localhost:4781` is the remote machine and gittree works with no network setup. Use the preview tab's **Open in ⟨environment⟩'s browser** to switch a tab over.

### Stopping it

- Click the power button at the right end of the toolbar.
- Or press Ctrl+C in T3's terminal.
- Or just close the preview. gittree stops by itself after 30 minutes with no page open.

Run the action again to start it back up.

## Share it with your team

There's nothing to deploy. Each teammate needs Node 18+ and git, and then adds the action above to each project they want it in. Here's a message you can paste:

> **gittree**: a git graph and toolbox in T3's preview pane. https://github.com/dkuzmyk/gittree
>
> In T3, go to Project → Actions → Add:
> - Name: `Git tree`
> - Command: `npx -y github:dkuzmyk/gittree#v0.2.1 --port 4781`
> - Preview URL: `http://localhost:4781`
> - Open preview automatically: on
>
> Use a different port for each project (4781, 4782, …). Needs Node 18+ and git.

The `#v0.2.1` in the command keeps everyone on the same version. When there's a new release, share the command with the new tag.

## Command-line options

```
gittree [repoDir] [options]
```

`repoDir` defaults to the current directory. Any folder inside a repo works; gittree finds the repo's top level.

| Option | Default | What it does |
| --- | --- | --- |
| `--port <n>`, `-p <n>` | `4780` | Port to listen on. `0` picks any free port. |
| `--open`, `-o` | off | Open the page in your default browser. |
| `--read-only` | off | Viewer only. Every action that changes the repo is refused. Stopping the server still works. |
| `--idle <min>` | `30` | Stop after this many minutes with no page open. `0` means never. |
| `--host <addr>` | `127.0.0.1` | Address to bind to. See [Security](#security) before you change it. |
| `--any-host` | off | Accept requests addressed to any host name, not only `localhost`. Use it only behind a reverse proxy you trust. |
| `--version`, `-v` | | Print the version and exit. |
| `--help`, `-h` | | Print usage and exit. |

Examples:

```sh
gittree                                 # the repo in the current directory, on :4780
gittree ~/code/myrepo --port 4781 --open
gittree --read-only --idle 0            # a viewer that never stops by itself
```

Exit codes: `0` for a normal stop, or when a gittree was already running on that port. `1` when the folder isn't a git repo, or the port is taken by another program or by a gittree for a different repo. `2` for a bad option value.

## What you can do

- **Right-click a commit:**
  - check out its branch, or the commit itself (detached)
  - create a branch or tag there (give a tag a message to make it annotated)
  - merge it into the current branch, rebase the current branch onto it, cherry-pick it or revert it
  - reset the current branch to it (soft, mixed or hard)
  - copy its hash or message
- **Right-click a branch, remote branch, tag, stash or worktree in the sidebar** (or use its `⋯` button):
  - branches, remote branches and tags: show only that ref's history, copy its name
  - branches: check out, merge, rebase, pull, push (sets the upstream when there isn't one), force-push with lease, rename, delete, delete from remote
  - remote branches: check out as a local tracking branch
  - tags: push or delete
  - stashes: apply, pop or drop
  - worktrees: jump to its commit, copy its path
- **Uncommitted changes:** click the top row to open the changes panel. Stage, unstage or discard each file, see staged and unstaged diffs separately, commit or amend, and mark conflicted files as resolved. Stash your changes, optionally including untracked files.
- **Merge or rebase in progress:** a banner lists the conflicted files and offers Continue, Skip or Abort.
- **Toolbar:** Fetch, Pull (fast-forward only) and Push, with ahead/behind counts. A history menu switches between all branches, local branches and the current branch.
- **Command palette** (`Ctrl/⌘+K`, or `p`): every action above, plus pull with rebase or merge, and `> args` to run any git command, e.g. `> log --stat -3`.
- **Output log** (`o`): every git command the page ran, with its full output. It opens by itself when a command fails.

Commands never open an editor, a pager or a credential prompt, because nobody is there to answer them. Merges and reverts use git's default messages. Network commands fail fast instead of hanging if your SSH key needs a passphrase that no agent has loaded.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `↑` `↓` / `j` `k` | move between commits |
| right-click | actions for a commit, branch, tag, stash or worktree |
| `Ctrl/⌘+K`, `p`, `:` | command palette |
| `/` | search (message, author, hash, branch name); `Enter` / `Shift+Enter` jump between matches |
| `Ctrl/⌘+Enter` | commit, while typing in the commit message box |
| `o` | output log |
| `b` | toggle the sidebar |
| `r` | reload |
| `Esc` | close the log / details / sidebar |

## How it works

- **One process, one repo.** `gittree.mjs` serves the page and a small JSON API on localhost. The page in `ui/` is plain HTML, CSS and JavaScript, served as is.
- **Live updates.** While a page is open, the server checks refs every 1.5 seconds and the working tree every 3 seconds. When something changes, it tells the page through server-sent events. With no page open, it doesn't poll at all.
- **Reads don't take locks.** Reads run with `GIT_OPTIONAL_LOCKS=0`, so the polling never takes `index.lock` while you or an agent commits.
- **Writes run one at a time.** Each action runs its git commands in order and shows them in the output log. Local commands time out after 2 minutes, network commands after 5.
- **What the buttons run.** Fetch is `git fetch --all --prune`. The toolbar's Pull is `git pull --ff-only`; the palette has `--rebase` and `--no-rebase` versions. "All branches" is `git log --branches --remotes --tags HEAD`, never `--all`, which keeps T3's `refs/t3/*` checkpoints out of the graph.

## Security

- It listens on `127.0.0.1` and rejects any `Host` header that isn't localhost, which blocks DNS rebinding.
- Each run makes a random token and embeds it in the page. Every request that changes the repo must send it back in a header, as JSON, from the same origin. Another website open in your browser can't read the page to learn the token, so it can't drive git through gittree (cross-site request forgery). Restarting the server rotates the token.
- Git runs without a shell (`execFile` with an argument list). Inputs are validated: branch and tag names go through `git check-ref-format`, and values that would be read as options are refused.
- The `> args` console runs whatever git command you type, with your user's permissions. That's the point of it, but it's also why the token matters. Run with `--read-only` if you want a viewer only.
- **Don't expose it to a network.** Anyone who can load the page gets the token, so they can run git as you. To reach gittree on another machine, use an SSH tunnel (`ssh -L 4781:localhost:4781 that-machine`) rather than `--host 0.0.0.0`. The tunnel keeps the host name as `localhost`, so it works without any flags.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| The preview pane is blank or says it can't connect | Look at T3's terminal for the action's output. Check `node --version` is 18 or newer. On a remote T3 environment, switch the tab to the environment's browser (see [Remote T3](#remote-t3)). |
| `port 4781 is in use by another program` | Something else has that port. Choose another one, and change both the command and the Preview URL. |
| `port 4781 is already used by gittree for a different repo` | Another project's gittree is on that port. Give this project its own port, in both the command and the Preview URL. The repo name at the top left of the page shows which repo you're looking at. |
| `not a git repository` | The action ran outside a repo. Pass the repo path: `gittree /path/to/repo`. |
| `forbidden: reload the page` | The server restarted and its token changed. Reload the page. |
| Fetch, pull or push fails right away with an SSH error | gittree never asks for passwords or passphrases. Load your key into an agent first (`ssh-add`), or set up a git credential helper for HTTPS. |
| npx keeps running an old version | npx reuses its download for the same command. Change the tag to the newer release; see [Updating](#updating). |
| Menus only offer view and copy items, or a message says read-only mode | The server was started with `--read-only`. |

## Contributing

- There are no dependencies and no build step: `gittree.mjs` is the server, and `ui/` holds the page (`index.html`, `app.js`, `ui.js`, `app.css`).
- Check syntax with `node --check gittree.mjs ui/app.js ui/ui.js`.
- Try your changes on a throwaway repo, not a real project: `node gittree.mjs /path/to/test-repo --port 4791`.
- The rules for changing the code (no shell, input validation, the token check on writes, commands that never wait on a person) are in [AGENTS.md](AGENTS.md).

## License

MIT
