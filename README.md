# gittree

A small git graph viewer and toolbox that runs as a local web page. It shows branches, remotes, tags, stashes, worktrees and the commit graph. From the same page you can check out, branch, merge, rebase, cherry-pick, reset, stage, commit, stash, fetch, pull and push. It's built to sit in [T3 Code](https://github.com/pingdotgg/t3code)'s preview pane next to your agents, and it works in any browser.

![gittree](docs/screenshot.png)

- **No dependencies.** You need Node 18+ and `git`, nothing else. It runs on Windows, macOS and Linux.
- **One action for every project.** All your repos share one port. Run the T3 action in any project and the preview shows that project's repo. See [Use it in T3 Code](#use-it-in-t3-code).
- **Live.** New commits, branch moves and working-tree edits show up within a few seconds, including ones made by agents or other tools.
- **Safe by default.** It binds to `127.0.0.1` only. Every request that changes a repo has to carry a per-run secret (see [Security](#security)). Destructive actions ask first.
- **Doesn't pile up.** One server covers every repo. Stop it from the page or with `gittree --stop`, or let it exit by itself after 30 minutes with no page open.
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
npx -y github:dkuzmyk/gittree#v0.3.3
```

Then open http://localhost:4780. The `-y` skips npx's "Ok to proceed?" question.

`#v0.3.3` picks the release. The latest one is on the [releases page](https://github.com/dkuzmyk/gittree/releases). Without a tag, npx takes whatever is on `main` the first time and then keeps reusing that copy without checking GitHub again.

### Option 2: clone it

```sh
git clone https://github.com/dkuzmyk/gittree.git ~/code/gittree
node ~/code/gittree/gittree.mjs ~/code/myrepo
```

Use this if you want a fixed copy, need to work offline, or want to change the code. It also starts faster than npx.

### Option 3: a global `gittree` command

```sh
npm install -g github:dkuzmyk/gittree#v0.3.3
gittree ~/code/myrepo
```

If you already have a clone, running `npm link` inside it does the same thing and picks up your local edits.

### Updating

| Installed with | How to update |
| --- | --- |
| npx | Change the tag in the command to the newer release, e.g. `#v0.3.3` to `#v0.4.0`. If you left the tag off, delete the `_npx` folder inside npm's cache (`npm config get cache` prints where that is), and the next run downloads the latest `main`. |
| clone | `git pull` in the gittree folder, or `git checkout <tag>` for a specific release. |
| global | Run `npm install -g github:dkuzmyk/gittree#<tag>` with the newer tag. |

A server that's already running keeps the old code. Stop it with the power button at the right end of the toolbar, then start it again.

## Use it in T3 Code

T3 project actions run a command in T3's terminal and can open a URL in T3's built-in preview pane. gittree needs one action, and the same action works in every project:

| Field | Value |
| --- | --- |
| Name | `Git tree` |
| Command | `npx -y github:dkuzmyk/gittree#v0.3.3` |
| Preview URL | `http://localhost:4780` |
| Open preview automatically | on |

Run it in any project and the preview shows that project's repo. The first project you run it in starts the server. Every project after that hands its repo to the same server instead of starting another one. You don't need a port per project. Each repo gets its own address, like `http://localhost:4780/r/myrepo-1a2b3c/`.

If you installed gittree another way, use the matching command. The Preview URL stays the same.

| Installed with | Command |
| --- | --- |
| npx | `npx -y github:dkuzmyk/gittree#v0.3.3` |
| clone (macOS, Linux, WSL) | `node ~/code/gittree/gittree.mjs` |
| clone (Windows) | `node C:\path\to\gittree\gittree.mjs` |
| global | `gittree` |

If T3 runs your projects through WSL, the command runs inside WSL. Use a Linux path (`/mnt/c/...`) and the Node that's installed in WSL.

There are three ways to add the action. Pick whichever fits.

### For every project at once (including ones you add later)

T3 applies the actions in `defaultProjectScripts`, in its settings file, to every project that doesn't have actions of its own. T3's settings screens only edit one project at a time, so add it to the file:

1. Open `~/.t3/userdata/settings.json`. If T3 runs your projects through WSL, it's the one inside WSL.
2. Add this at the top level of the JSON object. If `defaultProjectScripts` is already there, add the entry to its list.

   ```json
   "defaultProjectScripts": [
     {
       "id": "git-tree",
       "name": "Git tree",
       "command": "npx -y github:dkuzmyk/gittree#v0.3.3",
       "icon": "play",
       "runOnWorktreeCreate": false,
       "previewUrl": "http://localhost:4780",
       "autoOpenPreview": true
     }
   ]
   ```

3. Save it. T3 reloads the file by itself, so you don't need to restart.

Projects that already have their own actions keep them, and don't get this one. This uses T3's settings file rather than a documented feature, so a T3 update could change how it works. If it stops working, use one of the next two ways.

### For one repo, for everyone who opens it: `t3.json`

T3 reads a `t3.json` file at the root of a repo and gives its actions to everyone who opens that repo in T3. Commit this, or add the entry to the `scripts` list of an existing `t3.json`:

```json
{
  "$schema": "https://t3.codes/schema/t3.json",
  "scripts": [
    {
      "name": "Git tree",
      "command": "npx -y github:dkuzmyk/gittree#v0.3.3",
      "previewUrl": "http://localhost:4780",
      "autoOpenPreview": true
    }
  ]
}
```

### For one project, just for you

Go to Project → Actions → Add, and fill in the fields from the table above.

### What you see when it opens

T3 opens the preview the moment the action starts, before gittree has had a chance to say which repo it's for. With npx, that takes a second or two. So `http://localhost:4780` shows a spinner and waits up to 8 seconds for the action, then moves to the repo's own address. Once it's there, that tab stays on that repo, even when you run the action in another project.

If you open `http://localhost:4780` yourself without running the action, after a moment it lists the open repos so you can pick one. If you don't, it shows the most recently opened repo when the wait runs out.

To move any gittree tab to another repo, click the repo name at the top left.

### Open it in your own browser instead of T3's preview

When T3 runs your projects through WSL, its preview pane is a browser running inside WSL, streamed to you as a series of images. The same goes for a remote machine when you use T3 in a web browser. T3 lowers the stream's quality while you scroll, so the graph goes blurry until you stop. Your own browser draws the page directly and stays sharp. To have the action open gittree there:

| Field | Value |
| --- | --- |
| Command | the command from the table above, plus `--open`, e.g. `npx -y github:dkuzmyk/gittree#v0.3.3 --open` |
| Preview URL | leave it empty |

Each run opens the project's repo in a new tab of your default browser. Under WSL, that's your Windows browser. When the action opens a newer tab, the tab it opened before closes, so you keep one gittree tab instead of collecting one per run. It stays open if it has a commit message you haven't committed yet, or a git command still running. Tabs you open yourself never close.

For every project at once, use this entry in `settings.json` instead of the one [above](#for-every-project-at-once-including-ones-you-add-later):

```json
"defaultProjectScripts": [
  {
    "id": "git-tree",
    "name": "Git tree",
    "command": "npx -y github:dkuzmyk/gittree#v0.3.3 --open",
    "icon": "play",
    "runOnWorktreeCreate": false
  }
]
```

This only works when gittree runs on the computer in front of you, which includes WSL. `--open` opens a browser on the machine the action runs on, so when you connect to T3 from another device, the tab opens on the machine you left behind. [Remote T3](#remote-t3-eg-t3-on-a-laptop-connected-to-t3-on-another-machine) has what to use instead, and a setup that works both ways.

### Worktrees

Each worktree is its own entry, with its own uncommitted changes, so running the action in a T3 worktree thread shows that worktree. The sidebar lists every worktree of the repo; right-click one to jump to its commit or copy its path.

### Remote T3 (e.g. T3 on a laptop connected to T3 on another machine)

The action runs on the machine that has the repo, so gittree runs there too, and `localhost:4780` means that machine. Use an action with a Preview URL (the [standard one](#use-it-in-t3-code)), and how it looks depends on how you're connected:

- **T3 desktop app.** The preview opens on your device and reaches the remote machine's `localhost` through T3's preview tunnel, so it stays sharp and needs no setup. The tunnel is the **Allow the preview tunnel** setting for that machine, under Settings → Connections, and it's on by default. With it off, the preview streams from the remote machine, as it does in a web browser.
- **T3 in a web browser, or on a phone.** The preview is a browser on the remote machine, streamed to you. It works, but goes blurry while you scroll.
- **Your own browser** (desktop app only). Forward the port: in the command palette, open **Forwarded ports** and pick `localhost:4780` from that machine, or type `4780`. Then open the `localhost` address T3 says it forwarded to. gittree accepts it because the address is still `localhost`.

Two things don't work from another device, on purpose:

- `--open` opens a browser on the remote machine, not on yours.
- The preview's **Open in system browser** button sends your browser to your own computer's `localhost`, or to the remote machine's network address. gittree only answers requests addressed to its own `localhost` (see [Security](#security)). Forward the port instead.

**If you use T3 both at the machine and from other devices,** give each case its own action. gittree can't tell which device clicked an action, so a single `--open` action would open tabs on the machine even while you're away from it. Put both in that machine's `~/.t3/userdata/settings.json`:

```json
"defaultProjectScripts": [
  {
    "id": "git-tree",
    "name": "Git tree",
    "command": "npx -y github:dkuzmyk/gittree#v0.3.3 --open",
    "icon": "play",
    "runOnWorktreeCreate": false
  },
  {
    "id": "git-tree-remote",
    "name": "Git tree (remote)",
    "command": "npx -y github:dkuzmyk/gittree#v0.3.3",
    "icon": "play",
    "runOnWorktreeCreate": false,
    "previewUrl": "http://localhost:4780",
    "autoOpenPreview": true
  }
]
```

Use **Git tree** when you're sitting at that machine and **Git tree (remote)** from anywhere else. Both use the same gittree server, so switching between them doesn't start a second one.

The all-projects setting is per T3 environment: it goes in the settings file of the machine your projects run on, not the one you connect from.

### Stopping it

There's one gittree server for all your projects, not one per project. The first project to run the action starts it, and every project after that adds its repo to the same server. Stopping it stops it for every repo.

- Click the power button at the right end of the toolbar, or pick "Stop gittree server" in the command palette. The confirmation tells you how many other repos it's showing.
- Or run `gittree --stop` (or the command you start gittree with, plus `--stop`). It works from any folder, and the page shows "gittree stopped". To get it as a T3 action, add this next to the Git tree entry in `defaultProjectScripts`:

  ```json
  {
    "id": "git-tree-stop",
    "name": "Stop Git tree",
    "command": "npx -y github:dkuzmyk/gittree#v0.3.3 --stop",
    "icon": "configure",
    "runOnWorktreeCreate": false
  }
  ```

- Or press Ctrl+C in the terminal of the project that started the server, or close that terminal.
- Or just close the pages. gittree stops by itself after 30 minutes with no page open.

Run the action again to start it back up.

## Share it with your team

There's nothing to deploy. Each teammate needs Node 18+ and git. Then either:

- **commit a `t3.json`** to your team's repos (see [above](#for-one-repo-for-everyone-who-opens-it-t3json)), and everyone who opens them in T3 gets the action, or
- **send them this message**, so they can add the action for all their projects themselves:

> **gittree**: a git graph and toolbox in T3's preview pane. https://github.com/dkuzmyk/gittree
>
> Add one action, and it works in every project:
> - Name: `Git tree`
> - Command: `npx -y github:dkuzmyk/gittree#v0.3.3`
> - Preview URL: `http://localhost:4780`
> - Open preview automatically: on
>
> Add it to one project under Project → Actions → Add, or to all of them at once: https://github.com/dkuzmyk/gittree#for-every-project-at-once-including-ones-you-add-later. Needs Node 18+ and git.

The `#v0.3.3` in the command keeps everyone on the same version. When there's a new release, share the command with the new tag.

## Command-line options

```
gittree [repoDir] [options]
```

`repoDir` defaults to the current directory. Any folder inside a repo works; gittree finds the repo's top level.

If a gittree is already running on the port, the new one adds `repoDir` to it, prints the repo's address, and exits.

| Option | Default | What it does |
| --- | --- | --- |
| `--port <n>`, `-p <n>` | `4780` | Port to listen on. `0` picks any free port. |
| `--open`, `-o` | off | Open the repo's page in your default browser (the Windows browser under WSL). A tab opened this way closes when a later `--open` opens a newer one. |
| `--read-only` | off | Viewer only. Every action that changes a repo is refused. Stopping the server still works. |
| `--idle <min>` | `30` | Stop after this many minutes with no page open. `0` means never. |
| `--stop` | | Stop the gittree running on the port (with `--port`, that port), including every repo it shows, then exit. Doesn't need a repo. |
| `--host <addr>` | `127.0.0.1` | Address to bind to. See [Security](#security) before you change it. |
| `--any-host` | off | Accept requests addressed to any host name, not only `localhost`. Use it only behind a reverse proxy you trust. |
| `--version`, `-v` | | Print the version and exit. |
| `--help`, `-h` | | Print usage and exit. |

Examples:

```sh
gittree                                 # the repo in the current directory, on :4780
gittree ~/code/myrepo --open            # add another repo and open its page
gittree --read-only --port 4790         # a separate read-only viewer
gittree --stop                          # stop the server on :4780, for every repo
```

Exit codes: `0` for a normal stop, after adding the repo to a gittree that's already running, or after `--stop` stopped a gittree or found none running. `1` when the folder isn't a git repo, the port is taken by another program or by a gittree older than 0.3, you asked for `--read-only` and the running gittree isn't read-only, or `--stop` couldn't stop what's on the port. `2` for a bad option value.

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
- **Switch repos:** click the repo name at the top left to list every repo this gittree is showing, and pick one to switch the tab to it. The command palette also has a "Switch to …" entry for each.
- **Toolbar:** Fetch, Pull (fast-forward only) and Push, with ahead/behind counts. A history menu switches between all branches, local branches and the current branch.
- **Theme:** the half-filled circle in the toolbar (or `t`) switches between system, dark and light. "System" follows the browser's light or dark preference. Your choice is saved in that browser.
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
| `t` | switch theme: system, dark, light |
| `b` | toggle the sidebar |
| `r` | reload |
| `Esc` | close the log / details / sidebar |

## How it works

- **One server, many repos.** `gittree.mjs` serves the page and a small JSON API on localhost. Each repo it knows about lives at `/r/<id>/`, where the id is the folder name plus a short hash of its path (`myrepo-1a2b3c`). The id is the same every time, so a page you reload finds its repo again after a restart, once the action has run for it.
- **Adding a repo.** When gittree starts and its port is already taken, it asks what's there. If it's a gittree, it reads the page's secret like a browser would, posts the repo's path to `/api/open`, prints the repo's address and exits. If it's anything else, it stops with an error.
- **Picking the repo for the preview.** The page at `/` asks the server which repo to show. If an action opened one in the last 1.5 seconds, that's the answer. Otherwise the server waits up to 8 seconds for the next one, and then falls back to the most recently opened repo. The page moves to that repo's address and stays there.
- **Tabs that `--open` makes.** `--open` adds `?opened=1` to the address. The page drops it from the address bar, remembers it for that tab, and announces itself to other gittree tabs in the same browser. Older tabs that `--open` made then close themselves. A browser only lets a page close its own tab while the tab has a single history entry, which is why switching repos replaces the address instead of adding to the history.
- **Live updates.** While a repo's page is open, the server checks that repo's refs every 1.5 seconds and its working tree every 3 seconds. When something changes, it tells the page through server-sent events. Repos with no page open aren't polled at all.
- **Reads don't take locks.** Reads run with `GIT_OPTIONAL_LOCKS=0`, so the polling never takes `index.lock` while you or an agent commits.
- **Writes run one at a time per repo.** Each action runs its git commands in order and shows them in the output log. A slow push in one repo doesn't hold up another. Local commands time out after 2 minutes, network commands after 5.
- **What the buttons run.** Fetch is `git fetch --all --prune`. The toolbar's Pull is `git pull --ff-only`; the palette has `--rebase` and `--no-rebase` versions. "All branches" is `git log --branches --remotes --tags HEAD`, never `--all`, which keeps T3's `refs/t3/*` checkpoints out of the graph.

## Security

- It listens on `127.0.0.1` and rejects any `Host` header that isn't localhost, which blocks DNS rebinding.
- Each run makes a random token and embeds it in the page. Every request that changes a repo, or adds one, must send it back in a header, as JSON, from the same origin. Another website open in your browser can't read the page to learn the token, so it can't drive git through gittree (cross-site request forgery). Restarting the server rotates the token.
- Git runs without a shell (`execFile` with an argument list). Inputs are validated: branch and tag names go through `git check-ref-format`, and values that would be read as options are refused.
- The `> args` console runs whatever git command you type, with your user's permissions. That's the point of it, but it's also why the token matters. Run with `--read-only` if you want a viewer only.
- **Don't expose it to a network.** Anyone who can load the page gets the token, so they can run git as you. To reach gittree on another machine, use T3's preview or port forwarding (see [Remote T3](#remote-t3-eg-t3-on-a-laptop-connected-to-t3-on-another-machine)), or an SSH tunnel (`ssh -L 4780:localhost:4780 that-machine`), rather than `--host 0.0.0.0`. All of these keep the host name as `localhost`, so they work without any flags.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| The preview says it can't connect | The first action starts the server, and T3 can open the preview a moment before it's listening. Reload the preview. If it still fails, look at T3's terminal for the action's output and check `node --version` is 18 or newer. On a remote T3 environment, see [Remote T3](#remote-t3-eg-t3-on-a-laptop-connected-to-t3-on-another-machine). |
| From another device, Git tree opens a tab on the other machine, or nothing appears | That's `--open`: it opens a browser on the machine the action runs on. From another device, use an action with a Preview URL instead; see [Remote T3](#remote-t3-eg-t3-on-a-laptop-connected-to-t3-on-another-machine). |
| `forbidden host` | Your browser reached gittree at an address other than `localhost`, such as a LAN or Tailscale address. gittree refuses those on purpose. Use T3's preview, a forwarded port, or an SSH tunnel; see [Remote T3](#remote-t3-eg-t3-on-a-laptop-connected-to-t3-on-another-machine). |
| The preview shows another project's repo | That happens when you open `localhost:4780` without running the action, or run actions in two projects within a second or so. Run the action again in the project you want. The repo name at the top left of the page shows which repo you're looking at; click it to switch. |
| `gittree isn't showing this repo right now` | The server restarted and hasn't seen this repo yet. Run the action in its project, and the page reconnects. |
| `port 4780 is in use by another program` | Something else has that port. Pass `--port <n>` and change the Preview URL to match. |
| `port 4780 has an older gittree` | A gittree from before 0.3 is running, and it can only show one repo. Stop it with the power button in its toolbar, then run the action again. |
| `not a git repository` | The action ran outside a repo, e.g. in a folder that holds several repos. Run it in a repo, or pass the path: `gittree /path/to/repo`. |
| `forbidden: reload the page` | The server restarted and its token changed. Reload the page. |
| Fetch, pull or push fails right away with an SSH error | gittree never asks for passwords or passphrases. Load your key into an agent first (`ssh-add`), or set up a git credential helper for HTTPS. |
| npx keeps running an old version | npx reuses its download for the same command. Change the tag to the newer release; see [Updating](#updating). |
| Menus only offer view and copy items, or a message says read-only mode | The server was started with `--read-only`. |
| The preview goes blurry while you scroll | T3 streams the preview from a browser running in the environment, and lowers the quality while things move. Open gittree in your own browser instead; see [Open it in your own browser](#open-it-in-your-own-browser-instead-of-t3s-preview). From another device, the T3 desktop app loads the preview on your device, which stays sharp; see [Remote T3](#remote-t3-eg-t3-on-a-laptop-connected-to-t3-on-another-machine). |
| `--open` doesn't open a browser | On Linux it needs `xdg-open`; under WSL it uses Windows' `cmd.exe`. Either way the page's address is printed in the terminal, so you can open it yourself. |
| The page is light and you want dark (or the other way round) | Press `t`, or click the half-filled circle in the toolbar. On "system" it follows the browser, and T3's server-side preview browser (the environment's browser) reports light. |

## Contributing

- There are no dependencies and no build step: `gittree.mjs` is the server, and `ui/` holds the page (`index.html`, `app.js`, `ui.js`, `app.css`) and the repo picker served at `/` (`open.html`).
- Check syntax with `node --check gittree.mjs ui/app.js ui/ui.js`.
- Try your changes on throwaway repos, not real projects: `node gittree.mjs /path/to/test-repo --port 4791`, then `node gittree.mjs /path/to/another-test-repo --port 4791` to add a second one.
- The rules for changing the code (no shell, input validation, the token check on writes, commands that never wait on a person) are in [AGENTS.md](AGENTS.md).

## License

MIT
