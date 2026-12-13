// Removes extra worktrees in .worktrees/ whose branch's pull request has merged, with their local branches.
// Usage: npm run clean:worktrees -- <branch prefix>, e.g. core/ (only your own: never another session's worktree).
// Without a prefix it only lists what it would remove. A worktree with uncommitted changes is kept and reported.
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve, sep } from 'node:path';

const prefix = process.argv[2];
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const root = resolve(git('rev-parse', '--path-format=absolute', '--git-common-dir'), '..');
const extra = resolve(root, '.worktrees') + sep;

const worktrees = git('worktree', 'list', '--porcelain')
  .split(/\r?\n\r?\n/)
  .map((block) => ({
    path: resolve(/^worktree (.+)$/m.exec(block)?.[1] ?? ''),
    branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1],
  }))
  .filter((w) => w.path.startsWith(extra) && w.branch && !w.path.endsWith(`${sep}__probe__`));

const merged = (branch) => {
  const r = spawnSync('gh', ['pr', 'list', '--head', branch, '--state', 'merged', '--json', 'number', '--jq', 'length'], { encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`gh failed: ${r.stderr.trim()}`);
  return Number(r.stdout.trim()) > 0;
};

let failed = false;
for (const w of worktrees) {
  if (prefix && !w.branch.startsWith(prefix)) continue;
  if (!merged(w.branch)) continue;
  if (!prefix) {
    console.log(`would remove ${w.path} (${w.branch}); pass your branch prefix to remove`);
    continue;
  }
  if (git('-C', w.path, 'status', '--porcelain')) {
    console.log(`kept ${w.path}: uncommitted changes`);
    continue;
  }
  const r = spawnSync('git', ['worktree', 'remove', '--force', w.path], { encoding: 'utf8' });
  if (r.status !== 0) {
    // On Windows a running dev server or test keeps files open; stop it (preview tool) and run again.
    console.error(`could not remove ${w.path}: ${r.stderr.trim()}`);
    failed = true;
    continue;
  }
  spawnSync('git', ['branch', '-D', w.branch]);
  console.log(`removed ${w.path} and branch ${w.branch}`);
}
git('worktree', 'prune');
process.exit(failed ? 1 : 0);
