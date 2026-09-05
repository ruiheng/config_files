# Git Workflow

## Commit Style

The Git repository may be outside the workspace; run its Git commands outside the sandbox.

Before committing, always review your changes using `git status` and `git diff`. Only stage and commit changes that are directly related to the work at hand. If you have unrelated changes, split them into separate commits. Prioritize committing general-purpose infrastructure and utility code first.
Never run git index-writing commands in parallel; keep `git add`, `git commit`, and similar writes strictly serialized.

Use conventional commit style with a concise description of what changed, unless it is a very simple change.

**Format**: `<type>(<scope>): <description>`

**Types**: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`

**Example**:
```bash
git commit -m "feat(buffer-nexus): add window picker integration"
git commit -m "fix: resolve layout offset calculation"
```

## Branch Strategy

- `master` / `main`: Primary branch for PRs
- Feature branches: Create for non-trivial work

## Branch Operations

- Minimize checkout/switch operations. Do not checkout a branch unless the next step must modify that branch in this worktree.
- To create a new branch from another branch/ref, use the source as a start-point; do not checkout the source first.
  - Prefer: `git switch -c <new-branch> <start-point>` or `git branch <new-branch> <start-point>`
  - Avoid: `git switch <start-point>` followed by `git switch -c <new-branch>`
- In multi-worktree repos, treat branches held by other worktrees as read-only start-points unless you explicitly need to work in that worktree.
