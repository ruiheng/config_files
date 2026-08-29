# Windows Setup

`install.ps1` installs native Windows config links for Git, Neovim, and shared
AI instructions. Skills, workflow runtime, and workflow permissions are managed
by Agentgear, not this repository.

## Prerequisites

```powershell
winget install Git.Git OpenJS.NodeJS Neovim.Neovim
```

Install any AI CLIs you use separately.

## Migrating an Existing Install

The workflow extraction removed Config Files-owned skills, launchers, and
permissions. Before the first install after updating this repository, run:

```powershell
node .\scripts\migrate-ai-workflow-to-agentgear.mjs --dry-run
node .\scripts\migrate-ai-workflow-to-agentgear.mjs
```

The migrator retires only recognized Config Files artifacts, preserves legacy
policy content, and moves `tool-profiles.local.toml` when safe. It does not
install, update, or invoke Agentgear. `install.ps1` runs the same preflight and
refuses AI config updates until migration succeeds.

## Install

```powershell
.\install.ps1 -DryRun
.\install.ps1
```

Use `-Interactive` or `-Force` to resolve existing unmanaged targets. The
legacy `-BinDir` parameter remains accepted but is ignored because this
repository no longer installs workflow launchers.

The installer links:

- `gitconfig.win` and `gitignore` into the user profile
- `nvim/` into `%LOCALAPPDATA%\nvim`
- `ai-agent/` into `~/.config/ai-agent`
- shared Claude, Codex, and Gemini instructions and modules
- Gemini settings without modifying externally managed workflow MCP entries

It prefers symbolic links, then falls back to directory junctions and file
hardlinks. Developer Mode or Administrator privileges are therefore optional.

Keep native Windows and WSL installations separate so paths and tool state do
not cross environments.
