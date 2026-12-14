// Everything CI checks, in CI's order, stopping at the first failure: run before every push.
// Usage: npm run verify -- --port <n> (your workstream's Playwright port, build plan §1; or E2E_PORT).
// Playwright runs as on CI (CI=1: one retry, no .only, a fresh server) so a pass here means a pass there.
// It first waits for one of the machine's verify slots (scripts/verify-slot.mjs).
import { spawnSync } from 'node:child_process';
import { releaseSlot, waitForSlot } from './verify-slot.mjs';

const args = process.argv.slice(2);
const i = args.indexOf('--port');
const port = i >= 0 ? args[i + 1] : process.env.E2E_PORT;
if (!port || !/^\d+$/.test(port)) {
  console.error('verify needs your workstream\'s Playwright port: npm run verify -- --port <n> (build plan §1)');
  process.exit(2);
}

const slot = await waitForSlot();
process.on('exit', () => releaseSlot(slot));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));

const steps = [
  ['typecheck', ['run', 'typecheck']],
  ['unit tests', ['test']],
  ['build', ['run', 'build']],
  ['licences', ['run', 'check:licenses']],
  ['dist', ['run', 'check:dist']],
  ['worktrees', ['run', 'check:worktrees']],
  ['end-to-end', ['run', 'test:e2e', '--', '--port', port], { CI: '1' }],
];
for (const [name, cmd, env] of steps) {
  console.log(`\n== verify: ${name}`);
  const r = spawnSync('npm', cmd, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });
  if (r.status !== 0) {
    console.error(`\nverify failed at: ${name}`);
    process.exit(r.status ?? 1);
  }
}
console.log('\nverify: all green');
