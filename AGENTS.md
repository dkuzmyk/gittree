# gittree: notes for agents

gittree is a git graph viewer and toolbox served on localhost. Users usually open it inside T3 Code's preview pane through a project action. This repo is **public** (github.com/dkuzmyk/gittree).

## Layout

- `gittree.mjs`: the HTTP server, Node 18+ with no dependencies. It handles git reads (`git()`, using `execFile` and `GIT_OPTIONAL_LOCKS=0`), write actions (the `OPS` table, run one at a time per repo through `runAction()`), polling plus server-sent events for live updates, idle auto-exit, and stop-from-page.
  - One server shows many repos. Each lives in `repos` and is served at `/r/<id>/` (`handleRepo()`). Every request and poll runs inside `repoScope.run(repo, ...)` (`AsyncLocalStorage`), and `activeRepo()` returns that repo; `git()` and `runGit()` use it as their working directory.
  - `/` (`handleRoot()`) serves `ui/open.html`, plus `/api/next` (which repo the page should show), `/api/repos`, `/api/ping` and `POST /api/open` (add a repo; token required).
  - When the port is taken by another gittree, `joinRunning()` posts this repo to it and exits instead of starting a second server.
  - `--stop` goes through `stopRunning()`, which reads the token from the page and sends the same `shutdown` op as the power button. It handles 0.2 servers too, which take actions at `/api/action`.
  - `--open` goes through `openBrowser()`, which uses Windows' `cmd.exe` under WSL and adds `?opened=1`. In `app.js`, `claimOpenedTab()` uses that to close older `--open` tabs when a newer one appears. That only works while a tab has one history entry, so in-page repo switches (`goRepo()`) use `location.replace()`.
- `ui/index.html`: the page shell. The server fills in the `gittree-token` and `gittree-readonly` meta tags at serve time.
- `ui/open.html`: the self-contained page at `/` that shows a spinner, asks `/api/next` which repo to show, and moves to `/r/<id>/`.
- `ui/app.js`: the client. It covers graph lane layout (`computeLayout`), virtual scrolling (`render`), sidebar, details and changes panels, context menus, the command palette, and the output log.
- `ui/ui.js`: the generic building blocks: `openMenu`, `dialog`, `confirmDialog`, `palette`, `splitArgs`.
- `ui/app.css`: theme tokens, with light and dark mode via `prefers-color-scheme`. A `data-theme="dark"` or `"light"` attribute on `<html>` overrides it; the theme switch in `app.js` sets it, and an inline script in `index.html` and `open.html` applies the saved choice before the page draws.

## Rules

- **Zero dependencies and no build step.** Plain ES modules served as-is. Don't add npm packages.
- **Never run git through a shell.** Use `execFile` or `spawn` with an argument list. Validate every input in the op itself: `str()` refuses values starting with `-`, ref names go through `git check-ref-format`, and targets must be existing refs or hashes (`target()`).
- **Every write op needs the token check.** Mutating endpoints are `POST /r/<id>/api/action` and `POST /api/open` (token header, JSON body, same origin, via `checkWrite()`). Keep it that way.
- **Keep URLs in the page relative** (`api/repo`, not `/api/repo`). The app is served under `/r/<id>/`, and T3 may serve previews under a path prefix.
- **Never use a module-level `repoRoot` or per-process repo state.** Anything per repo goes on the repo object, and code reaches it through `activeRepo()`.
- **Write commands must never block on a person.** `WRITE_ENV` sets `GIT_EDITOR=true` and no pager. Network commands run in a detached session so ssh can't prompt. Add `--no-edit` and similar flags where git would otherwise ask.
- **The log scope matters.** "All branches" uses `--branches --remotes --tags HEAD`, never `--all`. T3 writes hundreds of `refs/t3/*` checkpoint commits that would bury the history.
- **Escape everything from git** (commit messages, ref names, paths) with `esc()` before it goes into HTML.
- **Public repo hygiene:**
  - Before committing, make sure no personal paths, machine names, emails, IP addresses, or private project or client names get in.
  - Screenshots come only from a made-up demo repo.
  - Commit with the GitHub no-reply email that's already set in this repo's local git config.

## Testing

- Syntax: `node --check gittree.mjs ui/app.js ui/ui.js`
- Run it against a throwaway repo, not a real project: `node gittree.mjs /path/to/test-repo --port 4791`. Run it again with a second throwaway repo on the same port to test the multi-repo path; the repo's address is printed (`/r/<id>/`).
- Test actions with `curl`. Read the token from the page: `curl -s localhost:4791/ | grep -o 'gittree-token" content="[^"]*'`. Then send `POST /r/<id>/api/action` with the headers `content-type: application/json` and `x-gittree-token: <token>`, and a body like `{"op":"...","args":{...}}`. `curl -s localhost:4791/api/repos` lists the ids.
- For UI checks, drive a headless Chrome through the DevTools protocol (`Page.captureScreenshot`). Plain `--screenshot` hangs, because the live-update stream never goes idle.

## Releasing

1. Bump the version in both `gittree.mjs` (`VERSION`) and `package.json`.
2. Update every `#vX.Y.Z` in `README.md` (the npx and `npm install -g` commands, the action table, the `settings.json` and `t3.json` snippets, the `--open` table and snippet, the two-action snippet under Remote T3, the Stop Git tree snippet under Stopping it, and the share message) to the new tag.
3. Commit, then tag `vX.Y.Z` and push the commit and the tag.
4. Create a GitHub release for the tag with a short list of what changed.
