# Git Truck in the right Sidebar

Opens [Git Truck](https://github.com/git-truck/git-truck) for the Session's
project inside the right Sidebar, so a repository's history, authorship, and
file activity sit beside the conversation instead of in a browser tab you have
to find again.

## Using it

- Right Sidebar → add control → **Git Truck**.
- The truck button in the Session header opens the tab directly.
- In the **Repository path** field, paste the real repository folder and click
  **Open repository**. **Use Session** restores the current Session's directory.
  The input suggests up to eight recently selected paths for this open panel.
- Below 1024px the embedded app stacks its toolbar, breadcrumb, chart, activity
  and detail panels vertically. The chart stays near the top; no whole-page
  scaling or mandatory fullscreen is used.
- The toolbar also carries **Reload**, **Fullscreen** and **Open in browser**.
  The external-browser link opens unmodified Git Truck; the embedded view uses
  a separate loopback adapter origin, never DSH's authenticated origin.

The first launch installs `git-truck` through `npx` (about 150 MB, because
git-truck analyzes through DuckDB), so it can take a few minutes. Later
launches reuse the npm cache. While it starts, the panel says so; if it cannot
start, the panel shows the reason and a **Retry** button.

## How it works

The Host owns one `git-truck` child process for the whole Harness, bound to
`127.0.0.1`. The first panel that opens starts it, every later panel reuses it,
and it stops when the plugin unloads or after `idleMinutes` without use.

Two same-origin routes connect the panel to that process:

| Route | Method | Purpose |
|---|---|---|
| `/dsh-git-truck/state` | `GET` | Process state: `idle`, `starting`, `ready`, or `failed`, with the announced origin or the failure reason. |
| `/dsh-git-truck/prepare` | `POST` | Body `{ "path": "<absolute directory>" }`. Returns `url` (original Git Truck) and `viewUrl` (isolated responsive adapter). |

The initial directory is the Session's working directory; a user can explicitly
select another real path without changing the Session directory. Missing paths
are rejected before starting Git Truck. The repository chooser remains present
when loading fails, so a different path can be chosen without closing the tab.

The selected directory determines the page. A directory inside a Git
repository opens `/view` for the repository root — `.git` is looked up from the
directory upwards, so a Session started in a subdirectory still shows its whole
repository. A directory without a repository opens `/browse`, Git Truck's own
repository browser.

### Projects whose path is not ASCII

git-truck 5 puts the repository path into a redirect header, and Node's HTTP
headers accept only Latin-1, so a repository under a path such as `J:\旧宇宙`
answers HTTP 500 and git-truck shows its own crash page. The Host therefore
serves such a repository through an ASCII directory link to itself, created on
demand under the OS temp directory (`dsh-git-truck-links`, a junction on
Windows) and removed when the plugin stops. The panel still shows the real
project path; only the URL git-truck sees is the link. Repositories with ASCII
or Latin-1 paths are served directly, and paths that also contain spaces work.

## Settings

| Key | Default | Meaning |
|---|---|---|
| `command` | `npx` | Launcher for git-truck. Set `git-truck` to use a global install. |
| `version` | `5` | The pinned `npx` package version. |
| `startupTimeoutMs` | `600000` | Launch deadline; past it the child is killed and the state becomes `failed`. |
| `idleMinutes` | `30` | Stop the server after this many idle minutes. `0` keeps it running. |

```yaml
- id: dsh-git-truck
  name: '@local/dsh-git-truck'
  config:
    idleMinutes: 15
```

## Requirements and limits

- Node.js 22 or newer and npm on `PATH`, plus network access on the first
  launch. Missing Node or npm, a non-zero exit, or a launch past the deadline is
  reported in the panel.
- The server listens on `127.0.0.1` only. Git Truck has no authentication of
  its own, so it is never exposed to your network; the routes also answer
  through the Host's peer admission.
- The visualization is Git Truck's own web application rendered in an iframe,
  so it keeps its own colours and does not follow the Harness light/dark switch.
  This is a deliberate exception to the rule that plugin UI is drawn in slots:
  the artifact is Git Truck itself. Everything around the frame — states,
  toolbar, header button, copy — is drawn by this plugin with theme tokens and
  the client locale service.
- An https Harness page cannot embed the loopback http server (mixed content);
  the default Web and Desktop setups serve plain http.
- One server serves every Session and Git Truck caches its analyses. Reload the
  panel after a repository is renamed or moved. A visible panel reads the
  server state once a minute, which keeps it warm and rebuilds the page if the
  child died behind it.
- The panel's own copy is localized (English and Chinese). The technical
  reason under a failure comes from the Host or from git-truck itself and stays
  in English.
- The bundle registers no agent-facing tool: it is a view, not a capability the
  model can invoke.
