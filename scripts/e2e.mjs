// Playwright on a chosen port, so workstreams can run their end-to-end tests at the same time (build plan §1).
// Usage: npm run test:e2e -- --port <n> [playwright args]. The port also comes from E2E_PORT; default 4173.
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const i = args.indexOf('--port');
let port = process.env.E2E_PORT ?? '4173';
if (i >= 0) {
  port = args[i + 1];
  args.splice(i, 2);
}
if (!/^\d+$/.test(port ?? '')) {
  console.error('--port needs a number, e.g. npm run test:e2e -- --port 4310');
  process.exit(2);
}
const r = spawnSync('npx', ['playwright', 'test', ...args], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, E2E_PORT: port } });
process.exit(r.status ?? 1);
